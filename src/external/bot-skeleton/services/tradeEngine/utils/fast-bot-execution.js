/**
 * Execution-only optimisation for the catalogue strategies whose
 * purchase stack is exactly one unconditional, verified purchase block. The XML and
 * contract parameters are deliberately untouched. A different bot, or one
 * edited to use tick analysis, a price condition or another entry stack,
 * keeps the original tick-driven path.
 */
const catalogue_entries = new Map([
    ['dp_root', ['dp_before', 'dp_buy']],
    ['dpai26_root', ['dpai26_before', 'dpai26_buy']],
    ['ss_trade_root', ['ss_before', 'ss_purchase', 'DIGITEVEN']],
    ['da_trade_root', ['da_before', 'da_purchase', 'CALL']],
    ['1#[S[W}OC|2oF#?r]!Q:', ['%qFO+D9Q]cuaBo{alwAM', 'ntmp=s5BHO$*yKqzk8y`']],
    ['/x_@CLlCS^G^#AyDs=HT', ['WKBhcIx=}gmy*a5P*vga', ',{0hGLktcVm;D_NDd`$U']],
]);

const enabled = block => block && block.disabled !== true && block.isEnabled?.() !== false;

export const getFastBotPurchaseType = (workspace, options, trade_options) => {
    if (trade_options?.duration_unit !== 't' || Number(trade_options.duration) !== 1 ||
        trade_options.basis !== 'stake' || !/^1HZ\d+V$/.test(options?.symbol ?? '')) return null;
    const blocks = workspace?.getAllBlocks?.() ?? [];
    const roots = blocks.filter(block => block.type === 'trade_definition' && enabled(block));
    const entries = blocks.filter(block => block.type === 'before_purchase' && enabled(block));
    if (roots.length !== 1 || entries.length !== 1) return null;
    const identity = catalogue_entries.get(roots[0].id);
    if (!identity || entries[0].id !== identity[0]) return null;
    const purchase_type = identity[2] ?? 'DIGITOVER';
    if (!options?.contractTypes?.includes(purchase_type)) return null;
    const buy = entries[0].getInputTargetBlock?.('BEFOREPURCHASE_STACK');
    if (!enabled(buy) || buy.id !== identity[1] || buy.type !== 'purchase' ||
        buy.getFieldValue?.('PURCHASE_LIST') !== purchase_type || buy.getNextBlock?.()) return null;
    // Keep all price-dependent and tick-analysis strategies on the original path.
    if (blocks.some(block => enabled(block) && ['tick_analysis', 'ask_price', 'payout', 'last_digit', 'lastDigitList', 'apollo_purchase'].includes(block.type))) return null;
    const purchases = blocks.filter(block => block.type === 'purchase' && enabled(block));
    return purchases.length === 1 && purchases[0] === buy ? purchase_type : null;
};

/** First watch after a new trade cycle only; never spin on an already-ready state. */
export const takeFastReadyWatch = (engine, before_scope, may_purchase) => {
    if (!engine.fast_first_before_watch) return false;
    engine.fast_first_before_watch = false;
    const state = engine.store.getState();
    return Boolean(engine.fast_bot_purchase_type && !engine.$scope?.stopped &&
        !engine.contractId && may_purchase && state.scope === before_scope && state.proposalsReady);
};
