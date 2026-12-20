import { getDigitDistribution, getLastDigit } from '@/utils/market-data/last-digit';

export const TRADE_TYPES = {
    'Even/Odd': { left: 'DIGITEVEN', right: 'DIGITODD', left_label: 'Even', right_label: 'Odd', barrier: false },
    'Over/Under': { left: 'DIGITOVER', right: 'DIGITUNDER', left_label: 'Over', right_label: 'Under', barrier: true },
    'Matches/Differs': {
        left: 'DIGITMATCH',
        right: 'DIGITDIFF',
        left_label: 'Matches',
        right_label: 'Differs',
        barrier: true,
    },
    'Rise/Fall': { left: 'CALL', right: 'PUT', left_label: 'Rise', right_label: 'Fall', barrier: false },
} as const;

export type TTradeType = keyof typeof TRADE_TYPES;
type TSide = 'left' | 'right' | 'equal';
type TQuote = { epoch: number; quote: number };

export const MAX_SAMPLE = 1000;
// A thousand price movements need the price just before the sample too.
export const HISTORY_SIZE = MAX_SAMPLE + 1;

// Stream ticks can arrive before the history response, including its final tick.
export const mergeHistory = (prices: number[], times: number[], live: TQuote[]): TQuote[] => {
    const last_epoch = times[times.length - 1];
    return [
        ...prices.map((quote, index) => ({ quote, epoch: times[index] })),
        ...live.filter(tick => last_epoch === undefined || tick.epoch > last_epoch),
    ].slice(-HISTORY_SIZE);
};

const compare = (a: number, b: number): TSide => (a === b ? 'equal' : a > b ? 'left' : 'right');

/** Prices and chips are chronological. The rightmost chip describes the current tick. */
export const getBulkReading = (
    quotes: TQuote[],
    decimals: number,
    sample_size: number,
    type: TTradeType,
    barrier: number
) => {
    const start = Math.max(0, quotes.length - sample_size);
    const digits = quotes.slice(start).map(({ quote }) => getLastDigit(quote, decimals));
    const percentages = getDigitDistribution(digits);
    const ranked = percentages
        .map((pct, digit) => ({ pct, digit }))
        .sort((a, b) => b.pct - a.pct || a.digit - b.digit);
    const leaders =
        ranked[0].pct === ranked[9].pct
            ? []
            : ranked
                  .slice(0, 4)
                  .filter(item => item.pct > 0)
                  .map(item => item.digit);

    // Use the same classification for the history and both button percentages.
    // Exact barriers and unchanged prices contribute to neither side.
    const outcomes: TSide[] = [];
    digits.forEach((digit, index) => {
        switch (type) {
            case 'Even/Odd':
                outcomes.push(digit % 2 === 0 ? 'left' : 'right');
                break;
            case 'Matches/Differs':
                outcomes.push(digit === barrier ? 'left' : 'right');
                break;
            case 'Over/Under':
                outcomes.push(compare(digit, barrier));
                break;
            case 'Rise/Fall': {
                const i = start + index;
                if (i > 0) outcomes.push(compare(quotes[i].quote, quotes[i - 1].quote));
                break;
            }
        }
    });

    const config = TRADE_TYPES[type];
    const chips = {
        left: config.left_label[0],
        right: config.right_label[0],
        equal: config.barrier ? String(barrier) : '=',
    };
    const history = outcomes.slice(-12).map(side => ({ side, label: chips[side] }));
    const sidePercent = (side: TSide) => {
        if (!outcomes.length) return '—';
        const count = outcomes.filter(value => value === side).length;
        return `${((100 * count) / outcomes.length).toFixed(2)}%`;
    };

    return {
        current_digit: digits[digits.length - 1],
        percentages,
        leaders,
        history,
        left: sidePercent('left'),
        right: sidePercent('right'),
    };
};
