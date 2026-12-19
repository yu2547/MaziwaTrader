/**
 * A buy is not an idempotent request. Only an explicit broker rejection of
 * this exact proposal permits a fresh quote and one replacement submission.
 * Never resend an order after timeout, disconnect, rate limit, or an
 * unrecognised/missing acknowledgement. Stop for account reconciliation.
 */
const stopError = message => Object.assign(new Error(message), { code: 'ContractCreationFailure' });
const reason = error => {
    const code = error?.error?.code ?? error?.code;
    return typeof code === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(code) ? ' (' + code + ')' : '';
};
const rejectedQuote = (error, quoteId) => ['PriceMoved', 'InvalidContractProposal'].includes(error?.error?.code) &&
    error?.msg_type === 'buy' && String(error?.echo_req?.buy ?? '') === String(quoteId);

const confirmedBuy = response => {
    if (response?.error) throw response;
    if (response?.buy?.contract_id == null || response?.buy?.transaction_id == null) {
        throw stopError('SignalSniper: purchase confirmation missing. Check account reports before restarting.');
    }
    return response;
};

export const submitSignalSniperPurchase = async ({
    initialRequest, send, refreshQuote, mayPurchase, onAttempt,
}) => {
    const dispatch = async request => {
        if (!mayPurchase()) throw stopError('SignalSniper: purchase cancelled because the run is no longer ready.');
        onAttempt();
        return confirmedBuy(await send(request));
    };
    if (!mayPurchase()) return null;
    try {
        return await dispatch(initialRequest);
    } catch (error) {
        // A quote ID is not an idempotency key. The direct-parameter buy path
        // cannot use this recovery; missing echo fields also fail closed.
        if (!refreshQuote || !rejectedQuote(error, initialRequest.buy)) {
            throw stopError('SignalSniper: purchase not confirmed' + reason(error) + '. Check account reports before restarting.');
        }
    }

    if (!mayPurchase()) throw stopError('SignalSniper: quote rejected; run paused or stopped before retry.');
    let quote;
    try {
        quote = await refreshQuote();
    } catch {
        throw stopError('SignalSniper: could not refresh rejected quote. Check account reports before restarting.');
    }

    if (!quote?.id || String(quote.id) === String(initialRequest.buy) || !Number.isFinite(Number(quote.ask_price)) ||
        Number(quote.ask_price) <= 0 || Number(quote.ask_price) !== Number(initialRequest.price)) {
        throw stopError('SignalSniper: replacement quote invalid or stake changed. No retry sent.');
    }
    try {
        return await dispatch({ buy: quote.id, price: Number(quote.ask_price) });
    } catch (error) {
        throw stopError('SignalSniper: replacement purchase not confirmed' + reason(error) + '. Check account reports before restarting.');
    }
};
