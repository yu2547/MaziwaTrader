import { api_base } from '../../../api/api-base';
import OpenContract from '../OpenContract';
import { noteSniperCall, sniperReadWait, sniperCheckDelay } from '../../utils/signal-sniper-traffic';
import { createSignalSniperTimingRecorder } from '../../utils/signal-sniper-timing';

jest.mock('@/components/shared', () => ({ getRoundedNumber: n => n }));
jest.mock('@deriv-com/translations', () => ({ localize: text => text }));
jest.mock('../../../../constants/config', () => ({ config: () => ({ lists: { NOTIFICATION_SOUND: [['', '']] } }) }));
jest.mock('../../../../constants/messages', () => ({ MessageTypes: { NOTIFY: 'notify' } }));
jest.mock('../../../../utils/observer', () => ({ observer: { emit: jest.fn() } }));
jest.mock('../state/actions', () => ({ openContractReceived: () => 'open', sell: () => 'sold' }));
jest.mock('../../../api/api-base', () => ({
    api_base: { is_authorized: true, is_stopping: false, pushSubscription: jest.fn() },
}));
jest.mock('../../utils/run-pacing', () => ({ isSlowExecution: () => false }));
jest.mock('../../utils/run-timing', () => ({
    markTiming: jest.fn(), reportTiming: jest.fn(), recordSignalSniperSettlement: jest.fn(),
}));
jest.mock('../../utils/broadcast', () => ({ contract: jest.fn(), contractStatus: jest.fn() }));

const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};
const sold = (id = 1) => ({
    contract_id: id, is_sold: 1, transaction_ids: { buy: 30, sell: 31 },
    buy_price: '2', sell_price: '0', profit: '-2', currency: 'USD',
});
const createSocket = handler => {
    let receive;
    const requests = [];
    const api = {
        onMessage: () => ({ subscribe: fn => { receive = fn; return { unsubscribe: () => {} }; } }),
        send: request => {
            requests.push(request);
            if (request.forget) return Promise.resolve({});
            return handler(request);
        },
    };
    api_base.api = api;
    return {
        requests,
        tick: tick => receive({ data: { msg_type: 'tick', tick } }),
        status: contract => receive({ data: { msg_type: 'proposal_open_contract', proposal_open_contract: contract } }),
        sale: (id, epoch) => receive({
            data: { msg_type: 'transaction', transaction: { action: 'sell', contract_id: id, transaction_time: epoch } },
        }),
    };
};
const start = (handler = async () => ({ subscription: { id: 'owned' } }), symbol = '1HZ100V') => {
    const socket = createSocket(handler);
    const Engine = OpenContract(class {});
    const engine = Object.assign(new Engine(), {
        options: { symbol }, fast_bot_purchase_type: 'DIGITEVEN',
        tradeOptions: { duration_unit: 't', duration: 1 },
        early_settlement_delay: symbol.startsWith('1HZ') ? 1100 : 2100,
        data: {}, $scope: {}, store: { dispatch: jest.fn() }, updateTotals: jest.fn(),
    });
    const buy = id => {
        engine.contractId = id;
        engine.startContractWatchdog();
    };
    engine.observeOpenContract();
    buy(1);
    return { ...socket, engine, buy };
};

describe('SignalSniper FAST contract confirmation', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => jest.useRealTimers());

    it('only forwards ticks during an active FAST quote and detaches on settlement and stop', async () => {
        const { engine, tick, status, buy, requests } = start();
        await flush();
        engine.observeSniperQuoteTick = jest.fn();
        const data = { symbol: '1HZ100V', quote: 11.23, pip_size: 2, epoch: 123 };
        tick(data);
        engine.sniperPendingQuote = {};
        tick(data);
        expect(engine.observeSniperQuoteTick).toHaveBeenCalledTimes(1);
        expect(engine.updateTotals).not.toHaveBeenCalled();
        expect(requests.length).toBe(1);
        status(sold());
        expect(engine.sniperPendingQuote).toBe(null);
        buy(2);
        tick(data);
        engine.sniperPendingQuote = {};
        engine.stopContractWatchdog();
        tick(data);
        expect(engine.sniperPendingQuote).toBe(null);
        expect(engine.observeSniperQuoteTick).toHaveBeenCalledTimes(1);
    });

    it('uses a single subscription per contract, including past both reported stalls', async () => {
        const { requests, status, sale, engine, buy } = start();
        for (let id = 1; id <= 34; id++) {
            if (id > 1) buy(id);
            await flush();
            jest.advanceTimersByTime(1400);
            status({ contract_id: id, is_expired: 1, is_sold: 0 });
            jest.advanceTimersByTime(700);
            sale(id);
            sale(id);
            jest.advanceTimersByTime(50);
            expect(engine.contractId).toBe(id);
            status(sold(String(id)));
            status(sold(id));
            jest.advanceTimersByTime(350);
        }
        jest.advanceTimersByTime(10000);
        expect(engine.updateTotals).toHaveBeenCalledTimes(34);
        expect(requests.filter(r => r.subscribe).length).toBe(34);
        expect(requests.filter(r => r.forget).length).toBe(34);
        expect(requests.length).toBe(68);
    });

    it('ignores another contract, an expiry, a partial result and a sell alone', async () => {
        const { status, sale, engine, requests } = start();
        await flush();
        sale(1234);
        status(sold(1234));
        status({ ...sold(), is_sold: '0', is_expired: 1 });
        status({ ...sold(), sell_price: null });
        jest.advanceTimersByTime(2100);
        sale('1');
        jest.advanceTimersByTime(179);
        expect(engine.updateTotals).not.toHaveBeenCalled();
        expect(requests.length).toBe(1);
        status(sold());
        jest.advanceTimersByTime(6000);
        expect(requests).toEqual([{ proposal_open_contract: 1, contract_id: 1, subscribe: 1 }, { forget: 'owned' }]);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
    });

    it('switches a silent stream to one read on sell and coalesces repeated sells', async () => {
        const { buy, requests, sale, engine } = start(async r => r.subscribe
            ? { subscription: { id: 'silent' } } : { proposal_open_contract: sold(r.contract_id) });
        await flush();
        sale(1);
        sale(1);
        jest.advanceTimersByTime(180);
        await flush();
        buy(2);
        jest.advanceTimersByTime(2100);
        sale(2);
        sale(2);
        jest.advanceTimersByTime(0);
        await flush();
        jest.advanceTimersByTime(10000);
        expect(requests.filter(r => !r.forget)).toEqual([
            { proposal_open_contract: 1, contract_id: 1, subscribe: 1 },
            { proposal_open_contract: 1, contract_id: 1 },
            { proposal_open_contract: 1, contract_id: 2 },
        ]);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it.each([['1HZ100V', 2800], ['R_100', 4800], ['JD50', 4800]])('recovers a missing sell and missing stream on %s', async (symbol, delay) => {
        const { requests, engine } = start(async r => r.subscribe ? {} : { proposal_open_contract: sold() }, symbol);
        await flush();
        jest.advanceTimersByTime(delay - 1);
        expect(requests.length).toBe(1);
        jest.advanceTimersByTime(1);
        await flush();
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        expect(requests.length).toBe(2);
    });

    it('does not repeat a refused status request during a broker cooldown', async () => {
        const { requests, engine, sale } = start(async r => {
            if (r.subscribe) throw { error: { code: 'RateLimit', details: { retry_after: 5 } } };
            return { proposal_open_contract: sold() };
        });
        await flush();
        sale(1);
        jest.advanceTimersByTime(180);
        jest.advanceTimersByTime(4819);
        expect(requests.length).toBe(1);
        expect(engine.contractId).toBe(1);
        jest.advanceTimersByTime(1);
        await flush();
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
    });

    it('recovers from a lost lookup reply and ignores its late duplicate', async () => {
        let late;
        const { engine, sale, requests } = start(r => {
            if (r.subscribe) return Promise.resolve({ subscription: { id: 'owned' } });
            if (!late) return new Promise(resolve => { late = resolve; });
            return Promise.resolve({ proposal_open_contract: sold() });
        });
        await flush();
        sale(1);
        jest.advanceTimersByTime(180);
        jest.advanceTimersByTime(4499);
        expect(requests.length).toBe(2);
        expect(engine.contractId).toBe(1);
        jest.advanceTimersByTime(1);
        await flush();
        late({ proposal_open_contract: sold() });
        await flush();
        jest.advanceTimersByTime(10000);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        expect(requests.filter(r => !r.forget).length).toBe(3);
    });

    it('only checks when a status slot reopens, even across multiple sells', async () => {
        const { status, sale, buy, requests, engine } = start(async r => r.subscribe
            ? { subscription: { id: 'owned' } } : { proposal_open_contract: sold(r.contract_id) });
        for (let id = 1; id <= 28; id++) {
            if (id > 1) buy(id);
            await flush();
            jest.advanceTimersByTime(2000);
            status(sold(id));
        }
        buy(29);
        jest.advanceTimersByTime(2000);
        sale(29);
        sale(29);
        jest.advanceTimersByTime(1999);
        expect(engine.contractId).toBe(29);
        expect(requests.filter(r => !r.forget).length).toBe(28);
        jest.advanceTimersByTime(1);
        await flush();
        expect(requests.filter(r => !r.forget).length).toBe(29);
        expect(engine.updateTotals).toHaveBeenCalledTimes(29);
    });

    it('only a sale triggers the early fallback, with no duplicate read on repeated expiry or sale', async () => {
        const { engine, status, requests, sale, buy } = start(async r => {
            if (r.subscribe) return { subscription: { id: 'owned' } };
            return { proposal_open_contract: r.contract_id === 1 ? sold(1) : { contract_id: 2, is_sold: 0 } };
        });
        await flush();
        sale(1);
        jest.advanceTimersByTime(180);
        await flush();
        buy(2);
        const expired = { contract_id: 2, is_sold: 0, is_expired: 1 };
        jest.advanceTimersByTime(600);
        status(expired);
        jest.advanceTimersByTime(900);
        status(expired);
        jest.advanceTimersByTime(600);
        expect(requests.filter(r => r.contract_id === 2).length).toBe(0);
        sale(2);
        sale(2);
        jest.advanceTimersByTime(0);
        await flush();
        expect(requests.filter(r => r.contract_id === 2).length).toBe(1);
        jest.advanceTimersByTime(500);
        expect(engine.contractId).toBe(2);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        status(sold(2));
        jest.advanceTimersByTime(10000);
        expect(requests.filter(r => r.contract_id === 2).length).toBe(1);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it('spreads optional checks over a short burst without holding a fresh quote', () => {
        const api = {};
        for (let i = 0; i < 15; i++) noteSniperCall(api);
        expect(sniperCheckDelay(api)).toBe(12000);
        expect(sniperReadWait(api, true)).toBe(0);
        jest.advanceTimersByTime(11999);
        expect(sniperCheckDelay(api)).toBe(1);
        jest.advanceTimersByTime(1);
        expect(sniperCheckDelay(api)).toBe(0);
    });

    it('reserves recovery capacity and frees slots as sends age out of the rolling minute', () => {
        const api = {};
        for (let i = 0; i < 74; i++) noteSniperCall(api);
        expect(sniperReadWait(api)).toBe(60000);
        expect(sniperReadWait(api, true)).toBe(0);
        for (let i = 0; i < 2; i++) noteSniperCall(api);
        expect(sniperReadWait(api, true)).toBe(60000);
        expect(sniperReadWait({})).toBe(0);
        jest.advanceTimersByTime(59999);
        expect(sniperReadWait(api)).toBe(1);
        jest.advanceTimersByTime(1);
        expect(sniperReadWait(api)).toBe(0);
    });

    it('leaves a busy connection to its existing stream and cancels recovery when sold', async () => {
        const { engine, requests, status, sale, buy } = start();
        await flush();
        status(sold(1));
        for (let i = 0; i < 73; i++) noteSniperCall(api_base.api);
        buy(2);
        sale(2);
        jest.advanceTimersByTime(750);
        expect(engine.contractId).toBe(2);
        status(sold(2));
        jest.advanceTimersByTime(60000);
        expect(requests.filter(r => r.contract_id === 2).length).toBe(0);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it('handles a dead socket and ignores old replies after reconnect', async () => {
        let answer;
        const { engine, status, requests } = start(() => new Promise(resolve => { answer = resolve; }));
        const fresh = createSocket(async () => ({ proposal_open_contract: sold() }));
        engine.observeOpenContract();
        engine.sniperSettlement.reconnect();
        status(sold());
        answer({ subscription: { id: 'old' }, proposal_open_contract: sold() });
        await flush();
        expect(engine.contractId).toBe(1);
        expect(requests[1]).toEqual({ forget: 'old' });
        jest.advanceTimersByTime(0);
        await flush();
        expect(fresh.requests).toEqual([{ proposal_open_contract: 1, contract_id: 1 }]);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
    });

    it('releases a late subscription after stopping without polling or booking a result', async () => {
        let answer;
        const { engine, sale, status, requests } = start(() => new Promise(resolve => { answer = resolve; }));
        sale(1);
        engine.stopContractWatchdog();
        status({ contract_id: 1, is_sold: '0', is_expired: 1 });
        status(sold());
        answer({ subscription: { id: 'late' }, proposal_open_contract: sold() });
        await flush();
        jest.advanceTimersByTime(20000);
        expect(requests.length).toBe(2);
        expect(requests[1]).toEqual({ forget: 'late' });
        expect(engine.updateTotals).not.toHaveBeenCalled();
    });

    it('cancels a queued read at the local ceiling if the result arrives on the account stream', async () => {
        const { status, sale, buy, requests, engine } = start();
        for (let id = 1; id <= 29; id++) {
            if (id > 1) buy(id);
            await flush();
            jest.advanceTimersByTime(1800);
            sale(id);
            jest.advanceTimersByTime(50);
            status(sold(id));
        }
        jest.advanceTimersByTime(60000);
        expect(requests.filter(r => r.proposal_open_contract).length).toBe(28);
        expect(engine.updateTotals).toHaveBeenCalledTimes(29);
    });
});

describe('SignalSniper FAST settlement timing for one-tick contracts', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => jest.useRealTimers());

    const expired = id => ({
        contract_id: id, is_sold: 0, is_expired: 1, date_expiry: 100 * id, entry_spot_time: 100 * id,
    });
    const learn = async (handler, { rtt = 360, symbol = '1HZ100V', saleEpoch = 101, saleMs = 1000 } = {}) => {
        const ctx = start(request => {
            if (request.subscribe) return Promise.resolve({ subscription: { id: 'owned' } });
            if (request.contract_id === 1) {
                return new Promise(resolve => setTimeout(() => resolve({ proposal_open_contract: sold() }), rtt));
            }
            return handler(request);
        }, symbol);
        await flush();
        ctx.status(expired(1));
        jest.advanceTimersByTime(saleMs);
        ctx.sale(1, saleEpoch);
        const grace = saleEpoch === 101 || (!symbol.startsWith('1HZ') && saleEpoch === 102) ? 80 : 180;
        jest.advanceTimersByTime(grace - 1);
        expect(ctx.requests.length).toBe(1);
        jest.advanceTimersByTime(1);
        expect(ctx.requests.length).toBe(2);
        jest.advanceTimersByTime(rtt);
        await flush();
        expect(ctx.engine.updateTotals).toHaveBeenCalledTimes(1);
        ctx.buy(2);
        return { ...ctx, reads: id => ctx.requests.filter(r => r.contract_id === id && !r.subscribe).length };
    };

    it.each([
        ['R_100', 101, 1000, 820], ['R_10', 102, 2000, 1820],
        ['JD25', 101, 1000, 820], ['JD75', 102, 2000, 1820],
        ['1HZ10V', 101, 1100, 920], ['1HZ75V', 101, 1300, 1000],
    ])('times the next check on %s from a confirmed sale at %s', async (symbol, saleEpoch, saleMs, delay) => {
        const { engine, status, sale, reads } = await learn(() => new Promise(() => {}), { symbol, saleEpoch, saleMs });
        status({ ...expired(2), underlying_symbol: symbol });
        jest.advanceTimersByTime(delay - 1);
        expect(reads(2)).toBe(0);
        jest.advanceTimersByTime(1);
        expect(reads(2)).toBe(1);
        sale(2, saleEpoch + 100);
        status({ ...sold(2), sell_price: null });
        expect(engine.contractId).toBe(2);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        status(sold(2));
        status(sold(2));
        jest.advanceTimersByTime(5000);
        expect(reads(2)).toBe(1);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it.each(['1HZ15V', 'R_25', 'JD50'])('shortens silence recovery only after a matching one-tick expiry on %s', async symbol => {
        const { status, engine, requests } = start(() => new Promise(() => {}), symbol);
        jest.advanceTimersByTime(50);
        status({ ...expired(1), underlying: '1HZ10V' });
        status(expired(2));
        jest.advanceTimersByTime(100);
        status({ ...expired(1), underlying: symbol });
        jest.advanceTimersByTime(2499);
        expect(requests.length).toBe(1);
        jest.advanceTimersByTime(1);
        expect(requests.length).toBe(2);
        expect(engine.updateTotals).not.toHaveBeenCalled();
        status(sold());
        jest.advanceTimersByTime(6000);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
    });

    it.each([[360, 820], [600, 800], [120, 940]])('uses a bounded lead for a %s ms round trip', async (rtt, delay) => {
        let reply;
        const { engine, status, sale, reads } = await learn(() => new Promise(resolve => { reply = resolve; }), { rtt });
        status(expired(2));
        jest.advanceTimersByTime(delay - 1);
        status(expired(2));
        expect(reads(2)).toBe(0);
        jest.advanceTimersByTime(1);
        expect(reads(2)).toBe(1);
        sale(2, 201);
        sale(2, 201);
        jest.advanceTimersByTime(100);
        expect(engine.contractId).toBe(2);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        reply({ proposal_open_contract: sold(2) });
        await flush();
        status(sold(2));
        jest.advanceTimersByTime(6000);
        expect(reads(2)).toBe(1);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it.each([
        [360, 650, 0, 820],
        [650, 300, 0, 850],
        [360, 650, 59000, 800],
    ])('uses a recent round trip after a %s ms then %s ms reply', async (first, second, idle, expected) => {
        const { engine, status, sale, reads, buy } = await learn(r => new Promise(resolve => {
            setTimeout(() => resolve({ proposal_open_contract: sold(r.contract_id) }), second);
        }), { rtt: first });
        status(expired(2));
        jest.advanceTimersByTime(800);
        sale(2, 201);
        jest.advanceTimersByTime(0);
        jest.advanceTimersByTime(second);
        await flush();
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(idle);
        buy(3);
        status(expired(3));
        jest.advanceTimersByTime(expected - 1);
        expect(reads(3)).toBe(0);
        jest.advanceTimersByTime(1);
        expect(reads(3)).toBe(1);
        expect(engine.contractId).toBe(3);
        status(sold(3));
        jest.advanceTimersByTime(10000);
        await flush();
        expect(engine.updateTotals).toHaveBeenCalledTimes(3);
    });

    it('uses the normal sale if it comes sooner and cancels the scheduled read on pushed confirmation', async () => {
        const { status, sale, buy, reads, engine } = await learn(async r => ({ proposal_open_contract: sold(r.contract_id) }));
        status(expired(2));
        jest.advanceTimersByTime(500);
        sale(2, 201);
        jest.advanceTimersByTime(0);
        await flush();
        expect(reads(2)).toBe(1);
        buy(3);
        status(expired(3));
        jest.advanceTimersByTime(500);
        status(sold(3));
        jest.advanceTimersByTime(5000);
        expect(reads(3)).toBe(0);
        expect(engine.updateTotals).toHaveBeenCalledTimes(3);
    });

    it('leaves a working contract stream alone when the final status follows the sale promptly', async () => {
        const { status, sale, requests, engine } = start();
        await flush();
        status(expired(1));
        jest.advanceTimersByTime(1000);
        sale(1, 101);
        jest.advanceTimersByTime(50);
        status(sold(1));
        jest.advanceTimersByTime(5000);
        expect(requests.filter(request => request.proposal_open_contract).length).toBe(1);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
    });

    it('honours a broker cooldown even when a sale arrives after a refused early check', async () => {
        let first = true;
        const { status, sale, reads, engine } = await learn(async () => {
            if (!first) return { proposal_open_contract: sold(2) };
            first = false;
            throw { error: { code: 'RateLimit', details: { retry_after: 5 } } };
        });
        status(expired(2));
        jest.advanceTimersByTime(820);
        await flush();
        sale(2, 201);
        jest.advanceTimersByTime(0);
        jest.advanceTimersByTime(1000);
        jest.advanceTimersByTime(3999);
        expect(reads(2)).toBe(1);
        expect(engine.contractId).toBe(2);
        jest.advanceTimersByTime(1);
        await flush();
        expect(reads(2)).toBe(2);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it('backs off early reads after an open reply and reconciles only once after a matching sale', async () => {
        let first = true;
        const { engine, status, buy, reads, sale } = await learn(async r => {
            if (!first) return { proposal_open_contract: sold(r.contract_id) };
            first = false;
            return { proposal_open_contract: expired(2) };
        });
        status(expired(2));
        jest.advanceTimersByTime(820);
        await flush();
        status(expired(2));
        sale(1, 101);
        jest.advanceTimersByTime(850);
        expect(reads(2)).toBe(1);
        expect(engine.contractId).toBe(2);
        sale(2, 201);
        sale(2, 201);
        jest.advanceTimersByTime(0);
        await flush();
        expect(reads(2)).toBe(2);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
        buy(3);
        status(expired(3));
        jest.advanceTimersByTime(1300);
        expect(reads(3)).toBe(0);
        status(sold(3));
    });

    it.each([[700, 1280], [1600, 1000]])(
        'recovers a dropped early reply with expiry %s ms after acceptance and ignores late duplicates',
        async (expireAt, timeout) => {
            let late;
            const { status, sale, engine, buy, reads } = await learn(request => {
                if (!late) return new Promise(resolve => { late = resolve; });
                return Promise.resolve({ proposal_open_contract: sold(request.contract_id) });
            });
            jest.advanceTimersByTime(expireAt);
            status(expired(2));
            jest.advanceTimersByTime(820);
            jest.advanceTimersByTime(220);
            sale(2, 201);
            sale(2, 201);
            jest.advanceTimersByTime(timeout - 221);
            expect(reads(2)).toBe(1);
            expect(engine.contractId).toBe(2);
            expect(engine.updateTotals).toHaveBeenCalledTimes(1);
            jest.advanceTimersByTime(1);
            await flush();
            expect(reads(2)).toBe(2);
            expect(engine.updateTotals).toHaveBeenCalledTimes(2);
            buy(3);
            late({ proposal_open_contract: sold(2) });
            await flush();
            status(expired(3));
            jest.advanceTimersByTime(1300);
            expect(reads(3)).toBe(0);
            expect(engine.contractId).toBe(3);
            expect(engine.updateTotals).toHaveBeenCalledTimes(2);
            engine.stopContractWatchdog();
        }
    );

    it.each(['push', 'stop', 'busy', 'near timeout'])('cancels or defers a lost early read on %s', async scenario => {
        let late;
        const { status, engine, sale, reads } = await learn(() => new Promise(resolve => { late = resolve; }));
        jest.advanceTimersByTime(700);
        status(expired(2));
        jest.advanceTimersByTime(820);
        jest.advanceTimersByTime(220);
        sale(2, 201);
        jest.advanceTimersByTime(1059);
        if (scenario === 'near timeout') late({ proposal_open_contract: sold(2) });
        if (scenario === 'push') status(sold(2));
        if (scenario === 'stop') engine.stopContractWatchdog();
        if (scenario === 'busy') for (let i = 0; i < 76; i++) noteSniperCall(api_base.api);
        await flush();
        jest.advanceTimersByTime(5000);
        expect(reads(2)).toBe(1);
        expect(engine.updateTotals).toHaveBeenCalledTimes(['push', 'near timeout'].includes(scenario) ? 2 : 1);
        engine.stopContractWatchdog();
        late({ proposal_open_contract: sold(2) });
        await flush();
        jest.advanceTimersByTime(60000);
        expect(reads(2)).toBe(1);
    });

    it.each(['sell', 'no sale'])('bounds only the first missing lookup on a validated expiry with %s', async mode => {
        const { engine, status, sale, requests } = start(r => r.subscribe
            ? Promise.resolve({ subscription: { id: 'silent' } }) : new Promise(() => {}));
        const reads = () => requests.filter(r => r.contract_id === 1 && !r.subscribe).length;
        await flush();
        jest.advanceTimersByTime(900);
        status(expired(1));
        if (mode === 'sell') {
            jest.advanceTimersByTime(1000);
            sale(1, 101);
            jest.advanceTimersByTime(80);
        } else {
            jest.advanceTimersByTime(1900);
        }
        expect(reads()).toBe(1);
        jest.advanceTimersByTime(999);
        expect(reads()).toBe(1);
        jest.advanceTimersByTime(1);
        expect(reads()).toBe(2);
        jest.advanceTimersByTime(4499);
        expect(reads()).toBe(2);
        expect(engine.updateTotals).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(reads()).toBe(3);
        status(sold(1));
        status(sold(1));
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(10000);
        expect(reads()).toBe(3);
    });

    it('uses the normal timeout on the next contract after an accelerated retry', async () => {
        const { status, sale, buy, engine, reads } = await learn(() => new Promise(() => {}));
        status(expired(2));
        jest.advanceTimersByTime(820);
        jest.advanceTimersByTime(1980);
        expect(reads(2)).toBe(2);
        status(sold(2));
        buy(3);
        status(expired(3));
        jest.advanceTimersByTime(1000);
        sale(3, 301);
        jest.advanceTimersByTime(0);
        jest.advanceTimersByTime(4499);
        expect(reads(3)).toBe(1);
        jest.advanceTimersByTime(1);
        expect(reads(3)).toBe(2);
        engine.stopContractWatchdog();
    });

    it('accepts the first complete reply for the same open contract even if a retry has started', async () => {
        const replies = [];
        const { status, engine, reads } = await learn(() => new Promise(resolve => replies.push(resolve)));
        status(expired(2));
        jest.advanceTimersByTime(820);
        jest.advanceTimersByTime(1980);
        expect(reads(2)).toBe(2);
        expect(engine.contractId).toBe(2);
        replies[0]({ proposal_open_contract: sold(2) });
        await flush();
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
        replies[1]({ proposal_open_contract: sold(2) });
        await flush();
        jest.advanceTimersByTime(10000);
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
        expect(reads(2)).toBe(2);
    });

    it('honours a late broker limit without resetting the active recovery timer', async () => {
        let rejectFirst;
        const { status, engine, reads } = await learn(() => new Promise((resolve, reject) => {
            rejectFirst ??= reject;
        }));
        status(expired(2));
        jest.advanceTimersByTime(820);
        jest.advanceTimersByTime(1980);
        expect(reads(2)).toBe(2);
        rejectFirst({ error: { code: 'RateLimit', details: { retry_after: 6 } } });
        await flush();
        jest.advanceTimersByTime(4500);
        jest.advanceTimersByTime(1499);
        expect(reads(2)).toBe(2);
        jest.advanceTimersByTime(1);
        expect(reads(2)).toBe(3);
        expect(engine.contractId).toBe(2);
        status(sold(2));
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it('keeps the original watchdog deadline when an early read returns open and the sale is lost', async () => {
        const { engine, status, reads } = await learn(async () => ({ proposal_open_contract: expired(2) }));
        jest.advanceTimersByTime(700);
        status(expired(2));
        jest.advanceTimersByTime(820);
        await flush();
        jest.advanceTimersByTime(1279);
        expect(reads(2)).toBe(1);
        jest.advanceTimersByTime(1);
        expect(reads(2)).toBe(2);
        expect(engine.contractId).toBe(2);
        status(sold(2));
    });

    it('ignores a partial reply that crossed the sale and still requires a complete sold status', async () => {
        let reply;
        const { engine, status, sale, reads } = await learn(() => new Promise(resolve => { reply = resolve; }));
        status(expired(2));
        jest.advanceTimersByTime(900);
        sale(2, 201);
        reply({ proposal_open_contract: { ...sold(2), sell_price: null } });
        await flush();
        jest.advanceTimersByTime(0);
        expect(reads(2)).toBe(2);
        expect(engine.contractId).toBe(2);
        expect(engine.updateTotals).toHaveBeenCalledTimes(1);
        status(sold(2));
        reply({ proposal_open_contract: sold(2) });
        await flush();
        expect(engine.updateTotals).toHaveBeenCalledTimes(2);
    });

    it.each(['longer', 'wrong market', 'wrong epoch', 'slow broker', 'stale', 'stop', 'busy', 'reconnect'])(
        'skips early checks on %s', async scenario => {
            const { engine, status, reads } = await learn(async () => ({}), {
                saleEpoch: scenario === 'slow broker' ? 102 : 101,
            });
            if (scenario === 'longer') engine.tradeOptions.duration = 2;
            const contract = expired(2);
            if (scenario === 'wrong market') contract.underlying_symbol = '1HZ50V';
            if (scenario === 'wrong epoch') contract.date_expiry++;
            if (scenario === 'stale') {
                status(sold(2));
                jest.advanceTimersByTime(61000);
                engine.contractId = 3;
                engine.startContractWatchdog();
                Object.assign(contract, expired(3));
            }
            status(contract);
            if (scenario === 'stop') engine.stopContractWatchdog();
            if (scenario === 'busy') for (let i = 0; i < 74; i++) noteSniperCall(api_base.api);
            if (scenario === 'reconnect') {
                createSocket(async () => ({ proposal_open_contract: sold(2) }));
                engine.sniperSettlement.reconnect();
            }
            jest.advanceTimersByTime(1400);
            await flush();
            expect(reads(contract.contract_id)).toBe(0);
            engine.stopContractWatchdog();
        }
    );
});

describe('SignalSniper status timing fields', () => {
    it('counts stream requests separately and records the wait for the final result', () => {
        let time = 0;
        const recorder = createSignalSniperTimingRecorder({ now: () => time, timeOrigin: 10000 });
        recorder.start({ market: '1HZ100V', direction: 'DIGITEVEN' });
        recorder.mark('proposals_requested');
        recorder.mark('price_attempt');
        recorder.mark('price_attempt');
        recorder.mark('buy_sent', { requests: 50 });
        time = 400;
        recorder.mark('buy_accepted');
        recorder.purchaseStatus({ id: 'contract.purchase_received', buy: { contract_id: 1 } });
        recorder.observeSettlement('stream_requested', 1);
        time = 780;
        recorder.observeSettlement('stream_acknowledged', 1);
        recorder.observeSettlement('status_rate_limit', 2, { wait: 2000 });
        time = 1000;
        recorder.observeSettlement('contract_status', 1, { is_expired: 1 });
        recorder.observeSettlement('quote_hint', 1, { source: 'missing_precision' });
        recorder.observeSettlement('quote_hint', 1, { source: 'live_tick' });
        recorder.observeSettlement('quote_hint', 2, { source: 'wrong_contract' });
        recorder.observeSettlement('next_price', 1, { plan: 'reset', requests: 52 });
        time = 2500;
        recorder.observeSettlement('sell_event', 1);
        recorder.observeSettlement('lookup_requested', 1, { reason: 'sell_without_result' });
        recorder.observeSettlement('status_rate_limit', 1, { wait: 2500 });
        time = 5100;
        recorder.observeSettlement('contract_status', 1, { is_sold: 1 }, 'socket_contract_stream');
        recorder.mark('settled');
        recorder.report();
        const [row] = recorder.getRows();
        expect(row.sniper_calls_60s_peak).toBe(52);
        expect(row.expiry_to_sold_ms).toBe(4100);
        expect(row.live_quote_attempts).toBe(2);
        expect(row.advance_requests_for_next).toBe(1);
        expect(row.next_quote_plan).toBe('reset');
        expect(row.next_quote_source).toBe('live_tick');
        expect(row.status_stream_ack_ms).toBe(380);
        expect(row.status_request_count).toBe(2);
        expect(row.lookup_requests_before_settlement).toBe(1);
        expect(row.status_rate_limits).toBe(1);
        expect(row.status_max_defer_ms).toBe(2500);
        expect(row.sell_event_to_sold_ms).toBe(2600);
        expect(row.buy_to_sell_event_ms).toBe(2500);
        expect(row.first_recovery_reason).toBe('sell_without_result');
    });
});
