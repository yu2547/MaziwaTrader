import { getLastDigit, toDecimalPlaces } from '@/utils/market-data/last-digit';

export const MARKETS = [
    { symbol: '1HZ10V', name: 'Volatility 10 (1s)' },
    { symbol: '1HZ50V', name: 'Volatility 50 (1s)' },
    { symbol: '1HZ100V', name: 'Volatility 100 (1s)' },
];
export const SIDES = ['Even', 'Odd'] as const;
export type TSide = (typeof SIDES)[number];
export type TTickDigit = { epoch: number; digit: number };
export type TSettings = { stake: number; gain: number };
export type TOutcome = { wins: number; losses: number; recent: number[] };
export const HISTORY_SIZE = 5000;
export const LOOKBACK = 1000;
const WINDOWS = [100, 250, 500, LOOKBACK];

export function asDigit(epoch: number, price: number, pip: number): TTickDigit | null {
    if (!Number.isSafeInteger(epoch) || epoch <= 0 || !Number.isFinite(price)) return null;
    const places = toDecimalPlaces(pip);
    if (places === undefined || places > 100) return null;
    return { epoch, digit: getLastDigit(price, places) };
}

// The stream may already contain the final historical tick. Equal quotes at
// different epochs, however, are distinct observations.
export function seedHistory(
    { prices, times, pip_size }: { prices: number[]; times: number[]; pip_size: number },
    live: TTickDigit[]
) {
    if (!prices.length || prices.length !== times.length) throw new Error('Missing tick history');
    const ticks = new Map<number, TTickDigit>();
    prices.forEach((price, i) => {
        const tick = asDigit(times[i], price, pip_size);
        if (tick) ticks.set(tick.epoch, tick);
    });
    if (!ticks.size) throw new Error('Invalid tick history');
    live.forEach(tick => ticks.set(tick.epoch, tick));
    return Array.from(ticks.values())
        .sort((a, b) => a.epoch - b.epoch)
        .slice(-HISTORY_SIZE);
}

const emptyOutcome = (): TOutcome => ({ wins: 0, losses: 0, recent: [] });

// Prefix totals keep all lookbacks constant-time. Rank the 10 digits only
// on a possible crossing or for the current dashboard, never per lookback.
export function analyse(ticks: TTickDigit[]) {
    const n = ticks.length;
    if (n <= LOOKBACK) return null;
    const totals = new Uint16Array(n + 1);
    const counts = new Array<number>(10).fill(0);
    const results = { Even: emptyOutcome(), Odd: emptyOutcome() };
    for (let end = 1; end <= n; end++) {
        const { digit, epoch } = ticks[end - 1];
        totals[end] = totals[end - 1] + (digit % 2 === 0 ? 1 : 0);
        counts[digit]++;
        if (end <= LOOKBACK) continue;
        counts[ticks[end - 1 - LOOKBACK].digit]--;

        const evens = (length: number, at = end) => totals[at] - totals[at - length];
        // The crossing uses the immediately preceding rolling window.
        // The trend arrows below compare adjacent, non-overlapping windows.
        const now = evens(LOOKBACK);
        const previous = evens(LOOKBACK, end - 1);
        const evenCross = previous <= 520 && now > 520;
        const oddCross = previous >= 480 && now < 480;
        if (end < n && !evenCross && !oddCross) continue;

        // Same tie order as Dcircles (lower digit first).
        const rank = counts.map((_, i) => i).sort((a, b) => counts[b] - counts[a] || a - b);
        const evenTop = rank.slice(0, 3).filter(d => d % 2 === 0).length;
        const short = evens(100);
        const medium = evens(250);
        const checks = {
            Even: [evenCross, short > 50, medium > 125, evenTop >= 2],
            Odd: [oddCross, short < 50, medium < 125, evenTop < 2],
        };
        const match = SIDES.find(side => checks[side].every(Boolean));
        if (end === n) {
            const windows = WINDOWS.map(size => ({
                size,
                even: evens(size),
                previous: n >= size * 2 ? evens(size, n - size) : null,
            }));
            return { counts, rank, windows, checks, match, results, digit, length: n };
        }

        // A match is pending until the very next one-second tick exists.
        // No result is inferred across a missing tick or a reconnect gap.
        if (!match || ticks[end].epoch !== epoch + 1) continue;
        const next = ticks[end].digit;
        const result = results[match];
        if (isWin(match, next)) result.wins++;
        else result.losses++;
        result.recent.push(next);
        if (result.recent.length > 8) result.recent.shift();
    }
    return null;
}

export type TReport = NonNullable<ReturnType<typeof analyse>>;

export function isWin(side: TSide, digit: number) {
    return (digit % 2 === 0) === (side === 'Even');
}

// Store monetary inputs as integer cents. Changing the assumptions reprices
// the same events, without restarting subscriptions or changing the rule set.
export function metrics({ wins, losses }: TOutcome, { stake, gain }: TSettings) {
    const tests = wins + losses;
    return {
        tests,
        rate: tests ? ((100 * wins) / tests).toFixed(1) + '%' : '—',
        net: tests ? wins * gain - losses * stake : null,
    };
}
