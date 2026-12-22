// Deriv counts proposals, buys, sells and open-contract requests in the
// same 80/minute WebSocket bucket. This local estimate only sees calls by
// SignalSniper on this connection. Keep headroom for other account activity.
// https://developers.deriv.com/docs/limits/
const windows = new WeakMap();
const MINUTE = 60000;
const MAX_TRACKED = 80;
// At 2.5 seconds, 24 cycles x 3 calls = 72/min. Allow two extra
// calls at startup and leave space for fresh prices, buys and recovery.
const OPTIONAL = 74;
const RECOVERY = 76;

const recent = (api, now) => {
    if (!windows.has(api)) windows.set(api, { times: [], until: 0 });
    const state = windows.get(api);
    while (state.times.length && state.times[0] <= now - MINUTE) state.times.shift();
    return state;
};

// Keep only monotonic send times. Never queue a buy or change a trade here.
export const noteSniperCall = api => {
    const now = performance.now();
    const { times } = recent(api, now);
    times.push(now);
    if (times.length > MAX_TRACKED) times.shift();
    return times.length;
};

export const coolSniperRequests = (api, delay) => {
    const now = performance.now();
    const state = recent(api, now);
    state.until = Math.max(state.until, now + delay);
};

// Suppress optional work first. A lost stream can still use a recovery slot.
export const sniperReadWait = (api, recovery = false) => {
    const now = performance.now();
    const { times, until } = recent(api, now);
    const limit = recovery ? RECOVERY : OPTIONAL;
    const next = times.length < limit ? 0 : times[times.length - limit] + MINUTE;
    return Math.ceil(Math.max(0, until - now, next - now));
};

// Smooth optional status traffic rather than exhausting a minute's budget
// in a burst. Five 2.5-second cycles fit the 15-call short-window limit.
// Pushed confirmations can cancel the delayed check without any request.
export const sniperCheckDelay = api => {
    const now = performance.now();
    const { times } = recent(api, now);
    if (times.length < 15) return 0;
    return Math.ceil(Math.max(0, times[times.length - 15] + 12000 - now));
};
