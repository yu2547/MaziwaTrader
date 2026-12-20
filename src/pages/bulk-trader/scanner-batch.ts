export type TSummary = {
    requested: number;
    trades: number;
    won: number;
    lost: number;
    profit: number;
    currency: string;
};

// A fast settlement can arrive before the last buy in a batch has replied.
// Track only confirmed IDs and wait for both the buy count and final results.
export function createScannerBatch(account: string, currency: string, requested: number) {
    const pending = new Set<number>();
    const totals: TSummary = { currency, requested, trades: 0, won: 0, lost: 0, profit: 0 };
    let confirmed = 0;
    return {
        add(id: number) {
            pending.add(id);
        },
        finish(opened: number) {
            confirmed = opened;
        },
        settle(contract: Record<string, unknown>) {
            const id = Number(contract.contract_id);
            if (
                !pending.has(id) ||
                (contract.is_sold !== 1 && contract.is_sold !== true && contract.is_sold !== '1') ||
                (contract.accountID && contract.accountID !== account) ||
                (contract.currency && contract.currency !== currency)
            ) return;
            const value = contract.profit;
            if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return;
            const profit = Number(value);
            if (!Number.isFinite(profit)) return;
            pending.delete(id);
            totals.trades++;
            totals.won += Number(profit > 0);
            totals.lost += Number(profit < 0);
            totals.profit += profit;
        },
        summary() {
            return confirmed > 0 && totals.trades === confirmed && !pending.size ? { ...totals } : null;
        },
    };
}
