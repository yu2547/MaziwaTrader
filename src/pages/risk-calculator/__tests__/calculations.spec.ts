import { calculateMartingale } from '../calculations';

describe('Martingale calculator', () => {
    it.each([
        [0, 0, 0, 0],
        [10, 0.2, 1, 3],
        [50, 1, 5, 15],
        [100, 2, 10, 30],
        [1000, 20, 100, 300],
        [123.45, 2.469, 12.345, 37.035],
    ])('calculates stake, profit target and four-loss total for %s', (capital, stake, profit, loss) => {
        const result = calculateMartingale(capital);
        expect(result.stake).toBeCloseTo(stake);
        expect(result.targetProfit).toBeCloseTo(profit);
        expect(result.fourLossTotal).toBeCloseTo(loss);
    });

    it.each([-100, NaN, Infinity])('treats invalid capital %s as zero', capital => {
        expect(calculateMartingale(capital)).toEqual({
            stake: 0,
            targetProfit: 0,
            fourLossTotal: 0,
        });
    });
});
