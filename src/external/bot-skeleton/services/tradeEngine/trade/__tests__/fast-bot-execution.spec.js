import {
    cancelEarlySettlementCheck,
    getAlphaSettlementDelay,
    getFastBotPurchaseType,
    getSignalSniperDirection,
    getSignalSniperSettlementDelay,
    scheduleEarlySettlementCheck,
    takeFastReadyWatch,
} from '../../utils/fast-bot-execution';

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
        expect(getFastBotPurchaseType(workspace(ids), originalOptions, { ...trade, duration: 2 })).toBe('DIGITOVER');
    });
    it('does not accelerate another bot or a changed purchase condition', () => {
        expect(getFastBotPurchaseType(workspace(['other', 'before', 'buy']), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[0], [{ type: 'tick_analysis' }]), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[2], [], { getFieldValue: () => 'DIGITUNDER' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[2]), options, { ...trade, duration: 5 })).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[2]), { ...options, symbol: 'R_100' }, trade)).toBeNull();
    });

    const printerWorkspace = (purchaseType, extra = [], fields = {}) =>
        workspace(identifiers[0], extra, { getFieldValue: () => purchaseType, ...fields });
    // All existing builder directions are eligible if selected for Bot11.
    // Market/contract combinations still need to be offered by Deriv.
    const selectedContracts = [
        ['1HZ75V', 'DIGITOVER'], ['R_100', 'DIGITUNDER'],
        ['R_75', 'DIGITEVEN'], ['1HZ10V', 'DIGITODD'],
        ['JD75', 'DIGITMATCH'], ['JD100', 'DIGITDIFF'],
        ['R_50', 'CALL'], ['1HZ100V', 'PUT'],
        ['BOOM1000', 'CALLE'], ['CRASH1000', 'PUTE'],
        ['frxEURUSD', 'ONETOUCH'], ['frxGBPUSD', 'NOTOUCH'],
        ['R_25', 'EXPIRYRANGE'], ['R_25', 'EXPIRYMISS'],
        ['R_50', 'RANGE'], ['R_50', 'UPORDOWN'],
        ['R_100', 'ASIANU'], ['R_100', 'ASIAND'],
        ['R_75', 'TICKHIGH'], ['R_75', 'TICKLOW'],
        ['R_100', 'RESETCALL'], ['R_100', 'RESETPUT'],
        ['R_100', 'RUNHIGH'], ['R_100', 'RUNLOW'],
        ['R_100', 'CALLSPREAD'], ['R_100', 'PUTSPREAD'],
        ['R_100', 'MULTUP'], ['R_100', 'MULTDOWN'], ['R_100', 'ACCU'],
    ];
    it.each(selectedContracts)('recognises Bot11 selected %s / %s without modifying options', (symbol, purchaseType) => {
        const selected = Object.freeze({ symbol, contractTypes: Object.freeze([purchaseType]) });
        const parameters = Object.freeze({ ...trade, amount: 2, currency: 'USD' });
        expect(getFastBotPurchaseType(printerWorkspace(purchaseType), selected, parameters)).toBe(purchaseType);
        expect(parameters).toEqual({ ...trade, amount: 2, currency: 'USD' });
        expect(selected).toEqual({ symbol, contractTypes: [purchaseType] });
    });
    it('keeps Bot11 duration, barrier, prediction, limit and payout basis unchanged', () => {
        const cases = [
            ['DIGITUNDER', { ...trade, duration: 5, prediction: 7 }],
            ['CALL', { ...trade, duration: 3, duration_unit: 'm', barrierOffset: '+0.1' }],
            ['EXPIRYRANGE', { ...trade, duration: 1, duration_unit: 'h', barrierOffset: '+0.2', secondBarrierOffset: '-0.2' }],
            ['MULTUP', { basis: 'stake', multiplier: 100, limit_order: Object.freeze({ stop_loss: 1, take_profit: 5 }) }],
            ['ACCU', { basis: 'stake', growth_rate: 0.02 }],
            ['DIGITMATCH', { ...trade, basis: 'payout', prediction: 4 }],
        ];
        cases.forEach(([purchaseType, params]) => {
            const parameters = Object.freeze({ ...params, amount: 2, currency: 'USD' });
            const selected = { symbol: 'R_100', contractTypes: [purchaseType] };
            expect(getFastBotPurchaseType(printerWorkspace(purchaseType), selected, parameters)).toBe(purchaseType);
            expect(parameters).toEqual({ ...params, amount: 2, currency: 'USD' });
        });
    });
    it('only accelerates Bot11’s selected single unconditional purchase', () => {
        expect(getFastBotPurchaseType(printerWorkspace('DIGITUNDER'), options, trade)).toBe('DIGITUNDER');
        expect(getFastBotPurchaseType(printerWorkspace('DIGITUNDER'), { ...options, contractTypes: ['DIGITOVER'] }, trade)).toBeNull();
        expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER'), { ...options, symbol: '' }, trade)).toBeNull();
        expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER'), options, { ...trade, basis: 'invalid' })).toBeNull();
        expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER'), options, undefined)).toBeNull();
        ['tick_analysis', 'ask_price', 'payout', 'purchase'].forEach(type => {
            expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER', [{ type }]), options, trade)).toBeNull();
        });
        expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER', [], { disabled: true }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER', [], { id: 'changed' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(printerWorkspace('DIGITOVER', [], { getNextBlock: () => ({ type: 'notify' }) }), options, trade)).toBeNull();
    });

    const expertWorkspace = (purchaseType, extra = [], fields = {}) =>
        workspace(identifiers[3], extra, { getFieldValue: () => purchaseType, ...fields });
    it.each(selectedContracts)('recognises Expert Speed selected %s / %s without changing options', (symbol, purchaseType) => {
        const selected = Object.freeze({ symbol, contractTypes: Object.freeze([purchaseType]) });
        const parameters = Object.freeze({ ...trade, amount: 1, currency: 'USD' });
        expect(getFastBotPurchaseType(expertWorkspace(purchaseType), selected, parameters)).toBe(purchaseType);
        expect(parameters).toEqual({ ...trade, amount: 1, currency: 'USD' });
        expect(selected).toEqual({ symbol, contractTypes: [purchaseType] });
    });
    it('preserves the Expert Speed default one-sided Over 2 contract', () => {
        const parameters = Object.freeze({ ...trade, amount: 1, currency: 'USD', prediction: 2 });
        const selected = Object.freeze({ symbol: '1HZ75V', contractTypes: Object.freeze(['DIGITOVER']) });
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER'), selected, parameters)).toBe('DIGITOVER');
        expect(parameters).toEqual({ ...trade, amount: 1, currency: 'USD', prediction: 2 });
    });
    it('does not change Expert Speed contract duration, stake, barriers, prediction or limit orders', () => {
        const cases = [
            ['DIGITUNDER', { ...trade, duration: 5, prediction: 7 }],
            ['CALL', { ...trade, duration: 3, duration_unit: 'm', barrierOffset: '+0.1' }],
            ['EXPIRYRANGE', { ...trade, duration: 1, duration_unit: 'h', barrierOffset: '+0.2', secondBarrierOffset: '-0.2' }],
            ['MULTUP', { basis: 'stake', multiplier: 100, limit_order: Object.freeze({ stop_loss: 1, take_profit: 5 }) }],
            ['ACCU', { basis: 'stake', growth_rate: 0.02 }],
            ['DIGITMATCH', { ...trade, basis: 'payout', prediction: 4 }],
        ];
        cases.forEach(([purchaseType, params]) => {
            const parameters = Object.freeze({ ...params, amount: 8, currency: 'USD' });
            const selected = { symbol: 'R_100', contractTypes: [purchaseType] };
            expect(getFastBotPurchaseType(expertWorkspace(purchaseType), selected, parameters)).toBe(purchaseType);
            expect(parameters).toEqual({ ...params, amount: 8, currency: 'USD' });
        });
    });
    it('only accelerates the original Expert Speed single unconditional purchase', () => {
        expect(getFastBotPurchaseType(expertWorkspace('DIGITUNDER'), options, trade)).toBe('DIGITUNDER');
        expect(getFastBotPurchaseType(expertWorkspace('DIGITUNDER'), { ...options, contractTypes: ['DIGITOVER'] }, trade)).toBeNull();
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER'), { ...options, symbol: '' }, trade)).toBeNull();
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER'), options, { ...trade, basis: 'invalid' })).toBeNull();
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER'), options, undefined)).toBeNull();
        ['tick_analysis', 'ask_price', 'payout', 'purchase'].forEach(type => {
            expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER', [{ type }]), options, trade)).toBeNull();
        });
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER', [], { disabled: true }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER', [], { id: 'changed' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(expertWorkspace('DIGITOVER', [], { getNextBlock: () => ({ type: 'notify' }) }), options, trade)).toBeNull();
    });
    it('does not expand Alpha Bot eligibility to other markets or directions', () => {
        expect(getFastBotPurchaseType(workspace(identifiers[2]), { ...options, symbol: 'R_75' }, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[2], [], { getFieldValue: () => 'DIGITUNDER' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(workspace(identifiers[2]), options, { ...trade, duration: 5 })).toBeNull();
    });

    const maziwaWorkspace = (purchaseType, extra = [], fields = {}) =>
        workspace(identifiers[1], extra, { getFieldValue: () => purchaseType, ...fields });
    it.each(selectedContracts)('recognises Maziwa Printer AI selected %s / %s without modifying options', (symbol, purchaseType) => {
        const selected = Object.freeze({ symbol, contractTypes: Object.freeze([purchaseType]) });
        const parameters = Object.freeze({ ...trade, amount: 2, currency: 'USD' });
        expect(getFastBotPurchaseType(maziwaWorkspace(purchaseType), selected, parameters)).toBe(purchaseType);
        expect(parameters).toEqual({ ...trade, amount: 2, currency: 'USD' });
        expect(selected).toEqual({ symbol, contractTypes: [purchaseType] });
    });
    it('preserves Maziwa Printer AI default one-sided Over 1 contract', () => {
        const parameters = Object.freeze({ ...trade, amount: 2, currency: 'USD', prediction: 1 });
        const selected = Object.freeze({ symbol: '1HZ75V', contractTypes: Object.freeze(['DIGITOVER']) });
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER'), selected, parameters)).toBe('DIGITOVER');
        expect(parameters).toEqual({ ...trade, amount: 2, currency: 'USD', prediction: 1 });
    });
    it('does not modify Maziwa Printer AI duration, stake, barrier, prediction or limit orders', () => {
        const cases = [
            ['DIGITUNDER', { ...trade, duration: 5, prediction: 7 }],
            ['CALL', { ...trade, duration: 3, duration_unit: 'm', barrierOffset: '+0.1' }],
            ['EXPIRYRANGE', { ...trade, duration: 1, duration_unit: 'h', barrierOffset: '+0.2', secondBarrierOffset: '-0.2' }],
            ['MULTUP', { basis: 'stake', multiplier: 100, limit_order: Object.freeze({ stop_loss: 1, take_profit: 5 }) }],
            ['ACCU', { basis: 'stake', growth_rate: 0.02 }],
            ['DIGITMATCH', { ...trade, basis: 'payout', prediction: 4 }],
        ];
        cases.forEach(([purchaseType, params]) => {
            const parameters = Object.freeze({ ...params, amount: 4, currency: 'USD' });
            const selected = { symbol: 'R_100', contractTypes: [purchaseType] };
            expect(getFastBotPurchaseType(maziwaWorkspace(purchaseType), selected, parameters)).toBe(purchaseType);
            expect(parameters).toEqual({ ...params, amount: 4, currency: 'USD' });
        });
    });
    it('only accelerates Maziwa Printer AI single unconditional purchase', () => {
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITUNDER'), options, trade)).toBe('DIGITUNDER');
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITUNDER'), { ...options, contractTypes: ['DIGITOVER'] }, trade)).toBeNull();
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER'), { ...options, symbol: '' }, trade)).toBeNull();
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER'), options, { ...trade, basis: 'invalid' })).toBeNull();
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER'), options, undefined)).toBeNull();
        ['tick_analysis', 'ask_price', 'payout', 'purchase'].forEach(type => {
            expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER', [{ type }]), options, trade)).toBeNull();
        });
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER', [], { disabled: true }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER', [], { id: 'changed' }), options, trade)).toBeNull();
        expect(getFastBotPurchaseType(maziwaWorkspace('DIGITOVER', [], { getNextBlock: () => ({ type: 'notify' }) }), options, trade)).toBeNull();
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
    const sniperIds = ['ss_trade_root', 'ss_before', 'ss_purchase'];
    const evenOddType = {
        id: 'ss_tradetype',
        type: 'trade_definition_tradetype',
        getFieldValue: () => 'evenodd',
    };
    const sniperWorkspace = (purchaseType, extra = [], tradeType = evenOddType, fields = {}) =>
        workspace(sniperIds, [tradeType, ...extra], { getFieldValue: () => purchaseType, ...fields });
    const evenOddOptions = { symbol: '1HZ100V', contractTypes: ['DIGITEVEN', 'DIGITODD'] };

    const sniperMarkets = [
        '1HZ10V', '1HZ15V', '1HZ25V', '1HZ30V', '1HZ50V', '1HZ75V', '1HZ90V', '1HZ100V',
        'R_10', 'R_25', 'R_50', 'R_75', 'R_100', 'JD10', 'JD25', 'JD50', 'JD75', 'JD100',
    ];
    it.each(sniperMarkets.flatMap(symbol => [[symbol, 'DIGITEVEN'], [symbol, 'DIGITODD']]))(
        'recognises SignalSniper on %s with %s without changing parameters', (symbol, purchaseType) => {
            const selectedOptions = { ...evenOddOptions, symbol };
            const tradeOptions = { ...trade, amount: 4, currency: 'USD' };
            const ws = sniperWorkspace(purchaseType);
            const fast = getFastBotPurchaseType(ws, selectedOptions, tradeOptions);
            expect(fast).toBe(purchaseType);
            expect(getSignalSniperSettlementDelay(ws, selectedOptions, fast)).toBe(symbol.startsWith('1HZ') ? 1100 : 2100);
            expect(tradeOptions).toEqual({ ...trade, amount: 4, currency: 'USD' });
            expect(selectedOptions.contractTypes).toEqual(['DIGITEVEN', 'DIGITODD']);
        }
    );
    it('accepts selected Even/Odd contracts but rejects a mismatched or changed contract type', () => {
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN'), { ...evenOddOptions, contractTypes: ['DIGITEVEN'] }, trade)).toBe('DIGITEVEN');
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITODD'), { ...evenOddOptions, contractTypes: ['DIGITEVEN'] }, trade)).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITOVER'), { ...evenOddOptions, contractTypes: ['DIGITOVER'] }, trade)).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN', [], { ...evenOddType, getFieldValue: () => 'overunder' }), evenOddOptions, trade)).toBeNull();
    });
    it('keeps SignalSniper longer durations, unsupported markets and changed entry conditions on the ordinary path', () => {
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN'), evenOddOptions, { ...trade, duration: 2 })).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN'), evenOddOptions, { ...trade, basis: 'payout' })).toBeNull();
        for (const symbol of ['JD', 'JD99', 'JD75extra', 'BOOM1000']) {
            expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN'), { ...evenOddOptions, symbol }, trade)).toBeNull();
        }
        const jump = { ...evenOddOptions, symbol: 'JD75' };
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN'), jump, { ...trade, duration: 2 })).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITODD', [{ type: 'tick_analysis' }]), jump, trade)).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN', [{ type: 'tick_analysis' }]), evenOddOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN', [{ type: 'purchase', id: 'other-buy' }]), evenOddOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN', [], evenOddType, { getNextBlock: () => ({ type: 'notify' }) }), evenOddOptions, trade)).toBeNull();
        expect(getFastBotPurchaseType(sniperWorkspace('DIGITEVEN', [], evenOddType, { disabled: true }), evenOddOptions, trade)).toBeNull();
    });

    const directionWorkspace = (contractType, purchaseType, extra = [], type = 'evenodd') => {
        const tradeType = {...evenOddType, getFieldValue: () => type};
        const contract = {id: 'ss_contracttype', type: 'trade_definition_contracttype', getFieldValue: () => contractType};
        return sniperWorkspace(purchaseType, [contract, ...extra], tradeType);
    };
    it.each([
        ['DIGITEVEN', 'DIGITEVEN', 'DIGITEVEN'],
        ['DIGITODD', 'DIGITODD', 'DIGITODD'],
        ['DIGITEVEN', 'DIGITODD', 'DIGITEVEN'],
        ['DIGITODD', 'DIGITEVEN', 'DIGITODD'],
        ['both', 'DIGITEVEN', 'DIGITEVEN'],
        ['both', 'DIGITODD', 'DIGITODD'],
        ['', '', 'DIGITEVEN'],
    ])('keeps SignalSniper selected %s over old purchase %s', (selected, oldBuy, expected) => {
        const ws = directionWorkspace(selected, oldBuy);
        expect(getSignalSniperDirection(ws)).toBe(expected);
        for (const symbol of ['1HZ50V', '1HZ75V', 'R_100', 'R_75']) {
            expect(getFastBotPurchaseType(ws, {symbol, contractTypes: [expected]}, trade)).toBe(expected);
        }
    });
    it('does not change other market types, conditional purchase stacks or other bots', () => {
        expect(getSignalSniperDirection(directionWorkspace('DIGITODD', 'DIGITEVEN', [], 'overunder'))).toBeNull();
        expect(getSignalSniperDirection(directionWorkspace('DIGITODD', 'DIGITEVEN', [{type: 'purchase', id: 'extra'}]))).toBeNull();
        expect(getSignalSniperDirection(workspace(identifiers[2]))).toBeNull();
        expect(getFastBotPurchaseType(directionWorkspace('DIGITODD', 'DIGITEVEN'), {symbol: '1HZ50V', contractTypes: ['DIGITEVEN']}, trade)).toBeNull();
    });

    it.each([
        ['1HZ100V', 'DIGITEVEN', 1100],
        ['1HZ75V', 'DIGITODD', 1100],
        ['R_75', 'DIGITEVEN', 2100],
        ['R_100', 'DIGITODD', 2100],
    ])('uses SignalSniper early settlement read on %s / %s', (symbol, purchaseType, expectedDelay) => {
        const selected = { ...evenOddOptions, symbol };
        const ws = sniperWorkspace(purchaseType);
        expect(getSignalSniperSettlementDelay(ws, selected, getFastBotPurchaseType(ws, selected, trade))).toBe(expectedDelay);
    });
    it('does not enable early settlement reads for unrelated or conditional strategies', () => {
        const conditional = sniperWorkspace('DIGITEVEN', [{ type: 'tick_analysis' }]);
        expect(getSignalSniperSettlementDelay(conditional, evenOddOptions, getFastBotPurchaseType(conditional, evenOddOptions, trade))).toBeNull();
        expect(getSignalSniperSettlementDelay(workspace(identifiers[0]), evenOddOptions, 'DIGITEVEN')).toBeNull();
        expect(getSignalSniperSettlementDelay(workspace(identifiers[1]), evenOddOptions, 'DIGITODD')).toBeNull();
        expect(getSignalSniperSettlementDelay(sniperWorkspace('DIGITEVEN'), { ...evenOddOptions, symbol: 'JD75' }, null)).toBeNull();
        expect(getSignalSniperSettlementDelay(sniperWorkspace('DIGITEVEN'), evenOddOptions, null)).toBeNull();
    });
    const alphaWorkspace = (purchaseType, extra = [], fields = {}) =>
        workspace(identifiers[2], extra, { getFieldValue: () => purchaseType, ...fields });
    it.each([
        ['1HZ100V', 'DIGITOVER', 1350], ['1HZ75V', 'DIGITUNDER', 1350],
        ['1HZ75V', 'DIGITEVEN', 1350], ['1HZ50V', 'DIGITODD', 1350],
        ['1HZ25V', 'DIGITMATCH', 1350], ['1HZ10V', 'DIGITDIFF', 1350],
        ['R_100', 'DIGITOVER', 2350], ['R_75', 'DIGITUNDER', 2350],
        ['R_75', 'DIGITEVEN', 2350], ['R_50', 'DIGITODD', 2350],
        ['R_25', 'DIGITMATCH', 2350], ['R_10', 'DIGITDIFF', 2350],
    ])('uses Alpha early settlement read on %s / %s without changing trade options', (symbol, type, delay) => {
        const selected = Object.freeze({symbol, contractTypes: Object.freeze([type])});
        const params = Object.freeze({...trade, amount: 50, prediction: 3});
        expect(getAlphaSettlementDelay(alphaWorkspace(type), selected, params)).toBe(delay);
        expect(params).toEqual({...trade, amount: 50, prediction: 3});
        // Existing ready-quote purchase eligibility must not broaden.
        expect(getFastBotPurchaseType(alphaWorkspace(type), selected, params)).toBe(
            /^1HZ/.test(symbol) && type === 'DIGITOVER' ? type : null
        );
    });
    it('keeps non-target bots and longer or unsupported Alpha contracts on their existing settlement path', () => {
        const selected = {symbol: 'R_75', contractTypes: ['DIGITOVER']};
        expect(getAlphaSettlementDelay(workspace(identifiers[0]), selected, trade)).toBeNull();
        expect(getAlphaSettlementDelay(workspace(identifiers[1]), selected, trade)).toBeNull();
        expect(getAlphaSettlementDelay(workspace(identifiers[3]), selected, trade)).toBeNull();
        expect(getAlphaSettlementDelay(sniperWorkspace('DIGITEVEN'), evenOddOptions, trade)).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER'), selected, {...trade, duration: 2})).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER'), selected, {...trade, duration_unit: 'm'})).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER'), selected, {...trade, basis: 'payout'})).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER'), {...selected, symbol: 'JD75'}, trade)).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('CALL'), {...selected, contractTypes: ['CALL']}, trade)).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITUNDER'), selected, trade)).toBeNull();
    });
    it('rejects changed or multiple Alpha entry/purchase blocks', () => {
        const selected = {symbol: '1HZ75V', contractTypes: ['DIGITOVER']};
        ['tick_analysis', 'ask_price', 'payout', 'purchase', 'before_purchase', 'trade_definition'].forEach(type => {
            expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER', [{type}]), selected, trade)).toBeNull();
        });
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER', [], {disabled: true}), selected, trade)).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER', [], {id: 'changed'}), selected, trade)).toBeNull();
        expect(getAlphaSettlementDelay(alphaWorkspace('DIGITOVER', [], {getNextBlock: () => ({type: 'notify'})}), selected, trade)).toBeNull();
    });
    describe('catalogue early settlement recovery timer', () => {
        const api = () => ({ is_stopping: false, is_authorized: true });
        const makeEngine = (delay = 1350) => {
            const instance = {
                early_settlement_delay: delay,
                contractId: '123',
                $scope: {},
                queryOpenContract: jest.fn(),
            };
            instance.expectedContractId = id => instance.contractId === id;
            return instance;
        };
        beforeEach(() => { jest.useFakeTimers(); });
        afterEach(() => { jest.useRealTimers(); });
        it.each([1350, 2350])('reads an exact still-open contract only once after %s ms', delay => {
            const instance = makeEngine(delay);
            scheduleEarlySettlementCheck(instance, api());
            jest.advanceTimersByTime(delay - 1);
            expect(instance.queryOpenContract).not.toHaveBeenCalled();
            jest.advanceTimersByTime(1);
            expect(instance.queryOpenContract).toHaveBeenCalledTimes(1);
            expect(instance.queryOpenContract).toHaveBeenLastCalledWith('123');
            // A read is not an assumed result; the engine still holds the contract.
            expect(instance.contractId).toBe('123');
            jest.advanceTimersByTime(6000);
            expect(instance.queryOpenContract).toHaveBeenCalledTimes(1);
        });
        it.each(['settlement', 'sell notification', 'stopped'])('cancels the extra read on %s', () => {
            const instance = makeEngine();
            scheduleEarlySettlementCheck(instance, api());
            cancelEarlySettlementCheck(instance);
            jest.advanceTimersByTime(6000);
            expect(instance.queryOpenContract).not.toHaveBeenCalled();
            expect(instance.early_settlement_timer).toBeNull();
        });
        it('never reads another contract, a stopped run or unauthorized session', () => {
            const cases = [
                instance => { instance.contractId = '456'; },
                instance => { instance.$scope.stopped = true; },
                instance => { instance.is_contract_watchdog_cancelled = true; },
                (instance, session) => { session.is_stopping = true; },
                (instance, session) => { session.is_authorized = false; },
            ];
            cases.forEach(change => {
                const instance = makeEngine();
                const session = api();
                scheduleEarlySettlementCheck(instance, session);
                change(instance, session);
                jest.advanceTimersByTime(6000);
                expect(instance.queryOpenContract).not.toHaveBeenCalled();
            });
        });
        it('does not schedule any additional reads for other bots or virtual contracts', () => {
            const other = makeEngine(null);
            const noContract = makeEngine();
            noContract.contractId = '';
            scheduleEarlySettlementCheck(other, api());
            scheduleEarlySettlementCheck(noContract, api());
            jest.advanceTimersByTime(6000);
            expect(other.queryOpenContract).not.toHaveBeenCalled();
            expect(noContract.queryOpenContract).not.toHaveBeenCalled();
        });
        it('replacing a pending timer cannot leave two reads queued', () => {
            const instance = makeEngine();
            scheduleEarlySettlementCheck(instance, api());
            jest.advanceTimersByTime(1000);
            scheduleEarlySettlementCheck(instance, api());
            jest.advanceTimersByTime(350);
            expect(instance.queryOpenContract).not.toHaveBeenCalled();
            jest.advanceTimersByTime(1000);
            expect(instance.queryOpenContract).toHaveBeenCalledTimes(1);
        });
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
    it.each(['DIGITEVEN', 'DIGITODD'])('preserves one-shot, open-contract and pacing gating for %s', purchaseType => {
        const instance = engine({ fast_bot_purchase_type: purchaseType });
        expect(takeFastReadyWatch(instance, 'before', true)).toBe(true);
        expect(takeFastReadyWatch(instance, 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ fast_bot_purchase_type: purchaseType, contractId: 'open' }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ fast_bot_purchase_type: purchaseType }), 'before', false)).toBe(false);
    });
    it('preserves pacing, quote readiness and settlement gates', () => {
        expect(takeFastReadyWatch(engine(), 'before', false)).toBe(false);
        expect(takeFastReadyWatch(engine({ contractId: 123 }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ $scope: { stopped: true } }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ store: { getState: () => ({ scope: 'before', proposalsReady: false }) } }), 'before', true)).toBe(false);
        expect(takeFastReadyWatch(engine({ store: { getState: () => ({ scope: 'during', proposalsReady: true }) } }), 'before', true)).toBe(false);
    });
});
