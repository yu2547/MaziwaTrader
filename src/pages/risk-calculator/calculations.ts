/**
 * Illustrative fixed assumptions from the calculator reference:
 * initial stake = 2% of capital; profit target = 5 initial stakes;
 * four consecutive losing stakes at 2x = 1 + 2 + 4 + 8 initial stakes.
 * These amounts are not a prediction of returns or a trading recommendation.
 */
export const calculateMartingale = (capital: number) => {
    const validCapital = Number.isFinite(capital) && capital > 0 ? capital : 0;
    const stake = validCapital * 0.02;

    return {
        stake,
        targetProfit: stake * 5,
        fourLossTotal: stake * (1 + 2 + 4 + 8),
    };
};
