import { normalizedEntropy } from '../analysis-tool/signal-quality';

export const DASHBOARD_MARKETS = [
    ...[100, 75, 50, 30, 15, 10, 25, 90].map(n => ({ symbol: '1HZ' + n + 'V', name: 'Volatility ' + n + ' (1s) Index' })),
    ...[100, 50, 75, 25, 10].map(n => ({ symbol: 'R_' + n, name: 'Volatility ' + n + ' Index' })),
    ...[10, 25, 50, 75, 100].map(n => ({ symbol: 'JD' + n, name: 'Jump ' + n + ' Index' })),
];

export const SIGNAL_DEPTH = 1000;
export const SIGNAL_STALE_MS = 12000;
const SIGNAL_MIN_CONFIDENCE = 52;
const SIGNAL_MIN_RECENT = 50;

export type TDashboardSignalSide =
    | 'DIGITEVEN'
    | 'DIGITODD'
    | 'DIGITOVER'
    | 'DIGITUNDER'
    | 'CALL'
    | 'PUT';

export type TDashboardSignalFamily = 'evenodd' | 'overunder' | 'risefall';

export type TDashboardReading = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    prices: number[];
    digits: number[];
    updatedAt: number;
};

type TCandidate = {
    side: TDashboardSignalSide;
    family: TDashboardSignalFamily;
    label: string;
    frequency: number;
    recent_frequency: number;
    barrier: number;
    entryDigit: number;
};

const movementPercentages = (prices: number[]) => {
    let rise = 0;
    let fall = 0;
    let flat = 0;
    for (let i = 1; i < prices.length; i += 1) {
        if (prices[i] > prices[i - 1]) rise += 1;
        else if (prices[i] < prices[i - 1]) fall += 1;
        else flat += 1;
    }
    const directional = rise + fall;
    return {
        rise: directional ? (rise * 100) / directional : 0,
        fall: directional ? (fall * 100) / directional : 0,
        flat,
    };
};

export const evaluateDashboardReading = (reading: TDashboardReading, now: number) => {
    const prices = reading.prices.slice(-SIGNAL_DEPTH);
    const digits = reading.digits.slice(-SIGNAL_DEPTH);
    const counts = Array<number>(10).fill(0);
    digits.forEach(d => {
        if (Number.isInteger(d) && d >= 0 && d <= 9) counts[d] += 1;
    });

    const n = digits.length;
    const pct = (count: number) => (n ? (100 * count) / n : 0);
    const even = pct(counts[0] + counts[2] + counts[4] + counts[6] + counts[8]);
    const odd = n ? 100 - even : 0;
    const over = pct(counts.slice(5).reduce((a, b) => a + b, 0));
    const under = n ? 100 - over : 0;
    const movement = movementPercentages(prices);

    const recent_digits = digits.slice(-200);
    const recent_pct = (test: (digit: number) => boolean) =>
        recent_digits.length ? (100 * recent_digits.filter(test).length) / recent_digits.length : 0;

    const recent_prices = prices.slice(-201);
    const recent_movement = movementPercentages(recent_prices);

    const parity: TCandidate =
        even >= odd
            ? {
                  side: 'DIGITEVEN',
                  family: 'evenodd',
                  label: 'Even',
                  frequency: even,
                  recent_frequency: recent_pct(d => d % 2 === 0),
                  barrier: 0,
                  entryDigit: 0,
              }
            : {
                  side: 'DIGITODD',
                  family: 'evenodd',
                  label: 'Odd',
                  frequency: odd,
                  recent_frequency: recent_pct(d => d % 2 !== 0),
                  barrier: 0,
                  entryDigit: 0,
              };

    const over_under_side = over >= under ? 'DIGITOVER' : 'DIGITUNDER';
    const over_under: TCandidate = {
        side: over_under_side,
        family: 'overunder',
        label: over_under_side === 'DIGITOVER' ? 'Over 4' : 'Under 5',
        frequency: Math.max(over, under),
        recent_frequency:
            over_under_side === 'DIGITOVER' ? recent_pct(d => d > 4) : recent_pct(d => d < 5),
        barrier: over_under_side === 'DIGITOVER' ? 4 : 5,
        entryDigit: (over_under_side === 'DIGITOVER' ? [1, 2, 3] : [6, 7, 8]).reduce((a, b) =>
            counts[b] < counts[a] ? b : a
        ),
    };

    const rise_fall: TCandidate =
        movement.rise >= movement.fall
            ? {
                  side: 'CALL',
                  family: 'risefall',
                  label: 'Rise',
                  frequency: movement.rise,
                  recent_frequency: recent_movement.rise,
                  barrier: 0,
                  entryDigit: 0,
              }
            : {
                  side: 'PUT',
                  family: 'risefall',
                  label: 'Fall',
                  frequency: movement.fall,
                  recent_frequency: recent_movement.fall,
                  barrier: 0,
                  entryDigit: 0,
              };

    // One live card per market: whichever of Even/Odd, Over/Under or Rise/Fall
    // has the strongest 1,000-tick reading becomes that market's live signal.
    const candidate = [parity, over_under, rise_fall].sort(
        (a, b) => b.frequency - a.frequency || b.recent_frequency - a.recent_frequency
    )[0];

    const fresh = reading.updatedAt > 0 && now - reading.updatedAt <= SIGNAL_STALE_MS;
    const complete =
        n === SIGNAL_DEPTH &&
        prices.length === SIGNAL_DEPTH &&
        counts.reduce((a, b) => a + b, 0) === SIGNAL_DEPTH;

    const qualifies =
        fresh &&
        complete &&
        candidate.frequency >= SIGNAL_MIN_CONFIDENCE &&
        candidate.recent_frequency >= SIGNAL_MIN_RECENT &&
        normalizedEntropy(digits) >= 0.98;

    return {
        ...reading,
        prices,
        digits,
        n,
        counts,
        even,
        odd,
        over,
        under,
        rise: movement.rise,
        fall: movement.fall,
        flat: movement.flat,
        side: candidate.side,
        family: candidate.family,
        barrier: candidate.barrier,
        frequency: candidate.frequency,
        confidence: candidate.frequency,
        recent_frequency: candidate.recent_frequency,
        entryDigit: candidate.entryDigit,
        fresh,
        qualifies,
        label: candidate.label,
        score: candidate.frequency * 0.7 + candidate.recent_frequency * 0.3,
    };
};

export type TDashboardSignal = ReturnType<typeof evaluateDashboardReading>;

export const rankDashboardSignals = (readings: TDashboardReading[], now: number) =>
    readings
        .map(reading => evaluateDashboardReading(reading, now))
        .filter(signal => signal.qualifies)
        .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
