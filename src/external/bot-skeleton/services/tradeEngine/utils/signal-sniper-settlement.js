import { coolSniperRequests, noteSniperCall, sniperCheckDelay, sniperReadWait } from './signal-sniper-traffic';

// Keep a second, smaller ceiling for missing-result recovery itself. Quotes,
// buys and status reads also share the trading request budget.
const connections = new WeakMap();
const WINDOW_MS = 60000;
const MAX_STATUS_REQUESTS = 28;
const STREAM_GRACE_MS = 180;
const READ_TIMEOUT_MS = 4500;

const connectionState = api => {
    if (!connections.has(api)) connections.set(api, { times: [], backoffUntil: 0, streamMissed: false });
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
    const timeout = /^1HZ/.test(engine.options?.symbol) ? 2800 : 4800;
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
    const active = () => !stopped && !engine.is_contract_watchdog_cancelled && !engine.$scope?.stopped &&
        !session.is_stopping && engine.expectedContractId(contractId);
    const record = (stage, details) => observe(stage, contractId, details);
    const schedule = (delay, reason) => {
        clearTimeout(timer);
        timer = setTimeout(() => check(reason), delay);
    };

    const failed = (error, state) => {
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
        const optional = reason === 'sell_without_result';
        const wait = Math.max(waitForSlot(state), sniperReadWait(socket, !optional),
            optional ? sniperCheckDelay(socket) : 0);
        if (wait) {
            record('status_deferred', { wait });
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
        state.times.push(performance.now());
        record('lookup_requested', { reason, requests: noteSniperCall(socket) });
        schedule(READ_TIMEOUT_MS, 'read_timeout');
        let response;
        try {
            response = await socket.send({ proposal_open_contract: 1, contract_id: contractId });
            if (response?.error) throw response;
        } catch (error) {
            if (!active() || generation !== ticket || socket !== session.api) return;
            failed(error, state);
            reading = false;
            schedule(Math.max(Math.min(6000, failures * 1000), waitForSlot(state)), 'read_error');
            return;
        }
        if (!active() || generation !== ticket || socket !== session.api) return;
        reading = false;
        accept(response, 'lookup_promise');
        if (!active()) return;
        // A delayed open response can cross a sell notification. Reconcile
        // once promptly, then slow down if a final answer remains unavailable.
        const waitMs = failures ? Math.min(6000, 1000 * failures) : 650;
        failures++;
        schedule(Math.max(waitMs, waitForSlot(state)), 'unconfirmed');
    }

    const start = async () => {
        if (!active()) return;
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
        reading = false;
    };

    return {
        start,
        onSell(id) {
            if (sawSell || !active() || !engine.expectedContractId(id)) return;
            sawSell = true;
            if (!reading) schedule(subscribed ? STREAM_GRACE_MS : 0, 'sell_without_result');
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
