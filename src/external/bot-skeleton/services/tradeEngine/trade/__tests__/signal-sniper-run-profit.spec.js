import { createSignalSniperLossGuard } from '../../utils/signal-sniper-loss-limit';
import Total from '../Total';

jest.mock('@/components/shared', () => ({ getRoundedNumber: n => Number(n.toFixed(2)) }));
jest.mock('@deriv-com/translations', () => ({}));
jest.mock('../../../../constants/messages', () => ({ LogTypes: {} }));
jest.mock('../../../../utils/error', () => ({}));
jest.mock('../../../../utils/observer', () => ({ observer: { register() {} } }));
jest.mock('../../utils/broadcast', () => ({ info() {}, log() {} }));

const engineFor = (loginid, guard = createSignalSniperLossGuard(1000)) => {
    const engine = new (Total(class {}))();
    engine.accountInfo = { loginid };
    engine.signal_sniper_loss_guard = guard;
    return engine;
};
const settle = (engine, id, net) => engine.updateTotals({
    contract_id: id, sell_price: 100 + net, buy_price: 100, currency: 'USD',
});

describe('SignalSniper Income Target', () => {
    it('excludes earlier wins and losses even when account totals remain visible', () => {
        for (const prior of [90, -90]) {
            const login = 'run-' + prior;
            const earlier = engineFor(login);
            settle(earlier, 1, prior);
            const current = engineFor(login);
            expect(current.getTotalProfit(false)).toBe(0);
            settle(current, 2, 10);
            expect(current.getTotalProfit(false)).toBe(10);
            expect(current.getTotalProfit(false) < 50).toBe(true);
            settle(current, 3, 40);
            expect(current.getTotalProfit(false) < 50).toBe(false);
            expect(current.getTotalProfit(true, 'USD')).toBe(50);
            expect(engineFor(login, null).getTotalProfit(false)).toBe(prior + 50);
        }
    });

    it('preserves confirmed net profit across a display reset and recovery, counting each contract once', () => {
        const active = engineFor('recover');
        settle(active, 1, 14.9);
        settle(active, 2, -5);
        active.clearStatistics();
        expect(active.getTotalProfit(false)).toBe(9.9);
        const resumed = engineFor('recover', active.signal_sniper_loss_guard);
        settle(resumed, '2', -5);
        expect(resumed.getTotalProfit(false)).toBe(9.9);
        settle(resumed, 3, 0.1);
        expect(resumed.getTotalProfit(false)).toBe(10);
        expect(engineFor('recover').getTotalProfit(false)).toBe(0);
    });
});
