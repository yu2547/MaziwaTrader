import { coolSniperRequests, noteSniperCall, sniperCheckDelay, sniperReadWait } from './signal-sniper-traffic';

// Keep a second, smaller ceiling for missing-result recovery itself. Quotes,
// buys and status reads also share the trading request budget.
const connections = new WeakMap();
const WINDOW_MS = 60000;
const MAX_STATUS_REQUESTS = 28;
const STREAM_GRACE_MS = 180;
const TIMED_SALE_GRACE_MS = 80;
const MAX_POST_EXPIRY_SILENCE_MS = 2500;
const READ_TIMEOUT_MS = 4500;
const MIN_FIRST_REPLY_MS = 1000;
const MAX_LEAD_MS = 200;
const EARLY_MISS_COOLDOWN_MS = 30000;
const EARLY_CHECK = 'expiry_confirmation';

const connectionState = api => {
    if (!connections.has(api)) {
        connections.set(api, {
            times: [], backoffUntil: 0, streamMissed: false, timing: null, earlyBlockedUntil: 0, retryBlockedUntil: 0,
        });
    }
    return connections.get(api);
};

const waitForSlot = state => {
    const now = performance.now();
    while (state.times.length && state.times[0] <= now - WINDOW_MS) state.times.shift();
    const available = state.times.length >= MAX_STATUS_REQUESTS ? state.times[0] + WINDOW_MS : 0;
    return Math.ceil(Math.max(0, available - now, state.backoffUntil - now));
};

// Never forget the shared account stream. Only use the id from the response
// to our own subscribe request, on the socket that issued it.
const release = (api, id) => {
    if (!id) return;
    try { Promise.resolve(api.send({ forget: id })).catch(() => {}); }
    catch { /* the old socket may already be closed */ }
};

/**
 * A sell transaction wakes recovery but never supplies an outcome. A matching
 * sold proposal_open_contract still passes through the engine's normal ledger,
 * strategy and risk checks. One timer owns all fallback and retry paths.
 */
export const createSignalSniperSettlementWatch = (engine, session, observe, warn) => {
    const contractId = engine.contractId;
    const symbol = engine.options?.symbol;
    const oneSecond = /^1HZ\d+V$/.test(symbol);
    const timeout = oneSecond ? 2800 : 4800;
    let socket = session.api;
    let subscriptionId;
    let subscribed = false;
    let stopped = false;
    let sawSell = false;
    let reading = false;
    let timer;
    let generation = 0;
    let failures = 0;
    let warned = false;
    let deadline;
    let expiry;
    let expiredAt;
    let saleInterval;
    let saleDelay;
    let sentAt;
    const active = () => !stopped && !engine.is_contract_watchdog_cancelled && !engine.$scope?.stopped &&
        !session.is_stopping && engine.expectedContractId(contractId);
    const record = (stage, details) => observe(stage, contractId, details);
    const schedule = (delay, reason) => {
        clearTimeout(timer);
        timer = setTimeout(() => check(reason), delay);
    };
    const resumeWatchdog = () => schedule(Math.max(0, deadline - performance.now()), 'no_result');

    // Learn only from this market on this socket. Compare broker seconds
    // with broker seconds, measuring round trips on the monotonic clock.
    // The estimate can move a status read, never a purchase or a result.
    const onStatus = (contract, source) => {
        // The caller already restricts the watch to the original SignalSniper
        // purchase. Plain Volatility and Jump also have one-tick expiries.
        if (!symbol || engine.tradeOptions?.duration_unit !== 't' || Number(engine.tradeOptions.duration) !== 1 ||
            !active() || socket !== session.api || !socket ||
            !engine.expectedContractId(contract.contract_id)) return;
        const market = contract.underlying_symbol ?? contract.underlying;
        if (market && market !== symbol) return;
        const state = connectionState(socket);
        const now = performance.now();
        if (contract.is_sold) {
            // After a retry a late reply may belong to the first read.
            // It can settle the trade, but cannot give us a reliable duration.
            if (!expiry || !reading || generation !== 1 ||
                !['socket_lookup_reply', 'lookup_promise'].includes(source)) return;
            const elapsed = now - sentAt;
            if (saleInterval && elapsed > 0 && elapsed < MIN_FIRST_REPLY_MS) {
                // A slow reply includes queueing. Using it alone can move the
                // next read before settlement and disable early checks for 30 s.
                // Keep only confirmed round trips in the existing request window.
                const recent = state.timing?.symbol === symbol && state.timing.interval === saleInterval
                    ? state.timing.samples.filter(sample => now - sample.at < WINDOW_MS)
                    : [];
                recent.push({ at: now, elapsed, saleDelay });
                state.timing = { symbol, interval: saleInterval, samples: recent };
            }
            return;
        }
        if (expiry || reading || sawSell || ![1, true, '1'].includes(contract.is_expired)) return;
        const entry = Number(contract.entry_spot_time ?? contract.entry_tick_time);
        const exit = Number(contract.exit_spot_time ?? contract.exit_tick_time);
        const epoch = Number(contract.date_expiry ?? exit);
        if (!Number.isSafeInteger(epoch) || epoch <= 0 ||
            (entry > 0 && entry !== epoch) || (exit > 0 && exit !== epoch)) return;
        expiry = epoch;
        expiredAt = now;
        // The longer silence allowance includes waiting for a slower market
        // tick. Once Deriv reports expiry, that part of the wait is over.
        if (now + MAX_POST_EXPIRY_SILENCE_MS < deadline) {
            deadline = now + MAX_POST_EXPIRY_SILENCE_MS;
            resumeWatchdog();
        }
        // Leave functioning streams alone. On a silent stream, shift the
        // usual sell lookup forward by at most one estimated network leg.
        const timing = state.timing;
        if (subscribed || !state.streamMissed || timing?.symbol !== symbol ||
            now < state.earlyBlockedUntil || failures) return;
        const samples = timing.samples.filter(sample => now - sample.at < WINDOW_MS);
        if (!samples.length) return;
        const fastest = Math.min(...samples.map(sample => sample.elapsed));
        // When sell notifications regularly lag their broker epoch, reduce
        // the lead. A premature open reply would cost a second request.
        const lead = Math.min(MAX_LEAD_MS, Math.floor(fastest / 2));
        const recentDelay = Math.min(...samples.slice(-3).map(sample => sample.saleDelay));
        const delay = timing.interval - Math.max(0, lead - recentDelay);
        if (now + delay < deadline) schedule(delay, EARLY_CHECK);
    };

    const failed = (error, state, stale = false) => {
        const cause = error?.error ?? error;
        const limited = cause?.code === 'RateLimit' || /rate.limit/i.test(cause?.message ?? '');
        if (limited) {
            const delay = Math.min(15000, 2500 * 2 ** Math.min(failures, 3));
            const hint = Number(cause?.details?.retry_after ?? cause?.retry_after);
            const wait = Number.isFinite(hint) && hint > 0 ? Math.max(delay, hint * 1000) : delay;
            coolSniperRequests(socket, wait);
            state.backoffUntil = Math.max(state.backoffUntil, performance.now() + wait);
            record('status_rate_limit', { wait: Math.ceil(wait) });
        }
        // A late refusal can still change the socket's request budget.
        // It cannot replace the newer lookup's timer or update its result.
        if (stale) return;
        if (!warned) {
            warned = true;
            warn(contractId, limited);
        }
        failures++;
    };

    const accept = (reply, source) => {
        const contract = reply?.proposal_open_contract;
        // onMessage normally delivered this already. Only recover a missed
        // final response here, never broadcast an interim status twice.
        if ([true, 1, '1'].includes(contract?.is_sold) && engine.expectedContractId(contract.contract_id)) {
            engine.onOpenContract(contract, source);
        }
    };

    async function check(reason) {
        if (!active()) return;
        if (!session.api || !session.is_authorized) {
            if (reason === EARLY_CHECK) {
                resumeWatchdog();
                return;
            }
            schedule(1000, reason);
            return;
        }
        // Recover even if a socket replacement missed onReconnected.
        if (socket !== session.api) {
            detach();
            socket = session.api;
            subscribed = false;
            reason = 'reconnect';
        }
        const state = connectionState(socket);
        if (reason === 'expiry_timeout') {
            // A persistently slow socket must not incur an extra fast retry
            // on every contract. The standard recovery path remains available.
            state.retryBlockedUntil = performance.now() + EARLY_MISS_COOLDOWN_MS;
            state.earlyBlockedUntil = state.retryBlockedUntil;
            reason = 'read_timeout';
        }
        const early = reason === EARLY_CHECK;
        const optional = early || reason === 'sell_without_result';
        const wait = Math.max(waitForSlot(state), sniperReadWait(socket, !optional),
            optional ? sniperCheckDelay(socket) : 0);
        if (wait) {
            record('status_deferred', { wait });
            if (early) {
                resumeWatchdog();
                return;
            }
            // Near the shared limit prefer the existing account stream.
            // Recheck recovery capacity after one second for a missing result.
            if (optional && wait > 1000) schedule(1000, 'stream_timeout');
            else schedule(wait, reason);
            return;
        }
        // If a scoped stream was unavailable, switch to one read on sell for
        // subsequent contracts on this socket. Never pay for both every trade.
        if (subscribed) state.streamMissed = true;
        reading = true;
        const ticket = ++generation;
        const requestSocket = socket;
        sentAt = performance.now();
        state.times.push(sentAt);
        record('lookup_requested', { reason, requests: noteSniperCall(socket) });
        // Only a validated one-tick expiry can shorten the first timeout.
        // Keep the normal watchdog deadline, giving a late lookup at least
        // one second to answer. Any further reads keep the full timeout.
        if (expiry && ticket === 1 && sentAt >= state.retryBlockedUntil) {
            schedule(Math.max(MIN_FIRST_REPLY_MS, deadline - sentAt), 'expiry_timeout');
        } else {
            schedule(READ_TIMEOUT_MS, 'read_timeout');
        }
        let response;
        try {
            response = await requestSocket.send({ proposal_open_contract: 1, contract_id: contractId });
            if (response?.error) throw response;
        } catch (error) {
            if (!active() || socket !== session.api || socket !== requestSocket) return;
            if (generation !== ticket) {
                failed(error, state, true);
                return;
            }
            if (early) state.earlyBlockedUntil = performance.now() + EARLY_MISS_COOLDOWN_MS;
            failed(error, state);
            reading = false;
            schedule(Math.max(Math.min(6000, failures * 1000), waitForSlot(state)), 'read_error');
            return;
        }
        // A late first lookup on the same socket may still be the first
        // complete sold status. Only the current read can reschedule checks.
        if (!active() || socket !== session.api || socket !== requestSocket) return;
        accept(response, 'lookup_promise');
        if (generation !== ticket) return;
        reading = false;
        if (!active()) return;
        if (early) {
            // An open, wrong or incomplete reply is never final. Restore the
            // original deadline or reconcile one sell that crossed this read.
            state.earlyBlockedUntil = performance.now() + EARLY_MISS_COOLDOWN_MS;
            if (sawSell) schedule(0, 'sell_without_result');
            else resumeWatchdog();
            return;
        }
        // A delayed open response can cross a sell notification. Reconcile
        // once promptly, then slow down if a final answer remains unavailable.
        const waitMs = failures ? Math.min(6000, 1000 * failures) : 650;
        failures++;
        schedule(Math.max(waitMs, waitForSlot(state)), 'unconfirmed');
    }

    const start = async () => {
        if (!active()) return;
        deadline = performance.now() + timeout;
        schedule(timeout, 'no_result');
        const api = socket;
        if (!api || !session.is_authorized) return;
        const state = connectionState(api);
        if (state.streamMissed || waitForSlot(state) || sniperReadWait(api)) return;
        subscribed = true;
        state.times.push(performance.now());
        record('stream_requested', { requests: noteSniperCall(api) });
        let response;
        try {
            response = await api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 });
            if (response?.error) throw response;
        } catch (error) {
            if (!active() || api !== socket || api !== session.api) return;
            state.streamMissed = true;
            subscribed = false;
            failed(error, state);
            return;
        }
        const id = response?.subscription?.id;
        if (!active() || api !== socket || api !== session.api) {
            release(api, id);
            return;
        }
        subscriptionId = id;
        if (id) record('stream_acknowledged');
        accept(response, 'contract_stream_reply');
    };

    const detach = () => {
        generation++;
        clearTimeout(timer);
        release(socket, subscriptionId);
        subscriptionId = null;
        expiry = undefined;
        expiredAt = undefined;
        saleInterval = undefined;
        saleDelay = undefined;
        reading = false;
    };

    return {
        start,
        onStatus,
        onSell(id, epoch) {
            if (sawSell || !active() || !engine.expectedContractId(id)) return;
            sawSell = true;
            if (expiry && socket && socket === session.api) {
                // The gap between expiry and sale is measured independently
                // of tick frequency. Never assume that a tick equals a second.
                const gap = Number(epoch) - expiry;
                if (gap === 1 || (!oneSecond && gap === 2)) {
                    saleInterval = gap * 1000;
                    saleDelay = Math.max(0, Math.floor(performance.now() - expiredAt - saleInterval));
                } else {
                    connectionState(socket).timing = null;
                }
            }
            // Give a prompt pushed result time to cancel the first lookup.
            // A read already in transit owns recovery until it responds.
            const grace = saleInterval ? TIMED_SALE_GRACE_MS : STREAM_GRACE_MS;
            if (!reading) schedule(subscribed ? grace : 0, 'sell_without_result');
        },
        reconnect() {
            if (!active() || socket === session.api) return;
            detach();
            socket = session.api;
            subscribed = false;
            schedule(0, 'reconnect');
        },
        stop() {
            stopped = true;
            detach();
        },
    };
};
