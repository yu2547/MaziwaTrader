import { type Card, cents, DEFAULT_CARDS, evaluate, parseCards, serialize, type Tick } from '../cards';
import { type Account, checkSocket, createSessions, type Status } from '../sessions';

const [even, evenPct, over, overPct, rise, matches] = DEFAULT_CARDS;
const quote = (digits: number[], epoch = 500, symbol = 'R_100'): Tick => ({
    symbol, epoch, decimals: 2,
    quotes: digits.map((digit, i) => ({ quote: 100 + digit / 100, epoch: epoch - digits.length + i + 1 })),
});

describe('Auto Trades conditions and files', () => {
    it('waits for a complete streak, excludes barrier ties and uses full prices for movement', () => {
        const read = (card: Card, digits: number[]) => evaluate(card, card.conditions[0], quote(digits)).met;
        expect(read(even, [2, 2, 0, 8])).toBe(false);
        expect(read(even, [2, 2, 0, 8, 6])).toBe(true);
        expect(read(over, [6, 7, 5])).toBe(false);
        expect(read(over, [6, 7, 8])).toBe(true);
        expect(read(rise, [7, 8, 9, 10, 11, 12])).toBe(true);
        expect(read(rise, [7, 8, 9, 9, 11, 12])).toBe(false);
        expect(read(matches, [1, 1, 1, 2, 0])).toBe(true);
        expect(read(matches, [1, 5, 1, 2, 0])).toBe(false);
    });

    it('uses the configured lookback, direction and comparison without rounding', () => {
        const data = quote([1, 6, 8, 2, 4, 0]);
        expect(evaluate(evenPct, evenPct.conditions[0], data).met).toBe(false);
        const rule = { ...overPct.conditions[0], lookback: 5, percent: 40 };
        expect(evaluate(overPct, rule, data)).toEqual({ met: true, percent: 40 });
        expect(evaluate(overPct, { ...rule, operator: '>' }, data).met).toBe(false);
        expect(evaluate(overPct, { ...rule, pattern: 'Under', operator: '<' }, data).met).toBe(false);
    });

    it('imports settings without arming any sessions and rejects invalid cards', () => {
        const file = JSON.parse(serialize(DEFAULT_CARDS));
        file.type = 'chalaa-auto-trader';
        file.cards[1].running = true;
        file.cards[1].limit = 980;
        expect(parseCards(JSON.stringify(file))).toEqual(DEFAULT_CARDS);
        file.cards[1].conditions[0].trade = 'Over';
        expect(() => parseCards(JSON.stringify(file))).toThrow();
        file.cards[1].conditions[0].trade = 'Even';
        file.cards[2].stake = -1;
        expect(() => parseCards(JSON.stringify(file))).toThrow();
        expect(cents(0.35)).toBe(35);
        expect(cents(0.351)).toBe(0);
    });
});

const real = { id: 'A', kind: 'real', currency: 'USD' };
const demo = { id: 'D', kind: 'demo', currency: 'USD' };
const trigger = (epoch = 500) => quote([2, 4, 6, 8, 0], epoch);

function harness(selected: Account = real, delay = false) {
    const env = { account: selected, online: true, now: 500000 };
    const updates = new Map<string, Status>();
    const orders: string[] = [];
    let allow = () => false;
    const engine = createSessions({
        account: () => env.account, now: () => env.now, online: () => env.online, authorized: () => true,
        update: (id, s) => updates.set(id, s),
        place: async (ticket, count, accepted, canBuy) => {
            allow = canBuy;
            if (delay) return new Promise<number>(() => undefined);
            if (!canBuy()) return 0;
            orders.push(ticket.contract_type);
            accepted(orders.length);
            return count;
        },
    });
    const approve = (limit: number) => engine.start(even, { account: real, card: even, limit });
    const settle = (id: number, accountID = selected.id) =>
        engine.settle({ contract_id: id, accountID, is_sold: 1, currency: 'USD', profit: 2 });
    return { env, engine, approve, settle, updates, orders, allow: () => allow() };
}

describe('Auto Trades order gates', () => {
    it('requires a new valid confirmation for every real card and start', () => {
        const { engine, approve, orders } = harness();
        expect(engine.start(even)).toBeTruthy();
        expect(approve(49)).toBeTruthy();
        expect(approve(Infinity)).toBeTruthy();
        expect(engine.start(over, { account: real, card: even, limit: 100 })).toBeTruthy();
        expect(engine.start(even, { account: demo, card: even, limit: 100 })).toBeTruthy();
        expect(approve(100)).toBe('');
        engine.stop(even.id);
        expect(engine.start(even)).toBeTruthy();
        engine.tick(trigger());
        expect(orders).toEqual([]);
    });

    it('never replenishes a spending limit, overlaps orders, or reuses a tick', () => {
        const { engine, approve, orders, settle, updates } = harness();
        approve(125);
        engine.tick(trigger(470));
        expect(orders.length).toBe(0);
        engine.tick(trigger());
        settle(1, 'B');
        engine.tick(trigger(501));
        expect(orders.length).toBe(1);
        settle(1);
        engine.tick(trigger(501));
        expect(orders.length).toBe(1);
        engine.tick(trigger(502));
        settle(2);
        engine.tick(trigger(502));
        expect(orders).toEqual(['DIGITEVEN', 'DIGITEVEN']);
        expect(updates.get(even.id)?.spent).toBe(100);
        expect(updates.get(even.id)?.running).toBe(false);
    });

    it('allows independent demo cards and takes only the first matching rule', () => {
        const { engine, orders } = harness(demo);
        engine.start(even);
        engine.start(over);
        engine.tick(quote([8, 8, 8, 8, 8], 500, over.symbol));
        engine.tick(trigger());
        expect(orders).toEqual(['DIGITOVER', 'DIGITEVEN']);
        engine.stopAll();
        expect(engine.start(over)).toBeTruthy();
    });

    it('guards delayed buys after Stop, disconnection, timeout or a switch of accounts', () => {
        for (const reason of ['stop', 'offline', 'stale', 'account', 'clear', 'newer']) {
            const h = harness(real, true);
            h.approve(100);
            h.engine.tick(trigger());
            expect(h.allow()).toBe(true);
            if (reason === 'stop') h.engine.stop(even.id);
            if (reason === 'offline') h.env.online = false;
            if (reason === 'stale') h.env.now += 8000;
            if (reason === 'account') h.env.account = demo;
            if (reason === 'clear') h.engine.clear();
            if (reason === 'newer') h.engine.tick(trigger(501));
            expect(h.allow()).toBe(false);
        }
    });

    it('keeps real card budgets separate even on a shared feed', () => {
        const { engine, approve, orders, settle, updates } = harness();
        const second = { ...evenPct, conditions: [{ ...evenPct.conditions[0], lookback: 5 }] };
        approve(50);
        engine.start(second, { card: second, account: real, limit: 100 });
        engine.tick(trigger());
        settle(1);
        settle(2);
        engine.tick(trigger(501));
        settle(3);
        engine.tick(trigger(502));
        expect(orders.length).toBe(3);
        expect(updates.get(even.id)?.spent).toBe(50);
        expect(updates.get(second.id)?.spent).toBe(100);
        expect(updates.get(second.id)?.running).toBe(false);
    });

    it('counts the configured ticks after settlement and stops when settlement is missing', () => {
        const { engine, env, orders, settle, updates } = harness(demo);
        engine.start({ ...even, reanalyze: 'after_2' });
        engine.tick(trigger());
        settle(1);
        engine.tick(trigger(501));
        expect(orders.length).toBe(1);
        engine.tick(trigger(502));
        expect(orders.length).toBe(2);
        env.now += 91000;
        engine.check();
        settle(2);
        engine.tick(trigger(591));
        expect(orders.length).toBe(2);
        expect(updates.get(even.id)?.running).toBe(false);
    });

    it('requires the authenticated socket to match the intended account, type and currency', () => {
        const socket = { loginid: 'A', currency: 'USD', is_virtual: 0 };
        expect(checkSocket(real, socket)).toBe(true);
        expect(checkSocket(real, { ...socket, is_virtual: undefined })).toBe(false);
        expect(checkSocket(real, { ...socket, is_virtual: 1 })).toBe(false);
        expect(checkSocket(real, { ...socket, loginid: 'B' })).toBe(false);
        expect(checkSocket(real, { ...socket, currency: 'EUR' })).toBe(false);
    });
});
