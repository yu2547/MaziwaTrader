import { createSignalSniperLossGuard, readSignalSniperLossLimit } from '../../utils/signal-sniper-loss-limit';

const round = n => Number(n.toFixed(2));
const record = (guard, id, pnl) => guard.record(id, pnl, 'USD', round);
const workspace = amount => {
    const root = { id: 'ss_trade_root', type: 'trade_definition' };
    const setter = {
        type: 'variables_set',
        getFieldValue: () => 'ss_lossValue',
        getInputTargetBlock: () => ({ type: 'math_number', getFieldValue: () => amount }),
    };
    return { getAllBlocks: () => [root, setter], getBlockById: id => id === 'ss_set_loss_value' ? setter : null };
};

describe('SignalSniper Loss value', () => {
    it.each([50, 100, 1000, 12.34, '50.25'])('reads the numeric amount %s from the existing builder block', amount => {
        expect(readSignalSniperLossLimit(workspace(amount))).toBe(Number(amount));
    });
    it.each([0, -50, NaN, Infinity, '', null, undefined])('rejects invalid loss value %s instead of trading without a limit', amount => {
        expect(() => readSignalSniperLossLimit(workspace(amount))).toThrow();
    });
    it('does not add a loss limit to another bot', () => {
        expect(readSignalSniperLossLimit({ getAllBlocks: () => [{ id: 'other', type: 'trade_definition' }] })).toBeNull();
    });
    it.each([50, 100, 1000, 12.34])('latches when cumulative settled P/L reaches exactly -%s', amount => {
        const guard = createSignalSniperLossGuard(amount);
        expect(guard.beforeBuy(amount, 'stake')).toBe('');
        record(guard, '1', -amount);
        expect(Boolean(guard.reached())).toBe(true);
        expect(Boolean(guard.beforeBuy(1, 'stake'))).toBe(true);
    });
    it('does not authorize a stake greater than the remaining loss budget', () => {
        const guard = createSignalSniperLossGuard(1000);
        record(guard, 'a', -552.56);
        expect(guard.beforeBuy(447.44, 'stake')).toBe('');
        expect(Boolean(guard.beforeBuy(800, 'stake'))).toBe(true);
        expect(guard.getNetProfit()).toBe(-552.56);
    });
    it('counts net results, not gross losing stakes or account balance', () => {
        const guard = createSignalSniperLossGuard(100);
        record(guard, '1', -50);
        record(guard, '2', 30);
        expect(guard.getNetProfit()).toBe(-20);
        expect(guard.beforeBuy(80, 'stake')).toBe('');
        record(guard, '3', -80);
        expect(Boolean(guard.reached())).toBe(true);
    });
    it('deduplicates repeated settled contracts and maintains the same ledger across UI clears', () => {
        const guard = createSignalSniperLossGuard(100);
        record(guard, 1, -40);
        record(guard, '1', -40);
        expect(guard.getNetProfit()).toBe(-40);
        expect(guard.beforeBuy(60, 'stake')).toBe('');
        record(guard, 2, -60);
        expect(Boolean(guard.reached())).toBe(true);
        expect(createSignalSniperLossGuard(100).getNetProfit()).toBe(0);
    });
    it('blocks a first stake above the limit without changing the stake', () => {
        const guard = createSignalSniperLossGuard(50);
        expect(Boolean(guard.beforeBuy(100, 'stake'))).toBe(true);
        expect(guard.getNetProfit()).toBe(0);
    });
    it('fails closed on unverified settlement and payout basis', () => {
        const guard = createSignalSniperLossGuard(100);
        record(guard, null, -50);
        expect(Boolean(guard.reached())).toBe(true);
        expect(Boolean(createSignalSniperLossGuard(100).beforeBuy(50, 'payout'))).toBe(true);
    });
    it('handles fractional USD amounts without stopping on floating point noise', () => {
        const guard = createSignalSniperLossGuard(0.30);
        record(guard, '1', -0.1);
        expect(guard.beforeBuy(0.2, 'stake')).toBe('');
        record(guard, '2', -0.2);
        expect(Boolean(guard.reached())).toBe(true);
    });
});

describe('SignalSniper loss diagnostics', () => {
    it('distinguishes a blocked next stake from a reached limit without changing the budget', () => {
        const guard = createSignalSniperLossGuard(500);
        record(guard, 1, 169);
        record(guard, 2, -100);
        record(guard, 3, -200);
        expect(guard.beforeBuy(369, 'stake')).toBe('');
        const message = guard.beforeBuy(400, 'stake');
        expect(message.includes('400')).toBe(true);
        expect(message.includes('369')).toBe(true);
        expect(guard.getStopCode()).toBe('next_stake_exceeds_limit');
        expect(guard.getNetProfit()).toBe(-131);
        expect(guard.beforeBuy(1, 'stake')).toBe(message);
        const hit = createSignalSniperLossGuard(50);
        record(hit, 1, -50);
        expect(hit.getStopCode()).toBe('loss_limit_reached');
    });
});
