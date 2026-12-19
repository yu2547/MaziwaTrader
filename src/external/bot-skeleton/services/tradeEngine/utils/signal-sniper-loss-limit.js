/**
 * SignalSniper's visible "Loss value" is a positive run-local monetary loss
 * limit. This ledger is independent of the Transactions/Statistics reset.
 * Only broker-confirmed settlements contribute; never infer a tick outcome.
 */
export const isSignalSniperLossWorkspace = workspace =>
    (workspace?.getAllBlocks?.() ?? []).some(block => block.type === 'trade_definition' && block.id === 'ss_trade_root');

const invalidLimit = () => new Error('SignalSniper: Loss value must be a positive numeric amount before running.');

export const readSignalSniperLossLimit = workspace => {
    if (!isSignalSniperLossWorkspace(workspace)) return null;
    const setter = workspace.getBlockById?.('ss_set_loss_value');
    const field = setter?.getField?.('VAR');
    const variable = field?.getVariable?.();
    const value = setter?.getInputTargetBlock?.('VALUE');
    const raw = value?.getFieldValue?.('NUM');
    const validVariable = setter?.getFieldValue?.('VAR') === 'ss_lossValue' ||
        variable?.getId?.() === 'ss_lossValue' || variable?.name === 'Loss value';
    if (setter?.type !== 'variables_set' || !validVariable ||
        setter.isEnabled?.() === false || setter.disabled === true ||
        value?.type !== 'math_number' || value.isEnabled?.() === false ||
        raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw)) || Number(raw) <= 0) {
        throw invalidLimit();
    }
    return Number(raw);
};

export const createSignalSniperLossGuard = limit => {
    if (!Number.isFinite(limit) || limit <= 0) throw invalidLimit();
    let net = 0;
    let reason = '';
    let runCurrency;
    const settledIds = new Set();
    const latch = message => {
        if (!reason) reason = message;
        return reason;
    };
    // Only compensate binary floating point noise; the currency-rounded
    // broker P/L is recorded by Total.updateTotals.
    const atLeast = (a, b) => a >= b || Math.abs(a - b) <= Number.EPSILON * 4 * Math.max(1, Math.abs(a), Math.abs(b));
    const over = (a, b) => a > b && !atLeast(b, a);
    return {
        record(contractId, profit, currency, roundMoney) {
            if (contractId === null || contractId === undefined || contractId === '' || profit === null || profit === undefined || profit === '' || !Number.isFinite(Number(profit))) {
                latch('SignalSniper stopped: could not verify settled profit/loss. Check account reports.');
                return;
            }
            if (runCurrency && currency !== runCurrency) {
                latch('SignalSniper stopped: account currency changed during the run.');
                return;
            }
            if (currency) runCurrency = currency;
            const id = String(contractId);
            if (settledIds.has(id)) return;
            settledIds.add(id);
            try {
                const rounded = roundMoney(net + Number(profit), currency);
                const updated = Number(rounded);
                if (rounded === null || rounded === undefined || rounded === '' || !Number.isFinite(updated)) throw new Error('Invalid settled profit/loss');
                net = updated;
            } catch {
                latch('SignalSniper stopped: could not verify settled profit/loss. Check account reports.');
                return;
            }
            if (atLeast(-net, limit)) latch('SignalSniper stopped: Loss value reached (' + limit + '). Session P/L: ' + net + '.');
        },
        reached() { return reason; },
        beforeBuy(amount, basis, currency) {
            if (reason) return reason;
            if (runCurrency && currency && currency !== runCurrency) return latch('SignalSniper stopped: account currency changed during the run.');
            if (currency) runCurrency = currency;
            const stake = Number(amount);
            if (basis !== 'stake' || !Number.isFinite(stake) || stake <= 0) {
                return latch('SignalSniper stopped: cannot verify the maximum stake against Loss value.');
            }
            if (atLeast(-net, limit)) return latch('SignalSniper stopped: Loss value reached (' + limit + '). Session P/L: ' + net + '.');
            if (over(stake - net, limit)) {
                return latch('SignalSniper stopped: next stake would exceed Loss value (' + limit + '). Session P/L: ' + net + '.');
            }
            return '';
        },
        getNetProfit() { return net; },
    };
};