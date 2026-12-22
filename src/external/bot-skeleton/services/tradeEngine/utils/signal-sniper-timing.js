/**
 * Read-only, in-memory timing telemetry. Nothing here can place or sell a
 * contract, request a quote, or influence the before/after purchase logic.
 * Wall-clock labels are derived from a monotonic clock for correlation with
 * transaction exports; durations are measured on that same clock.
 */
const elapsed = (from, to) =>
    Number.isFinite(from) && Number.isFinite(to) && to >= from ? Math.round(to - from) : null;

const fields = [
    'run_id', 'trade_no', 'market', 'direction', 'status', 'buy_reference', 'contract_id',
    'quote_requested_utc', 'quote_ready_utc', 'purchase_dispatch_utc',
    'first_buy_attempt_utc', 'buy_sent_utc', 'buy_accepted_utc', 'settled_utc', 'stopped_utc',
    'buy_timing_source', 'buy_attempts',
    'quote_request_to_ready_ms', 'quote_ready_to_buy_ms', 'dispatch_to_buy_ms',
    'buy_to_accepted_ms', 'accepted_to_settled_ms', 'buy_to_settled_ms',
    'previous_settlement_to_buy_ms', 'previous_buy_to_buy_ms',
    'first_attempt_to_accepted_ms', 'elapsed_before_stop_ms',
    'quote_before_previous_settlement', 'changed_stake_quote_used',
    'first_contract_status_utc', 'first_expired_status_utc', 'sell_event_before_settlement_utc',
    'first_lookup_requested_utc', 'first_lookup_reply_utc', 'lookup_requests_before_settlement',
    'sold_status_received_utc', 'sold_status_source', 'contract_status_updates',
    'broker_entry_epoch_s', 'broker_exit_epoch_s', 'broker_expiry_epoch_s', 'broker_sell_transaction_epoch_s',
    'accepted_to_first_status_ms', 'accepted_to_sell_event_ms', 'accepted_to_first_lookup_ms',
    'sold_received_to_settled_ms', 'previous_settlement_to_quote_request_ms', 'advance_quote_miss',
    'accepted_to_second_lookup_ms', 'broker_entry_gap_s', 'stop_reason',
    'status_stream_requests', 'status_stream_ack_ms', 'status_request_count',
    'status_rate_limits', 'first_recovery_reason', 'status_max_defer_ms',
    'buy_to_sell_event_ms', 'sell_event_to_sold_ms',
    'next_quote_plan', 'advance_requests_for_next', 'live_quote_attempts', 'quote_budget_wait_ms', 'sniper_calls_60s_peak', 'expiry_to_sold_ms',
    'next_quote_source',
];

// Broker epochs are optional and generally second precision. Do not infer
// an expiry or compare them to the browser clock as exact network latency.
const brokerEpoch = value => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
};

const csvCell = value => {
    if (value == null) return '';
    const raw = String(value);
    const safe = typeof value === 'string' && /^[=+@-]/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replace(/"/g, '""') + '"';
};

export const timingRowsToCsv = rows =>
    [fields.join(','), ...rows.map(row => fields.map(field => csvCell(row[field])).join(','))].join('\r\n');

export const createSignalSniperTimingRecorder = ({
    now = () => performance.now(),
    timeOrigin,
    maxRows = 500,
} = {}) => {
    let active = null;
    let runSerial = 0;
    const rows = [];
    const listeners = new Set();
    // Publish only at run boundaries, not on every tick or completed trade.
    let snapshot = { recording: false, rows: 0 };
    const publish = () => {
        snapshot = { recording: Boolean(active), rows: rows.length };
        listeners.forEach(listener => {
            try { listener(); } catch { /* diagnostics must not affect the bot */ }
        });
    };
    // A phone can suspend the page between runs. Re-anchor wall labels on
    // Run, keeping all duration measurements on the monotonic clock.
    let origin;
    const iso = time => Number.isFinite(time) ? new Date(origin + time).toISOString() : null;

    const newTrade = () => ({
        number: ++active.sequence,
        quote: active.quote ? { ...active.quote } : null,
        dispatch: null, firstSent: null, sent: null, accepted: null, settled: null,
        attempts: 0, buyReference: null, contractId: null,
        firstStatus: null, firstExpired: null, sellEvent: null,
        firstLookup: null, secondLookup: null, firstLookupReply: null, lookupRequests: 0,
        soldReceived: null, soldSource: null, statusUpdates: 0,
        streamRequests: 0, streamRequest: null, streamAck: null, rateLimits: 0, recoveryReason: null, maxDefer: 0,
        nextQuotePlan: null, nextQuoteSource: null, nextQuoteRequests: 0, callsPeak: null,
        brokerEntry: null, brokerExit: null, brokerExpiry: null, brokerSell: null,
    });

    const append = (trade, status, stopped = null) => {
        const buyTime = trade.sent ?? trade.dispatch;
        const quote = trade.quote;
        const start = buyTime ?? quote?.requested;
        rows.push({
            run_id: active.id,
            trade_no: trade.number,
            market: active.market,
            direction: active.direction,
            status,
            buy_reference: trade.buyReference,
            contract_id: trade.contractId,
            quote_requested_utc: iso(quote?.requested),
            quote_ready_utc: iso(quote?.ready),
            purchase_dispatch_utc: iso(trade.dispatch),
            first_buy_attempt_utc: iso(trade.firstSent),
            buy_sent_utc: iso(trade.sent),
            buy_accepted_utc: iso(trade.accepted),
            settled_utc: iso(trade.settled),
            stopped_utc: iso(stopped),
            buy_timing_source: trade.sent != null ? 'send_marker' : trade.dispatch != null ? 'dispatch_event' : 'unavailable',
            buy_attempts: trade.attempts || null,
            quote_request_to_ready_ms: elapsed(quote?.requested, quote?.ready),
            quote_ready_to_buy_ms: elapsed(quote?.ready, buyTime),
            dispatch_to_buy_ms: elapsed(trade.dispatch, trade.sent),
            buy_to_accepted_ms: elapsed(buyTime, trade.accepted),
            accepted_to_settled_ms: elapsed(trade.accepted, trade.settled),
            buy_to_settled_ms: elapsed(buyTime, trade.settled),
            previous_settlement_to_buy_ms: elapsed(active.previousSettled, buyTime),
            previous_buy_to_buy_ms: elapsed(active.previousBuy, buyTime),
            first_attempt_to_accepted_ms: elapsed(trade.firstSent ?? trade.dispatch, trade.accepted),
            elapsed_before_stop_ms: elapsed(start, stopped),
            changed_stake_quote_used: Boolean(quote?.changedStake),
            advance_quote_miss: quote?.miss ?? '',
            quote_before_previous_settlement: Number.isFinite(quote?.ready) && Number.isFinite(active.previousSettled)
                ? quote.ready < active.previousSettled : null,
            first_contract_status_utc: iso(trade.firstStatus),
            first_expired_status_utc: iso(trade.firstExpired),
            sell_event_before_settlement_utc: iso(trade.sellEvent),
            first_lookup_requested_utc: iso(trade.firstLookup),
            first_lookup_reply_utc: iso(trade.firstLookupReply),
            lookup_requests_before_settlement: trade.lookupRequests,
            next_quote_plan: trade.nextQuotePlan,
            next_quote_source: trade.nextQuoteSource,
            advance_requests_for_next: trade.nextQuoteRequests,
            live_quote_attempts: quote?.attempts ?? 0,
            quote_budget_wait_ms: quote?.wait ?? 0,
            sniper_calls_60s_peak: trade.callsPeak,
            expiry_to_sold_ms: elapsed(trade.firstExpired, trade.soldReceived),
            status_stream_requests: trade.streamRequests,
            status_stream_ack_ms: elapsed(trade.streamRequest, trade.streamAck),
            status_request_count: trade.streamRequests + trade.lookupRequests,
            status_rate_limits: trade.rateLimits,
            first_recovery_reason: trade.recoveryReason,
            status_max_defer_ms: trade.maxDefer,
            buy_to_sell_event_ms: elapsed(buyTime, trade.sellEvent),
            sell_event_to_sold_ms: elapsed(trade.sellEvent, trade.soldReceived),
            sold_status_received_utc: iso(trade.soldReceived),
            sold_status_source: trade.soldSource,
            contract_status_updates: trade.statusUpdates,
            broker_entry_epoch_s: trade.brokerEntry,
            broker_exit_epoch_s: trade.brokerExit,
            broker_expiry_epoch_s: trade.brokerExpiry,
            broker_sell_transaction_epoch_s: trade.brokerSell,
            accepted_to_first_status_ms: elapsed(trade.accepted, trade.firstStatus),
            accepted_to_sell_event_ms: elapsed(trade.accepted, trade.sellEvent),
            accepted_to_first_lookup_ms: elapsed(trade.accepted, trade.firstLookup),
            accepted_to_second_lookup_ms: elapsed(trade.accepted, trade.secondLookup),
            broker_entry_gap_s: elapsed(active.previousEntry, trade.brokerEntry),
            sold_received_to_settled_ms: elapsed(trade.soldReceived, trade.settled),
            previous_settlement_to_quote_request_ms: elapsed(active.previousSettled, quote?.requested),
        });
        if (rows.length > maxRows) rows.splice(0, rows.length - maxRows);
        if (status === 'settled') {
            active.previousSettled = trade.settled;
            active.previousBuy = buyTime;
            active.previousEntry = trade.brokerEntry;
        }
    };

    const stop = id => {
        if (!active || active.id !== id) return;
        if (active.trade) {
            append(active.trade, active.trade.accepted == null ? 'stopped_before_acceptance' : 'stopped_before_settlement', now());
        } else if (!active.sequence && (active.quote || active.stopReason)) {
            // A first stake can be blocked even on the direct path without a quote.
            append(newTrade(), 'stopped_before_purchase', now());
        }
        // Attach the stop to this run's last real row. Never invent an
        // extra trade when a limit prevented a purchase between contracts.
        const last = rows[rows.length - 1];
        if (last?.run_id === id && active.stopReason) last.stop_reason = active.stopReason;
        active = null;
        publish();
    };

    const start = ({ market, direction }) => {
        if (active) stop(active.id);
        const started = now();
        origin = timeOrigin ?? Date.now() - started;
        active = {
            id: iso(started) + '-' + ++runSerial,
            market, direction, sequence: 0, quote: null, trade: null,
            previousBuy: null, previousSettled: null, previousEntry: null,
        };
        publish();
        return active.id;
    };

    const mark = (stage, timing) => {
        if (!active) return;
        const time = now();
        switch (stage) {
            case 'run_stop':
                active.stopReason = timing.reason;
                break;
            case 'advance_quote':
                active.quote = { requested: timing.requested, ready: timing.ready, changedStake: timing.changedStake };
                break;
            case 'advance_miss':
                active.advanceMiss = timing.reason;
                break;
            case 'proposals_requested':
                // This may be preparing the next quote during the current
                // contract. Do not overwrite the active trade's frozen quote.
                active.quote = { requested: time, ready: null, miss: active.advanceMiss };
                active.advanceMiss = null;
                break;
            case 'price_wait':
                if (active.quote) active.quote.wait = (active.quote.wait ?? 0) + timing.wait;
                break;
            case 'price_attempt':
                if (active.quote) active.quote.attempts = (active.quote.attempts ?? 0) + 1;
                break;
            case 'proposals_ready':
                // checkProposalReady may repeat on subsequent ticks. Record
                // the FIRST observed readiness for this request.
                if (active.quote && active.quote.ready == null) active.quote.ready = time;
                break;
            case 'buy_sent': {
                const trade = active.trade ?? (active.trade = newTrade());
                if (trade.accepted != null) break;
                trade.quote = active.quote ? { ...active.quote } : null;
                trade.firstSent ??= time;
                trade.sent = time;
                trade.attempts += 1;
                if (Number.isFinite(timing?.requests)) trade.callsPeak = Math.max(trade.callsPeak ?? 0, timing.requests);
                break;
            }
            case 'buy_accepted': {
                const trade = active.trade ?? (active.trade = newTrade());
                if (trade.accepted == null) trade.accepted = time;
                break;
            }
            case 'settled':
                if (active.trade && active.trade.accepted != null && active.trade.settled == null) active.trade.settled = time;
                break;
            default:
                break;
        }
    };

    const purchaseStatus = status => {
        if (!active) return;
        if (status?.id === 'contract.purchase_sent') {
            const trade = active.trade ?? (active.trade = newTrade());
            if (trade.accepted == null && trade.dispatch == null) trade.dispatch = now();
        } else if (status?.id === 'contract.purchase_received' && active.trade?.accepted != null) {
            // Only identifiers used to match the separate transaction CSV.
            // No account IDs, tokens, balances, or credentials are collected.
            active.trade.buyReference = status.buy?.transaction_id ?? status.data ?? null;
            active.trade.contractId = status.buy?.contract_id ?? null;
        }
    };

    // Observe only the accepted contract ID. Old socket replies, late sell
    // notifications and unrelated account trades never bleed into the next row.
    // Capture before reporting settlement; a blank sell event means it was not
    // observed before the final row, not that the broker never sent one.
    const observeSettlement = (stage, contractId, details = {}, source = null) => {
        const trade = active?.trade;
        if (!trade || trade.accepted == null || trade.contractId == null ||
            contractId == null || String(trade.contractId) !== String(contractId) || trade.settled != null) return;
        const time = now();
        if (['next_price', 'stream_requested', 'lookup_requested'].includes(stage) && Number.isFinite(details.requests)) {
            trade.callsPeak = Math.max(trade.callsPeak ?? 0, details.requests);
        }
        if (stage === 'quote_hint') {
            trade.nextQuoteSource = details.source;
        } else if (stage === 'next_price') {
            trade.nextQuotePlan = details.plan;
            trade.nextQuoteRequests++;
        } else if (stage === 'quote_skipped') {
            trade.nextQuotePlan = details.reason;
        } else if (stage === 'stream_requested') {
            trade.streamRequest ??= time;
            trade.streamRequests++;
        } else if (stage === 'stream_acknowledged') {
            trade.streamAck ??= time;
        } else if (stage === 'status_rate_limit') {
            trade.rateLimits++;
            trade.maxDefer = Math.max(trade.maxDefer, details.wait ?? 0);
        } else if (stage === 'status_deferred') {
            trade.maxDefer = Math.max(trade.maxDefer, details.wait);
        } else if (stage === 'lookup_requested') {
            trade.recoveryReason ??= details.reason;
            trade.firstLookup ??= time;
            if (trade.lookupRequests === 1) trade.secondLookup = time;
            trade.lookupRequests += 1;
        } else if (stage === 'sell_event') {
            trade.sellEvent ??= time;
            trade.brokerSell ??= brokerEpoch(details.transaction_time);
        } else if (stage === 'contract_status') {
            trade.firstStatus ??= time;
            trade.statusUpdates += 1;
            if (source === 'socket_lookup_reply' || source === 'lookup_promise') trade.firstLookupReply ??= time;
            if (details.is_expired) trade.firstExpired ??= time;
            trade.brokerEntry ??= brokerEpoch(details.entry_spot_time ?? details.entry_tick_time);
            // An interim message may contain a provisional spot. Only a
            // broker-expired or sold status can provide the final exit time.
            if (details.is_expired || details.is_sold) {
                const exit = brokerEpoch(details.exit_spot_time ?? details.exit_tick_time);
                if (exit != null) trade.brokerExit = exit;
            }
            const expiry = brokerEpoch(details.date_expiry);
            if (expiry != null) trade.brokerExpiry = expiry;
            if (details.is_sold && trade.soldReceived == null) {
                trade.soldReceived = time;
                trade.soldSource = source;
            }
        }
    };

    const report = () => {
        if (!active?.trade || active.trade.settled == null) return;
        append(active.trade, 'settled');
        active.trade = null;
    };

    return {
        start, stop, mark, purchaseStatus, observeSettlement, report,
        getRunId: () => active?.id ?? null,
        getRows: () => rows.slice(),
        getSnapshot: () => snapshot,
        subscribe: listener => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};
