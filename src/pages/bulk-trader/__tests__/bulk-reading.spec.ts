import { getBulkReading, HISTORY_SIZE, mergeHistory, TRADE_TYPES, TTradeType } from '../bulk-reading';

const reading = (prices: number[], type: TTradeType, barrier = 2, size = 1000) =>
    getBulkReading(prices.map((quote, epoch) => ({ quote, epoch })), 2, size, type, barrier);

describe('Bulk Trader market readings', () => {
    it('shows Over, Under and equality in chronological order and recalculates on a new barrier', () => {
        const prices = [104.03, 104.01, 104.09, 104.02];
        const current = reading(prices, 'Over/Under');
        expect(current.history.map(item => item.label)).toEqual(['O', 'U', 'O', '2']);
        expect(current.history[3].side).toBe('equal');
        expect(current.current_digit).toBe(2);
        expect([current.left, current.right]).toEqual(['50.00%', '25.00%']);

        const changed = reading(prices, 'Over/Under', 0);
        expect(changed.history.map(item => item.label)).toEqual(['O', 'O', 'O', 'O']);
        expect(changed.left).toBe('100.00%');
        expect(changed.percentages).toEqual(current.percentages);
    });

    it('uses quote precision and the selected contract for every chip', () => {
        const prices = [50.2, 50.29, 50.1, 50.19];
        const matches = reading(prices, 'Matches/Differs', 9);
        expect(matches.history.map(tick => tick.label)).toEqual(['D', 'M', 'D', 'M']);
        expect(matches.percentages[0]).toBe(50);
        expect(matches.left).toBe('50.00%');
        expect(reading(prices, 'Even/Odd').history.map(tick => tick.label)).toEqual(['E', 'O', 'E', 'O']);
    });

    it('compares prices across digit wrap and keeps flat moves neutral', () => {
        const moves = reading([99.99, 100, 100, 99.99, 100.01], 'Rise/Fall', 2, 4);
        expect(moves.history.map(tick => tick.label)).toEqual(['R', '=', 'F', 'R']);
        expect([moves.left, moves.right]).toEqual(['50.00%', '25.00%']);
        expect(reading([100], 'Rise/Fall').history).toEqual([]);
    });

    it('keeps the latest twelve chips and ranks the four most common digits in the sample', () => {
        const digits = [7, 6, 7, 3, 7, 6, 8, 7, 6, 3, 6, 7, 0, 3, 8, 2];
        const result = reading(digits.map(digit => digit / 100), 'Over/Under');
        expect(result.leaders).toEqual([7, 6, 3, 8]);
        expect(result.history).toHaveLength(12);
        expect(result.history[11].label).toBe('2');
        expect(reading(digits.map(digit => digit / 100), 'Over/Under', 2, 10).history).toHaveLength(10);
    });

    it('does not display invented readings while waiting for a tick or rank a uniform sample', () => {
        (Object.keys(TRADE_TYPES) as TTradeType[]).forEach(type => {
            const empty = reading([], type);
            expect([empty.left, empty.right, empty.history, empty.leaders]).toEqual(['—', '—', [], []]);
        });
        const flat = reading(Array.from({ length: 10 }, (_, index) => index / 100), 'Even/Odd');
        expect(flat.leaders).toEqual([]);
    });

    it('keeps live prices newer than the history and counts the last history tick once', () => {
        const history = Array.from({ length: HISTORY_SIZE }, (_, index) => index);
        const overlap = history.length - 1;
        const merged = mergeHistory(history, history, [
            { epoch: overlap, quote: overlap },
            { epoch: overlap + 1, quote: 3000.07 },
        ]);
        expect(merged).toHaveLength(HISTORY_SIZE);
        expect(merged[0].epoch).toBe(1);
        expect(merged[overlap - 1].quote).toBe(overlap);
        expect(merged[overlap].quote).toBe(3000.07);
    });
});
