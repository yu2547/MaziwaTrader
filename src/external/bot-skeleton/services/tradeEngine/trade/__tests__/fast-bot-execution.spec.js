import { getFastBotPurchaseType, takeFastReadyWatch } from '../../utils/fast-bot-execution';

const identifiers = [
    ['dp_root', 'dp_before', 'dp_buy'],
    ['dpai26_root', 'dpai26_before', 'dpai26_buy'],
    ['1#[S[W}OC|2oF#?r]!Q:', '%qFO+D9Q]cuaBo{alwAM', 'ntmp=s5BHO$*yKqzk8y`'],
    ['/x_@CLlCS^G^#AyDs=HT', 'WKBhcIx=}gmy*a5P*vga', ',{0hGLktcVm;D_NDd`$U'],
];
const options = { symbol: '1HZ100V', contractTypes: ['DIGITOVER', 'DIGITUNDER'] };
const trade = { duration: 1, duration_unit: 't', basis: 'stake' };
const workspace = ([root_id, entry_id, buy_id], extra = [], fields = {}) => {
    const buy = { type: 'purchase', id: buy_id, getFieldValue: () => 'DIGITOVER', getNextBlock: () => null, ...fields };
    const root = { type: 'trade_definition', id: root_id };
    const entry = { type: 'before_purchase', id: entry_id, getInputTargetBlock: () => buy };
    return { getAllBlocks: () => [root, entry, buy, ...extra] };
};
describe('catalogue execution-only fast path', () => {
    it.each(identifiers)('recognises %s without modifying trade parameters', (...ids) => {
        expect(getFastBotPurchaseType(workspace(ids), options, trade)).toBe('DIGITOVER');
        expect(trade).toEqual({ duration: 1, duration_unit: 't', basis: 'stake' });
    });
    it('recognises Maziwa Printer AI 2026 on its original one-sided Volatility 75 (1s) contract', () => {
        const ids = ['dpai26_root', 'dpai26_before', 'dpai26_buy'];
        const originalOptions = { symbol: '1HZ75V', contractTypes: ['DIGITOVER'] };
        expect(getFastBotPurchaseType(workspace(ids), originalOptions, trade)).toBe('DIGITOVER');
        expect(getFastBotPurchaseType(workspace(ids, [{ type: 'tick_analysis' }]), originalOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids, [], { getFieldValue: () => 'DIGITUNDER' }), originalOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids), originalOptions, { ...trade, duration: 2 })).toBeNull();
    });
    it.each([
        [['ss_trade_root', 'ss_before', 'ss_purchase'], 'DIGITEVEN', 'DIGITODD'],
        [['da_trade_root', 'da_before', 'da_purchase'], 'CALL', 'PUT'],
    ])('recognises verified single-side catalogue bots without changing the contract', (ids, side, opposite) => {
        const botOptions = { symbol: '1HZ100V', contractTypes: [side, opposite] };
        const fields = { getFieldValue: () => side };
        expect(getFastBotPurchaseType(workspace(ids, [], fields), botOptions, trade)).toBe(side);
        expect(getFastBotPurchaseType(workspace(ids, [], { getFieldValue: () => opposite }), botOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids, [], fields), { ...botOptions, contractTypes: [opposite] }, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids, [{ type: 'last_digit' }], fields), botOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids, [], { ...fields, getNextBlock: () => ({ type: 'controls_if' }) }), botOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids, [], fields), botOptions, { ...trade, duration: 2 })).toBeNull();
        expect(getFastBotPurchaseType(workspace(ids, [], fields), botOptions, { ...trade, basis: 'payout' })).toBeNull();
    });
    it('does not accelerate another bot or a changed purchase condition', () => {
        expect(getFastBotPurchaseType(workspace(['other', 'before', 'buy']), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0], [{ type: 'tick_analysis' }]), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0], [], { getFieldValue: () => 'DIGITUNDER' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0]), options, { ...trade, duration: 5 })).toBeNull();
    });
    const engine = overrides => ({
        fast_first_before_watch: true,
        fast_bot_purchase_type: 'DIGITOVER',
        $scope: {},
        store: { getState: () => ({ scope: 'before', proposalsReady: true }) },
        ...overrides,
    });
    it('consumes a ready first watch once, not on every evaluation', () => {
        const instance = engine();
        expect(takeFastReadyWatch(instance, 'before', true)).toBe(true);
        expect(takeFastReadyWatch(instance, 'before', true)).toBe(false);
    });
    it('preserves pacing, quote readiness and settlement gates', () => {
        expect(takeFastReadyWatch(engine(), 'before', false)).toBe(false);
        expect(takeFastReadyWatch(engine({ contractId: 123 }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ $scope: { stopped: true } }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ store: { getState: () => ({ scope: 'before', proposalsReady: false }) } }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ store: { getState: () => ({ scope: 'during', proposalsReady: true }) } }), 'before', true)).toBe(false);
    });
});
