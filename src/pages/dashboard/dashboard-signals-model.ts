import { normalizedEntropy } from '../analysis-tool/signal-quality';

export const DASHBOARD_MARKETS = [
    ...[100, 75, 50, 30, 15, 10, 25, 90].map(n => ({ symbol: '1HZ' + n + 'V', name: 'Volatility ' + n + ' (1s) Index' })),
    ...[100, 50, 75, 25, 10].map(n => ({ symbol: 'R_' + n, name: 'Volatility ' + n + ' Index' })),
    ...[10, 25, 50, 75, 100].map(n => ({ symbol: 'JD' + n, name: 'Jump ' + n + ' Index' })),
];
export const SIGNAL_DEPTH = 1000;
export const SIGNAL_STALE_MS = 12000;

export type TDashboardReading = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    digits: number[];
    updatedAt: number;
};
export const evaluateDashboardReading = (reading: TDashboardReading, now: number) => {
    const digits = reading.digits.slice(-SIGNAL_DEPTH);
    const counts = Array<number>(10).fill(0);
    digits.forEach(d => { if (Number.isInteger(d) && d >= 0 && d <= 9) counts[d] += 1; });
    const n = digits.length;
    const pct = (count: number) => n ? 100 * count / n : 0;
    const even = pct(counts[0] + counts[2] + counts[4] + counts[6] + counts[8]);
    const over = pct(counts.slice(5).reduce((a, b) => a + b, 0));
    const under = n ? 100 - over : 0;
    const side: 'DIGITOVER' | 'DIGITUNDER' = over >= under ? 'DIGITOVER' : 'DIGITUNDER';
    const barrier = side === 'DIGITOVER' ? 4 : 5;
    const frequency = Math.max(over, under);
    const recent = digits.slice(-200);
    const recent_frequency = recent.length ? 100 * recent.filter(d => side === 'DIGITOVER' ? d > 4 : d < 5).length / recent.length : 0;
    const candidates = side === 'DIGITOVER' ? [1, 2, 3] : [6, 7, 8];
    const entryDigit = candidates.reduce((a, b) => counts[b] < counts[a] ? b : a);
    const fresh = reading.updatedAt > 0 && now - reading.updatedAt <= SIGNAL_STALE_MS;
    // A descriptive historical filter, NOT a forecast or a win-probability model.
    // The 54% threshold is taken from the reference card; recent agreement
    // and entropy guard against a stale or malformed digit distribution.
    const qualifies = fresh && n === SIGNAL_DEPTH && counts.reduce((a, b) => a + b, 0) === n &&
        frequency >= 54 && recent_frequency >= 52 && normalizedEntropy(digits) >= 0.98;
    return {
        ...reading, digits, n, counts, even, odd: n ? 100 - even : 0, over, under, side, barrier, frequency,
        recent_frequency, entryDigit, fresh, qualifies,
        label: side === 'DIGITOVER' ? 'Over 4' : 'Under 5',
        score: frequency * 0.6 + recent_frequency * 0.4,
    };
};
export type TDashboardSignal = ReturnType<typeof evaluateDashboardReading>;

export const rankDashboardSignals = (readings: TDashboardReading[], now: number) =>
    readings.map(reading => evaluateDashboardReading(reading, now)).filter(signal => signal.qualifies)
        .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
