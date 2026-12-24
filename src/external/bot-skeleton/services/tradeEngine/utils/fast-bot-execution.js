/**
 * Execution-only optimisation for the catalogue strategies whose
 * purchase stack is exactly one unconditional supported purchase block. The XML and
 * contract parameters are deliberately untouched. A different bot, or one
 * edited to use tick analysis, a price condition or another entry stack,
 * keeps the original tick-driven path.
 */
const catalogue_entries = new Map([
    ['dp_root', ['dp_before', 'dp_buy']],
    ['dpai26_root', ['dpai26_before', 'dpai26_buy']],
    ['1#[S[W}OC|2oF#?r]!Q:', ['%qFO+D9Q]cuaBo{alwAM', 'ntmp=s5BHO$*yKqzk8y`']],
    ['/x_@CLlCS^G^#AyDs=HT', ['WKBhcIx=}gmy*a5P*vga', ',{0hGLktcVm;D_NDd`$U']],
    ['da_trade_root', ['da_before', 'da_purchase']],
    ['ss_trade_root', ['ss_before', 'ss_purchase']],
]);

const enabled = block => block && block.disabled !== true && block.isEnabled?.() !== false;

// These are fallback read delays, not durations or minimum purchase intervals.
// Use the same set of markets for the ready quote and settlement paths.
const SIGNAL_SNIPER_SETTLEMENT_1S_MS = 1100;
const SIGNAL_SNIPER_SETTLEMENT_2S_MS = 2100;
const sniperMarketDelay = symbol => {
    if (/^1HZ\d+V$/.test(symbol)) return SIGNAL_SNIPER_SETTLEMENT_1S_MS;
    if (/^(?:R_\d+|JD(?:10|25|50|75|100))$/.test(symbol)) return SIGNAL_SNIPER_SETTLEMENT_2S_MS;
    return null;
};

/**
 * The catalogue SignalSniper has one unconditional purchase. Its Even/Odd
 * contract selector is the source of truth, including after market option
 * refreshes. Legacy workspaces saved as Both retain the actual buy direction.
 * Customised/multi-entry strategies and other trade types are left alone.
 */
export const getSignalSniperDirection = workspace => {
    const blocks = workspace?.getAllBlocks?.() ?? [];
    const one = (type, id) => {
        const matches = blocks.filter(block => block.type === type && enabled(block));
        return matches.length === 1 && matches[0].id === id ? matches[0] : null;
    };
    const root = one('trade_definition', 'ss_trade_root');
    const type = one('trade_definition_tradetype', 'ss_tradetype');
    const contract = one('trade_definition_contracttype', 'ss_contracttype');
    const before = one('before_purchase', 'ss_before');
    const buy = one('purchase', 'ss_purchase');
    if (!root || !type || !contract || !before || !buy ||
        type.getFieldValue?.('TRADETYPE_LIST') !== 'evenodd' ||
        before.getInputTargetBlock?.('BEFOREPURCHASE_STACK') !== buy || buy.getNextBlock?.()) return null;

    const selected = contract.getFieldValue?.('TYPE_LIST');
    const legacy = buy.getFieldValue?.('PURCHASE_LIST');
    const directions = ['DIGITEVEN', 'DIGITODD'];
    if (directions.includes(selected)) return selected;
    return directions.includes(legacy) ? legacy : 'DIGITEVEN';
};

export const getFastBotPurchaseType = (workspace, options, trade_options) => {
    const blocks = workspace?.getAllBlocks?.() ?? [];
    const roots = blocks.filter(block => block.type === 'trade_definition' && enabled(block));
    const entries = blocks.filter(block => block.type === 'before_purchase' && enabled(block));
    if (roots.length !== 1 || entries.length !== 1) return null;
    const identity = catalogue_entries.get(roots[0].id);
    if (!identity || entries[0].id !== identity[0]) return null;
    const is_dollar_printer = roots[0].id === 'dp_root';
    const is_expert_speed = roots[0].id === '/x_@CLlCS^G^#AyDs=HT';
    const is_maziwa_printer = roots[0].id === 'dpai26_root';
    const uses_selected_contract = is_dollar_printer || is_expert_speed || is_maziwa_printer;
    if (!uses_selected_contract && (trade_options?.duration_unit !== 't' || Number(trade_options.duration) !== 1 ||
        trade_options.basis !== 'stake')) return null;
    const is_dalembert = roots[0].id === 'da_trade_root';
    const symbol = options?.symbol ?? '';
    const buy = entries[0].getInputTargetBlock?.('BEFOREPURCHASE_STACK');
    if (!enabled(buy) || buy.id !== identity[1] || buy.type !== 'purchase' || buy.getNextBlock?.()) return null;
    const purchase_type = roots[0].id === 'ss_trade_root'
        ? (getSignalSniperDirection(workspace) ?? buy.getFieldValue?.('PURCHASE_LIST'))
        : buy.getFieldValue?.('PURCHASE_LIST');
    if (!options?.contractTypes?.includes(purchase_type)) return null;

    if (uses_selected_contract) {
        // These three catalogue bots each have exactly one unconditional buy. Use the market and
        // contract selected by the existing builder (including longer or
        // untimed contracts), not a hard-coded symbol, direction or duration.
        // Leave all trade parameters, market availability, validation and
        // settlement to the existing engine.
        if (typeof symbol !== 'string' || !symbol.trim() ||
            typeof purchase_type !== 'string' || !purchase_type.trim() ||
            !Array.isArray(options.contractTypes) ||
            !['stake', 'payout'].includes(trade_options?.basis)) return null;
    } else if (is_dalembert) {
        // CALL and PUT also represent Higher/Lower. Only the original
        // unconditional Rise/Fall form, on ordinary or 1s Volatility indices,
        // qualifies. Keep barrier-based and edited strategies on the normal path.
        const trade_types = blocks.filter(block => block.type === 'trade_definition_tradetype' && enabled(block));
        if (trade_types.length !== 1 || trade_types[0].id !== 'da_tradetype' ||
            trade_types[0].getFieldValue?.('TRADETYPE_LIST') !== 'callput' ||
            !/^(?:1HZ\d+V|R_\d+)$/.test(symbol) || !['CALL', 'PUT'].includes(purchase_type) ||
            trade_options.barrierOffset != null || trade_options.secondBarrierOffset != null ||
            trade_options.prediction != null) return null;
    } else if (roots[0].id === 'ss_trade_root') {
        // SignalSniper's original unconditional Even/Odd purchase only.
        // The XML, selected direction, staking and limits are untouched.
        const trade_types = blocks.filter(block => block.type === 'trade_definition_tradetype' && enabled(block));
        if (trade_types.length !== 1 || trade_types[0].id !== 'ss_tradetype' ||
            trade_types[0].getFieldValue?.('TRADETYPE_LIST') !== 'evenodd' ||
            !sniperMarketDelay(symbol) || !['DIGITEVEN', 'DIGITODD'].includes(purchase_type) ||
            trade_options.barrierOffset != null || trade_options.secondBarrierOffset != null ||
            trade_options.prediction != null) return null;
    } else if (!/^1HZ\d+V$/.test(symbol) || purchase_type !== 'DIGITOVER') {
        return null;
    }
    // Keep all price-dependent and tick-analysis strategies on the original path.
    if (blocks.some(block => enabled(block) && ['tick_analysis', 'ask_price', 'payout'].includes(block.type))) return null;
    const purchases = blocks.filter(block => block.type === 'purchase' && enabled(block));
    return purchases.length === 1 && purchases[0] === buy ? purchase_type : null;
};


/**
 * SignalSniper uses a one-tick, unconditional digit contract. A delayed
 * all-contracts stream or sell transaction must not hold it for the full
 * six-second generic watchdog. Allow a bounded direct read near the expected
 * settlement, then let the existing stream and watchdog handle everything.
 * The read cannot buy, sell, or assume an outcome.
 */
const SIGNAL_SNIPER_EXPIRY_CHECK_MS = 950;
const SETTLEMENT_RECHECK_MS = 650;

export const getSignalSniperSettlementDelay = (workspace, options, fast_purchase_type) => {
    if (!['DIGITEVEN', 'DIGITODD'].includes(fast_purchase_type)) return null;
    const roots = (workspace?.getAllBlocks?.() ?? []).filter(block => block.type === 'trade_definition' && enabled(block));
    if (roots.length !== 1 || roots[0].id !== 'ss_trade_root') return null;
    return sniperMarketDelay(options?.symbol);
};

/**
 * Alpha's original single unconditional purchase may be configured for other
 * digit directions or plain Volatility. Accelerate only the broker-confirmed
 * settlement read, independently of the narrower ready-quote purchase path.
 */
export const getAlphaSettlementDelay = (workspace, options, trade_options) => {
    if (trade_options?.duration_unit !== 't' || Number(trade_options.duration) !== 1 ||
        trade_options.basis !== 'stake') return null;
    const symbol = options?.symbol ?? '';
    if (!/^(?:1HZ\d+V|R_\d+)$/.test(symbol)) return null;

    const blocks = workspace?.getAllBlocks?.() ?? [];
    const roots = blocks.filter(block => block.type === 'trade_definition' && enabled(block));
    const entries = blocks.filter(block => block.type === 'before_purchase' && enabled(block));
    if (roots.length !== 1 || roots[0].id !== '1#[S[W}OC|2oF#?r]!Q:' || entries.length !== 1) return null;
    const identity = catalogue_entries.get(roots[0].id);
    if (entries[0].id !== identity[0]) return null;
    const buy = entries[0].getInputTargetBlock?.('BEFOREPURCHASE_STACK');
    if (!enabled(buy) || buy.id !== identity[1] || buy.type !== 'purchase' || buy.getNextBlock?.()) return null;
    const purchase_type = buy.getFieldValue?.('PURCHASE_LIST');
    if (!['DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD', 'DIGITMATCH', 'DIGITDIFF'].includes(purchase_type) ||
        !options?.contractTypes?.includes(purchase_type)) return null;
    if (blocks.some(block => enabled(block) && ['tick_analysis', 'ask_price', 'payout'].includes(block.type))) return null;
    const purchases = blocks.filter(block => block.type === 'purchase' && enabled(block));
    if (purchases.length !== 1 || purchases[0] !== buy) return null;

    return /^1HZ\d+V$/.test(symbol) ? 1350 : 2350;
};

/** The delay is assigned only by the catalogue identity/strategy check above.
 * Alpha's delay remains 1350/2350 and is never eligible for this path. */
export const isSignalSniperFastExecution = engine =>
    [SIGNAL_SNIPER_SETTLEMENT_1S_MS, SIGNAL_SNIPER_SETTLEMENT_2S_MS].includes(engine.early_settlement_delay) &&
    ['DIGITEVEN', 'DIGITODD'].includes(engine.fast_bot_purchase_type) &&
    !engine.virtual_hook?.is_enabled;

export const cancelEarlySettlementCheck = engine => {
    // Invalidate a read already in flight too; an old completion must not
    // schedule another timer after a sell notification, stop or new contract.
    engine.early_settlement_generation = (engine.early_settlement_generation ?? 0) + 1;
    engine.early_settlement_on_expiry = null;
    if (engine.early_settlement_timer != null) {
        clearTimeout(engine.early_settlement_timer);
        engine.early_settlement_timer = null;
    }
};

export const scheduleEarlySettlementCheck = (engine, api) => {
    cancelEarlySettlementCheck(engine);
    const contract_id = engine.contractId;
    if (!engine.early_settlement_delay || !contract_id) return;
    const generation = engine.early_settlement_generation;
    const can_read = () => engine.early_settlement_generation === generation &&
        engine.expectedContractId(contract_id) &&
        !engine.$scope?.stopped && !engine.is_contract_watchdog_cancelled &&
        !api.is_stopping && api.is_authorized;
    if (!can_read()) return;
    const sniper = isSignalSniperFastExecution(engine);
    const delay = engine.early_settlement_delay;
    let recheckAt = null;

    const firstCheck = () => {
        engine.early_settlement_timer = null;
        engine.early_settlement_on_expiry = null;
        if (!can_read()) return;
        if (!sniper) {
            engine.queryOpenContract(contract_id);
            return;
        }
        // At most two serial, read-only lookups; the stream, existing sell
        // recovery and watchdog remain authoritative. Never infer settlement.
        let read;
        try { read = engine.queryOpenContract(contract_id); }
        catch { return; }
        Promise.resolve(read).then(contract => {
            if (!can_read()) return;
            // Only accelerate the existing follow-up for an explicit, matching
            // open reply. Keep the ordinary delay for errors and missing replies.
            const confirmedOpen = (contract?.is_sold === 0 || contract?.is_sold === false) &&
                engine.expectedContractId(contract.contract_id);
            const wait = confirmedOpen && recheckAt !== null
                ? Math.min(SETTLEMENT_RECHECK_MS, Math.max(0, recheckAt - performance.now()))
                : SETTLEMENT_RECHECK_MS;
            engine.early_settlement_timer = setTimeout(() => {
                engine.early_settlement_timer = null;
                if (can_read()) {
                    try { Promise.resolve(engine.queryOpenContract(contract_id)).catch(() => {}); }
                    catch { /* existing watchdog still monitors this contract */ }
                }
            }, wait);
        }).catch(() => { /* existing watchdog still monitors this contract */ });
    };

    if (sniper && delay === SIGNAL_SNIPER_SETTLEMENT_1S_MS) {
        // Keep whichever first deadline is earlier. A later expiry-based
        // deadline can bring forward the second read, never postpone the first.
        const firstDue = performance.now() + delay;
        engine.early_settlement_on_expiry = () => {
            engine.early_settlement_on_expiry = null;
            const expiryDue = performance.now() + SIGNAL_SNIPER_EXPIRY_CHECK_MS;
            if (expiryDue < firstDue) {
                clearTimeout(engine.early_settlement_timer);
                engine.early_settlement_timer = setTimeout(firstCheck, SIGNAL_SNIPER_EXPIRY_CHECK_MS);
            } else {
                recheckAt = expiryDue;
            }
        };
    }
    engine.early_settlement_timer = setTimeout(firstCheck, delay);
};

/** First watch after a new trade cycle only; never spin on an already-ready state. */
export const takeFastReadyWatch = (engine, before_scope, may_purchase) => {
    if (!engine.fast_first_before_watch) return false;
    engine.fast_first_before_watch = false;
    const state = engine.store.getState();
    return Boolean(engine.fast_bot_purchase_type && !engine.$scope?.stopped &&
        !engine.contractId && may_purchase && state.scope === before_scope && state.proposalsReady);
};
