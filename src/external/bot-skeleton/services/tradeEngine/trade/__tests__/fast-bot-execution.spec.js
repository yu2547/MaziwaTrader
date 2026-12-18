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
    it('does not accelerate another bot or a changed purchase condition', () => {
        expect(getFastBotPurchaseType(workspace(['other', 'before', 'buy']), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0], [{ type: 'tick_analysis' }]), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0], [], { getFieldValue: () => 'DIGITUNDER' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0]), options, { ...trade, duration: 5 })).toBeNull();
    });
    const dalembertIds = ['da_trade_root', 'da_before', 'da_purchase'];
    const riseFallType = {
        id: 'da_tradetype',
        type: 'trade_definition_tradetype',
        getFieldValue: () => 'callput',
    };
    const dalembertWorkspace = (purchaseType, extra = [], tradeType = riseFallType, fields = {}) =>
        workspace(dalembertIds, [tradeType, ...extra], { getFieldValue: () => purchaseType, ...fields });
    const riseFallOptions = { symbol: '1HZ100V', contractTypes: ['CALL', 'PUT'] };

    it.each([
        ['1HZ100V', 'CALL'],
        ['1HZ75V', 'PUT'],
        ['R_75', 'CALL'],
        ['R_100', 'PUT'],
    ])('recognises unchanged D’Alembert on %s with %s', (symbol, purchaseType) => {
        const selectedOptions = { ...riseFallOptions, symbol };
        const tradeOptions = { ...trade, amount: 4, currency: 'USD' };
        expect(getFastBotPurchaseType(dalembertWorkspace(purchaseType), selectedOptions, tradeOptions)).toBe(purchaseType);
        expect(tradeOptions).toEqual({ ...trade, amount: 4, currency: 'USD' });
        expect(selectedOptions.contractTypes).toEqual(['CALL', 'PUT']);
    });
    it('accepts a single selected Rise/Fall contract and rejects a mismatched purchase', () => {
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL'), { ...riseFallOptions, contractTypes: ['CALL'] }, trade)).toBe('CALL');
        expect(getFastBotPurchaseType(dalembertWorkspace('PUT'), { ...riseFallOptions, contractTypes: ['CALL'] }, trade)).toBeNull();
    });
    it('keeps Higher/Lower, barriers, and other contracts on the ordinary path', () => {
        const higherLowerType = { ...riseFallType, getFieldValue: () => 'higherlower' };
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL', [], higherLowerType), riseFallOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL'), riseFallOptions, { ...trade, barrierOffset: '+0.1' })).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('PUT'), riseFallOptions, { ...trade, duration: 2 })).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('PUT'), { ...riseFallOptions, symbol: 'JD75' }, trade)).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('DIGITEVEN'), { ...riseFallOptions, contractTypes: ['DIGITEVEN'] }, trade)).toBeNull();
    });
    it('keeps D’Alembert edits that add conditions or further purchase blocks on the ordinary path', () => {
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL', [{ type: 'tick_analysis' }]), riseFallOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL', [{ type: 'purchase', id: 'other-buy' }]), riseFallOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL', [], riseFallType, { getNextBlock: () => ({ type: 'notify' }) }), riseFallOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(dalembertWorkspace('CALL', [], riseFallType, { disabled: true }), riseFallOptions, trade)).toBeNull();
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
    it.each(['CALL', 'PUT'])('applies a ready watch only once for %s', purchaseType => {
        const instance = engine({ fast_bot_purchase_type: purchaseType });
        expect(takeFastReadyWatch(instance, 'before', true)).toBe(true);
        expect(takeFastReadyWatch(instance, 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ fast_bot_purchase_type: purchaseType, contractId: 'open' }), 'before', true)).toBe(false);
    });
    it('preserves pacing, quote readiness and settlement gates', () => {
        expect(takeFastReadyWatch(engine(), 'before', false)).toBe(false);
        expect(takeFastReadyWatch(engine({ contractId: 123 }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ $scope: { stopped: true } }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ store: { getState: () => ({ scope: 'before', proposalsReady: false }) } }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ store: { getState: () => ({ scope: 'during', proposalsReady: true }) } }), 'before', true)).toBe(false);
    });
});
