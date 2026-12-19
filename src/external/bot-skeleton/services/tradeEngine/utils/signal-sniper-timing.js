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
    'quote_before_previous_settlement',
];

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
    timeOrigin = performance.timeOrigin ?? Date.now() - performance.now(),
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
    const iso = time => Number.isFinite(time) ? new Date(timeOrigin + time).toISOString() : null;

    const newTrade = () => ({
        number: ++active.sequence,
        quote: active.quote ? { ...active.quote } : null,
        dispatch: null, firstSent: null, sent: null, accepted: null, settled: null,
        attempts: 0, buyReference: null, contractId: null,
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
            quote_before_previous_settlement: Number.isFinite(quote?.ready) && Number.isFinite(active.previousSettled)
                ? quote.ready < active.previousSettled : null,
        });
        if (rows.length > maxRows) rows.splice(0, rows.length - maxRows);
        if (status === 'settled') {
            active.previousSettled = trade.settled;
            active.previousBuy = buyTime;
        }
    };

    const stop = id => {
        if (!active || active.id !== id) return;
        if (active.trade) {
            append(active.trade, active.trade.accepted == null ? 'stopped_before_acceptance' : 'stopped_before_settlement', now());
        } else if (!active.sequence && active.quote) {
            // A run with no purchase at all is useful for diagnosing a quote stall.
            append(newTrade(), 'stopped_before_purchase', now());
        }
        active = null;
        publish();
    };

    const start = ({ market, direction }) => {
        if (active) stop(active.id);
        active = {
            id: iso(now()) + '-' + ++runSerial,
            market, direction, sequence: 0, quote: null, trade: null,
            previousBuy: null, previousSettled: null,
        };
        publish();
        return active.id;
    };

    const mark = stage => {
        if (!active) return;
        const time = now();
        switch (stage) {
            case 'proposals_requested':
                // This may be preparing the next quote during the current
                // contract. Do not overwrite the active trade's frozen quote.
                active.quote = { requested: time, ready: null };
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

    const report = () => {
        if (!active?.trade || active.trade.settled == null) return;
        append(active.trade, 'settled');
        active.trade = null;
    };

    return {
        start, stop, mark, purchaseStatus, report,
        getRunId: () => active?.id ?? null,
        getRows: () => rows.slice(),
        getSnapshot: () => snapshot,
        subscribe: listener => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};
