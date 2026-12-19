import { isDebugEnabled } from '@/utils/debug-log';
import { observer } from '../../../utils/observer';
import { getSignalSniperDirection } from './fast-bot-execution';
import { createSignalSniperTimingRecorder, timingRowsToCsv } from './signal-sniper-timing';

const signalSniperTiming = createSignalSniperTimingRecorder();
let removeTimingListeners = null;

export const subscribeSignalSniperTiming = signalSniperTiming.subscribe;
export const getSignalSniperTimingSnapshot = signalSniperTiming.getSnapshot;
export const getSignalSniperTimingCsv = () => timingRowsToCsv(signalSniperTiming.getRows());

export const endSignalSniperTiming = runId => {
    if (!runId || signalSniperTiming.getRunId() !== runId) return;
    try {
        removeTimingListeners?.();
        removeTimingListeners = null;
        signalSniperTiming.stop(runId);
    } catch { /* telemetry is never allowed to interrupt a trade */ }
};

export const beginSignalSniperTiming = workspace => {
    try {
        endSignalSniperTiming(signalSniperTiming.getRunId());
        const direction = getSignalSniperDirection(workspace);
        if (!direction) return null;
        const market = workspace.getAllBlocks().find(block => block.id === 'ss_market' && block.type === 'trade_definition_market')
            ?.getFieldValue?.('SYMBOL_LIST') ?? '';
        const runId = signalSniperTiming.start({ market, direction });
        const onStatus = status => {
            try { signalSniperTiming.purchaseStatus(status); } catch { /* diagnostics only */ }
        };
        const onStop = () => endSignalSniperTiming(runId);
        removeTimingListeners = () => {
            observer.unregister('contract.status', onStatus);
            observer.unregister('bot.stop', onStop);
        };
        observer.register('contract.status', onStatus);
        observer.register('bot.stop', onStop);
        return runId;
    } catch {
        endSignalSniperTiming(signalSniperTiming.getRunId());
        return null;
    }
};

/**
 * Times one trade cycle so the slow step can be identified instead of guessed
 * at.
 *
 * The first attempt at speeding this up assumed the cost was the proposal
 * round-trip and tried to replace it with a subscription. Tested against the
 * live Options API, that subscription answers once and never streams - so the
 * change would have left the bot holding a dead price and quietly not trading.
 * Hence measuring first.
 *
 * The general-purpose console log is off unless localStorage mw_debug = '1',
 * the same switch the rest of the
 * app's logging uses, so this costs a boolean read per trade in normal use and
 * needs no rebuild to turn on against a real session. SignalSniper's separate
 * local CSV recorder runs only when that exact catalogue bot is started.
 */
const marks = {};
let cycle = 0;

export const markTiming = (stage, timing) => {
    try {
        if (signalSniperTiming.getRunId()) signalSniperTiming.mark(stage, timing);
    } catch { /* diagnostics only */ }
    if (!isDebugEnabled()) return;
    marks[stage] = performance.now();
};

// Read-only instrumentation: no requests, timers, state transitions or
// credentials. Non-SignalSniper runs ignore every observation.
export const recordSignalSniperSettlement = (stage, contractId, details, source) => {
    try {
        if (signalSniperTiming.getRunId()) signalSniperTiming.observeSettlement(stage, contractId, details, source);
    } catch { /* telemetry must never affect the engine */ }
};

const gap = (from, to) => {
    const a = marks[from];
    const b = marks[to];
    if (!a || !b || b < a) return null;
    return Math.round(b - a);
};

const format = (label, from, to) => {
    const ms = gap(from, to);
    return ms === null ? null : `${label} ${ms}ms`;
};

/**
 * Prints the cycle once the contract has settled. Written as one line of
 * deltas rather than a timestamp per stage, because the question is which gap
 * is the big one - not when each thing happened.
 */
export const reportTiming = () => {
    try {
        if (signalSniperTiming.getRunId()) signalSniperTiming.report();
    } catch { /* diagnostics only */ }
    if (!isDebugEnabled()) return;
    cycle += 1;

    const parts = [
        format('request→prices', 'proposals_requested', 'proposals_ready'),
        format('prices→buy', 'proposals_ready', 'buy_sent'),
        format('buy→accepted', 'buy_sent', 'buy_accepted'),
        format('accepted→settled', 'buy_accepted', 'settled'),
    ].filter(Boolean);

    const total = gap('proposals_requested', 'settled');

    // eslint-disable-next-line no-console
    console.info(`[MW-TIMING] trade ${cycle}  ${parts.join('  |  ')}${total === null ? '' : `  ||  total ${total}ms`}`);
};
