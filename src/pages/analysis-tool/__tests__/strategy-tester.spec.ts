import {
    analyse,
    asDigit,
    DEFAULT_MARKETS,
    metrics,
    rankMarkets,
    seedHistory,
    SIDES,
    TSide,
    TTickDigit,
    volatilityMarkets,
} from '../strategy-tester/model';

const tick = (digit: number, epoch: number): TTickDigit => ({ digit, epoch });

// 13 of every 25 ticks have the selected parity. The first one rolls out
// as the new tick takes the 1,000-tick count from exactly 520 to 521.
function crossing(side: TSide) {
    const ticks = Array.from({ length: 1000 }, (_, i) => {
        const d = i % 25 < 12 ? 1 + 2 * (i % 5) : 2 * (i % 2);
        return tick(side === 'Even' ? d : 9 - d, i + 1);
    });
    return [...ticks, tick(side === 'Even' ? 0 : 9, 1001)];
}

describe('Desktop strategy tester', () => {
    it('provides all thirteen volatility indices when symbol discovery is unavailable', () => {
        expect(DEFAULT_MARKETS.filter(m => m.seconds === 1).map(m => m.underlying_symbol)).toEqual([
            '1HZ10V',
            '1HZ15V',
            '1HZ25V',
            '1HZ30V',
            '1HZ50V',
            '1HZ75V',
            '1HZ90V',
            '1HZ100V',
        ]);
        expect(DEFAULT_MARKETS.filter(m => m.seconds === 2).map(m => m.underlying_symbol)).toEqual([
            'R_10',
            'R_25',
            'R_50',
            'R_75',
            'R_100',
        ]);
    });

    it('discovers new volatility levels, sorts numerically and excludes unrelated or duplicate symbols', () => {
        const markets = volatilityMarkets([
            'R_100',
            '1HZ100V',
            'R_10',
            '1HZ10V',
            'JD10',
            'R_10',
            'BOOM500',
            '1HZ10V',
            '1HZ150V',
            'R_10X',
        ]);
        expect(markets.map(m => [m.underlying_symbol_name, m.seconds])).toEqual([
            ['Volatility 10 (1s) Index', 1],
            ['Volatility 100 (1s) Index', 1],
            ['Volatility 150 (1s) Index', 1],
            ['Volatility 10 Index', 2],
            ['Volatility 100 Index', 2],
        ]);
    });

    it.each([...SIDES])('scores %s on plain indices only at the next two-second tick', side => {
        const ticks = crossing(side).map(t => tick(t.digit, t.epoch * 2));
        const win = side === 'Even' ? 4 : 3;
        const next = (epoch: number, digit = win) => analyse([...ticks, tick(digit, epoch)], 2)!.results[side];
        expect(analyse(ticks, 2)!.match).toBe(side);
        expect(next(2004)).toEqual({ wins: 1, losses: 0, recent: [win] });
        expect(next(2004, 9 - win).losses).toBe(1);
        expect(next(2003).recent).toEqual([]);
        expect(next(2006).recent).toEqual([]);
    });

    it.each([...SIDES])('only scores %s on the tick after a new crossing', side => {
        const ticks = crossing(side);
        const digit = side === 'Even' ? 6 : 7;
        const current = analyse(ticks)!;
        expect(current.match).toBe(side);
        expect(current.results[side]).toEqual({ wins: 0, losses: 0, recent: [] });
        const win = analyse([...ticks, tick(digit, 1002), tick(digit, 1003)])!;
        expect(win.match).toBeUndefined();
        expect(win.results[side]).toEqual({ wins: 1, losses: 0, recent: [digit] });
        const loss = analyse([...ticks, tick(9 - digit, 1002)])!;
        expect(loss.results[side].losses).toBe(1);
        expect(analyse([...ticks, tick(digit, 1003)])!.results[side].wins).toBe(0);
    });

    it('waits for a previous window, and rejects exactly 52% or an existing lead', () => {
        const ticks = crossing('Even').slice(0, 1000);
        expect(analyse(ticks)).toBeNull();
        expect(analyse([...ticks, tick(1, 1001)])!.checks.Even[0]).toBe(false);
        expect(analyse([...crossing('Even'), tick(0, 1002)])!.checks.Even[0]).toBe(false);
    });

    it('does not count a crossing without the short lead or the top digits', () => {
        const ticks = crossing('Even');
        const swap = (a: number, b: number) => {
            [ticks[a].digit, ticks[b].digit] = [ticks[b].digit, ticks[a].digit];
        };
        [913, 914, 915].forEach((i, j) => swap(i, 751 + j));
        expect(analyse(ticks)!.checks.Even).toEqual([true, false, true, true]);
        expect(analyse(ticks)!.match).toBeUndefined();
        const weakRank = crossing('Even').map(({ digit, epoch }) =>
            tick(digit % 2 ? 1 + 2 * (epoch % 2) : 2 * (epoch % 5), epoch)
        );
        expect(analyse(weakRank)!.checks.Even).toEqual([true, true, true, false]);
        expect(analyse(weakRank)!.match).toBeUndefined();
    });

    it('compares non-overlapping windows and ranks a tie like Dcircles', () => {
        const ticks = Array.from({ length: 2000 }, (_, i) => tick(i < 1000 ? 0 : i % 10, i + 1));
        const report = analyse(ticks)!;
        expect(report.rank.slice(0, 3)).toEqual([0, 1, 2]);
        expect(report.windows[3]).toEqual({ size: 1000, even: 500, previous: 1000 });
        expect(report.windows[0]).toEqual({ size: 100, even: 50, previous: 50 });
    });

    it('uses quote precision and combines delayed history with the live stream exactly once per epoch', () => {
        expect(asDigit(1, 112.4, 2)).toEqual(tick(0, 1));
        expect(asDigit(2, 112.405, 0.001)).toEqual(tick(5, 2));
        const history = { prices: [123.47, 123.45, 123.45], times: [3, 1, 2], pip_size: 2 };
        expect(seedHistory(history, [tick(9, 3), tick(9, 4)])).toEqual([
            tick(5, 1),
            tick(5, 2),
            tick(9, 3),
            tick(9, 4),
        ]);
        expect(() => seedHistory({ ...history, times: [] }, [])).toThrow();
    });

    it('calculates simulated profit in cents and leaves untested rates blank', () => {
        const settings = { stake: 200, gain: 162 };
        expect(metrics({ wins: 57, losses: 47, recent: [] }, settings)).toEqual({
            tests: 104,
            rate: '54.8%',
            net: -166,
        });
        expect(metrics({ wins: 0, losses: 0, recent: [] }, settings)).toEqual({ tests: 0, rate: '—', net: null });
    });
});

describe('Desktop market ranking', () => {
    const outcome = (wins: number, losses: number) => ({ wins, losses, recent: [] });
    const report = (even: number[], odd: number[], match?: TSide) => ({
        match,
        results: { Even: outcome(even[0], even[1]), Odd: outcome(odd[0], odd[1]) },
    });

    it('ranks each market once by its best tested side using unrounded fractions', () => {
        const list = [
            report([0, 0], [1, 1]),
            report([500, 501], [0, 0]),
            report([10, 10], [2, 3]),
            report([0, 1], [7, 1]),
            report([0, 0], [0, 0]),
            report([0, 1], [0, 0]),
        ];
        const { ranking, leader, entry } = rankMarkets(list, 'Both');
        expect(ranking.map(s => s.index)).toEqual([3, 2, 0, 1, 5, 4]);
        expect(leader).toEqual({ index: 3, side: 'Odd', wins: 7, tests: 8 });
        expect(entry).toBeNull();
        expect(rankMarkets(list, 'Even').leader).toEqual({ index: 2, side: 'Even', wins: 10, tests: 20 });
        expect(rankMarkets(list, 'Odd').ranking.every(score => score.side === 'Odd')).toBe(true);
    });

    it('scores the matching side independently of the historical leader and selected side', () => {
        const list = [
            report([35, 0], [1, 9], 'Odd'),
            report([7, 3], [14, 6], 'Even'),
            report([10, 4], [28, 12], 'Odd'),
        ];
        const both = rankMarkets(list, 'Both');
        expect(both.leader?.index).toBe(0);
        expect(both.entry).toEqual({ index: 2, side: 'Odd', wins: 28, tests: 40 });
        expect(rankMarkets(list, 'Even').entry?.index).toBe(1);
        expect(rankMarkets([list[0]], 'Even').entry).toBeNull();
        expect(rankMarkets([null, list[1]], 'Odd').entry).toBeNull();
    });

    it('allows a fresh four-check match even when there are few or no completed tests', () => {
        const first = report([0, 0], [0, 0], 'Odd');
        const single = report([1, 0], [0, 0], 'Even');
        expect(rankMarkets([first], 'Both').entry).toEqual({ index: 0, side: 'Odd', wins: 0, tests: 0 });
        expect(rankMarkets([first, single], 'Both').entry).toEqual({ index: 1, side: 'Even', wins: 1, tests: 1 });
    });

    it('keeps all 13 rows, including stale and empty feeds, without inventing test rates', () => {
        const empty = DEFAULT_MARKETS.map((_, i) => (i % 2 === 0 ? null : report([0, 0], [0, 0])));
        const result = rankMarkets(empty, 'Both');
        expect(result.ranking).toHaveLength(13);
        expect(result.live).toBe(6);
        expect(result.leader).toBeNull();
        expect(result.entry).toBeNull();
        expect(rankMarkets([], 'Even').leader).toBeNull();
    });
});
