import type { TActiveSymbol } from '@/utils/market-data/public-market-feed';
import { readMarket, scanDigits, scanMarkets } from '../market-matrix';
import { createScannerBatch } from '../scanner-batch';

const market = (symbol: string): TActiveSymbol => ({
    underlying_symbol: symbol,
    underlying_symbol_name: symbol,
    exchange_is_open: 1,
    is_trading_suspended: 0,
    pip_size: 0.01,
    market: 'synthetic_index',
    submarket: '',
    subgroup: '',
});
const sample = (digit: number) => ({
    prices: Array<number>(1000).fill(120 + digit / 100),
    times: Array.from({ length: 1000 }, (_, i) => Math.floor(Date.now() / 1000) - 999 + i),
    pip_size: 2,
});

describe('Bulk Trader digit scanner', () => {
    it('selects the eight one-second and five standard volatility markets only when open', () => {
        const wanted = [
            ...[10, 15, 25, 30, 50, 75, 90, 100].map(n => market(`1HZ${n}V`)),
            ...[10, 25, 50, 75, 100].map(n => market(`R_${n}`)),
        ];
        expect(scanMarkets([
            ...wanted, market('JD10'), market('BOOM1000'), market('R_20'),
            { ...market('R_100'), exchange_is_open: 0 },
            { ...market('1HZ10V'), is_trading_suspended: 1 },
        ])).toEqual(wanted);
    });

    it('uses the quoted precision and excludes equality at both barriers', () => {
        const over = readMarket(market('R_100'), sample(8));
        const under = readMarket(market('R_10'), sample(2));
        expect([over?.contract_type, over?.barrier, over?.score]).toEqual(['DIGITOVER', 2, 30]);
        expect([under?.contract_type, under?.barrier, under?.score]).toEqual(['DIGITUNDER', 8, 20]);
        const history = sample(0);
        history.prices.fill(100.01, 0, 800);
        history.prices.fill(100.09, 800);
        expect(readMarket(market('R_100'), history)?.score).toBe(-50);
    });

    it('rejects short, stale, invalid or duplicated observations', () => {
        const history = sample(7);
        const read = () => readMarket(market('R_10'), history);
        history.prices[1] = NaN;
        expect(read()).toBe(null);
        history.prices[1] = 122;
        history.times = history.times.map(t => t - 80);
        expect(read()).toBe(null);
        history.times = sample(7).times;
        history.times[15] = history.times[14];
        expect(read()).toBe(null);
        history.prices.pop();
        expect(read()).toBe(null);
    });

    it('reports failed markets, selects the strongest valid reading and never forces a signal', async () => {
        const feed = { getTickHistory: async (symbol: string) => {
            if (symbol === 'R_10') throw new Error('timeout');
            const history = sample(symbol === 'R_100' ? 9 : 1);
            if (symbol === 'R_25') history.prices = history.prices.map((_, i) => 100 + (i % 10) / 100);
            return history;
        } };
        const progress: number[] = [];
        const scan = (...names: string[]) => scanDigits(feed, names.map(market), new AbortController().signal,
            update => progress.push(update.skipped));
        expect((await scan('R_100', 'R_50', 'R_10'))?.symbol).toBe('R_100');
        expect(progress[2]).toBe(1);
        expect(await scan('R_25')).toBe(null);
        expect(await scan('R_10')).toBe(null);
    });

    it('returns the first qualifying reply without waiting for slower or stronger markets', async () => {
        const replies = new Map<string, (value: ReturnType<typeof sample>) => void>();
        const feed = {
            getTickHistory: (symbol: string) =>
                new Promise<ReturnType<typeof sample>>(resolve => replies.set(symbol, resolve)),
        };
        const reports: string[] = [];
        const result = scanDigits(
            feed,
            ['R_10', 'R_25', 'R_50', 'R_75'].map(market),
            new AbortController().signal,
            update => reports.push(update.market),
            'first'
        );
        replies.get('R_25')!(sample(1));
        const pick = await result;
        expect([pick?.symbol, pick?.contract_type, pick?.barrier]).toEqual(['R_25', 'DIGITUNDER', 8]);
        replies.get('R_10')!(sample(9));
        replies.get('R_50')!(sample(8));
        await Promise.resolve();
        await Promise.resolve();
        expect(reports).toEqual(['R_25']);
        expect(replies.size).toBe(3);
    });

    it('skips neutral, stale and failed samples during automatic entry', async () => {
        const feed = { getTickHistory: async (symbol: string) => {
            const history = sample(9);
            if (symbol === 'R_10') history.times = history.times.map(t => t - 60);
            if (symbol === 'R_25') history.prices = history.prices.map((_, i) => 100 + (i % 10) / 100);
            if (symbol === 'R_50') throw new Error('timeout');
            return history;
        } };
        const scan = (...names: string[]) =>
            scanDigits(feed, names.map(market), new AbortController().signal, () => {}, 'first');
        expect(await scan('R_10', 'R_25', 'R_50')).toBe(null);
        expect((await scan('R_10', 'R_25', 'R_75'))?.symbol).toBe('R_75');
    });

    it('does not accept a matching reply after cancellation', async () => {
        const controller = new AbortController();
        const result = scanDigits(
            { getTickHistory: async () => sample(9) },
            [market('R_100')],
            controller.signal,
            () => {},
            'first'
        );
        controller.abort();
        expect(await result).toBe(null);
    });

    it('ignores in-flight history and sends no more requests after Stop', async () => {
        const controller = new AbortController();
        let requests = 0;
        let reports = 0;
        const feed = { getTickHistory: async () => { requests++; return sample(9); } };
        const result = scanDigits(feed, ['R_10', 'R_25', 'R_50', 'R_75'].map(market), controller.signal, () => reports++);
        controller.abort();
        expect(await result).toBe(null);
        expect([requests, reports]).toEqual([3, 0]);
    });
});

describe('Bulk session result', () => {
    it('waits for confirmed buys and each final result, ignoring foreign, duplicate and invalid events', () => {
        const batch = createScannerBatch('demo', 'USD', 3);
        const sold = { is_sold: 1, contract_id: 20, profit: '0.17', accountID: 'demo', currency: 'USD' };
        batch.add(20);
        batch.settle(sold);
        batch.settle(sold);
        expect(batch.summary()).toBe(null);
        batch.add(21);
        batch.finish(2);
        const next = { ...sold, contract_id: 21 };
        batch.settle({ ...next, is_sold: 0 });
        batch.settle({ ...next, accountID: 'other' });
        batch.settle({ ...next, currency: 'EUR' });
        batch.settle({ ...next, profit: null });
        batch.settle({ ...next, contract_id: 42 });
        expect(batch.summary()).toBe(null);
        batch.settle({ ...next, profit: -0.5 });
        const summary = batch.summary();
        expect([summary?.requested, summary?.trades, summary?.won, summary?.lost, summary?.profit.toFixed(2)])
            .toEqual([3, 2, 1, 1, '-0.33']);
    });

    it('never shows an empty purchase as a completed session', () => {
        const batch = createScannerBatch('demo', 'USD', 1);
        batch.finish(0);
        expect(batch.summary()).toBe(null);
    });
});
