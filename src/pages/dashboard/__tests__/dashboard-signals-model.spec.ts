import { DASHBOARD_MARKETS, evaluateDashboardReading, rankDashboardSignals } from '../dashboard-signals-model';

const now = 100000;
const makeReading = (counts: number[], symbol = 'R_100', updatedAt = now) => {
    const digits = counts.flatMap((count, digit) => Array<number>(count).fill(digit));
    // Round-robin interleave to make the recent window representative.
    const interleaved: number[] = [];
    const remaining = [...counts];
    while (interleaved.length < digits.length) remaining.forEach((count, digit) => { if (count > 0) { interleaved.push(digit); remaining[digit] -= 1; } });
    return { symbol, name: symbol, market: 'synthetic_index', submarket: 'random_index', digits: interleaved, updatedAt };
};
describe('Dashboard signals', () => {
    it('covers the requested 18 unique markets', () => expect(new Set(DASHBOARD_MARKETS.map(m => m.symbol)).size).toBe(18));
    it('does not qualify a uniform or stale window', () => {
        expect(evaluateDashboardReading(makeReading(Array(10).fill(100)), now).qualifies).toBe(false);
        expect(evaluateDashboardReading(makeReading([90,90,90,90,90,110,110,110,110,110], 'R_100', now - 13000), now).qualifies).toBe(false);
    });
    it('reports historical Over 4 and Under 5 frequencies and ranks actual qualified rows', () => {
        const over = makeReading([90,90,90,90,90,110,110,110,110,110]);
        const under = makeReading([110,110,110,110,110,90,90,90,90,90], 'R_50');
        const rows = rankDashboardSignals([over, under], now);
        expect(rows).toHaveLength(2);
        expect(rows.find(r => r.symbol === 'R_100')?.over).toBeCloseTo(55);
        expect(rows.find(r => r.symbol === 'R_50')?.side).toBe('DIGITUNDER');
    });
});
