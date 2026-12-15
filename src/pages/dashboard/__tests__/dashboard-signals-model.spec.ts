import {
    DASHBOARD_MARKETS,
    evaluateDashboardReading,
    rankDashboardSignals,
} from '../dashboard-signals-model';

const now = 100000;

const makeReading = (
    counts: number[],
    symbol = 'R_100',
    updatedAt = now,
    pricePattern: 'rise' | 'fall' | 'balanced' = 'balanced'
) => {
    const digits = counts.flatMap((count, digit) => Array<number>(count).fill(digit));
    const interleaved: number[] = [];
    const remaining = [...counts];

    while (interleaved.length < digits.length) {
        remaining.forEach((count, digit) => {
            if (count > 0) {
                interleaved.push(digit);
                remaining[digit] -= 1;
            }
        });
    }

    let price = 100;
    const prices = interleaved.map((digit, index) => {
        if (index === 0) return price;
        if (pricePattern === 'rise') price += index % 4 === 0 ? -0.01 : 0.01;
        else if (pricePattern === 'fall') price += index % 4 === 0 ? 0.01 : -0.01;
        else price += index % 2 === 0 ? 0.01 : -0.01;
        return Number((price + digit * 0.00001).toFixed(5));
    });

    return {
        symbol,
        name: symbol,
        market: 'synthetic_index',
        submarket: 'random_index',
        prices,
        digits: interleaved,
        updatedAt,
    };
};

describe('Dashboard signals', () => {
    it('covers the requested 18 unique markets', () =>
        expect(new Set(DASHBOARD_MARKETS.map(m => m.symbol)).size).toBe(18));

    it('requires a complete fresh 1,000-tick window', () => {
        expect(
            evaluateDashboardReading(makeReading(Array(10).fill(100), 'R_100', now - 13000), now)
                .qualifies
        ).toBe(false);
    });

    it('can rank Even/Odd, Over/Under and Rise/Fall from the same 1,000 ticks', () => {
        const over = makeReading([90, 90, 90, 90, 90, 110, 110, 110, 110, 110], 'R_100');
        const even = makeReading([120, 80, 120, 80, 120, 80, 120, 80, 120, 80], 'R_50');
        const rise = makeReading(Array(10).fill(100), 'R_25', now, 'rise');

        const rows = rankDashboardSignals([over, even, rise], now);

        expect(rows.find(r => r.symbol === 'R_100')?.label).toBe('Over 4');
        expect(rows.find(r => r.symbol === 'R_50')?.label).toBe('Even');
        expect(rows.find(r => r.symbol === 'R_25')?.label).toBe('Rise');
        expect(rows.every(r => r.n === 1000)).toBe(true);
    });
});
