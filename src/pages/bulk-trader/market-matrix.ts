import { getLastDigit, toDecimalPlaces } from '@/utils/market-data/last-digit';
import type { public_market_feed, TActiveSymbol } from '@/utils/market-data/public-market-feed';

const SAMPLE = 1000;
const RECENT = 200;
export const RESULT_TTL_MS = 30000;
const RULES = [
    { label: 'Over 2', contract_type: 'DIGITOVER', barrier: 2, baseline: 70 },
    { label: 'Under 8', contract_type: 'DIGITUNDER', barrier: 8, baseline: 80 },
] as const;

export type TPick = (typeof RULES)[number] & {
    symbol: string;
    name: string;
    full: number;
    recent: number;
    score: number;
    epoch: number;
};

type THistory = Awaited<ReturnType<typeof public_market_feed.getTickHistory>>;

export const scanMarkets = (symbols: TActiveSymbol[]) =>
    symbols.filter(
        item =>
            item.is_trading_suspended !== 1 &&
            item.exchange_is_open !== 0 &&
            /^(?:1HZ(?:10|15|25|30|50|75|90|100)V|R_(?:10|25|50|75|100))$/.test(item.underlying_symbol)
    );

export const isFresh = (epoch: number) => {
    const age = Date.now() - epoch * 1000;
    return age >= -5000 && age < RESULT_TTL_MS;
};

// Compare the excess over each rule's uniform digit share in percentage
// points. Use the weaker window so a short spike alone cannot win the scan.
// These are observations, never payout estimates or predicted probabilities.
export function readMarket(market: TActiveSymbol, { prices, times, pip_size }: THistory): TPick | null {
    const precision = toDecimalPlaces(pip_size) ?? toDecimalPlaces(market.pip_size);
    const epoch = times[times.length - 1];
    if (
        prices.length !== SAMPLE ||
        times.length !== SAMPLE ||
        !isFresh(epoch) ||
        precision === undefined ||
        precision > 100 ||
        prices.some(
            (price, i) => !Number.isFinite(price) || !Number.isFinite(times[i]) || (i > 0 && times[i] <= times[i - 1])
        )
    ) {
        return null;
    }

    const digits = prices.map(price => getLastDigit(price, precision));
    const readings = RULES.map(rule => {
        const matches = (digit: number) => (rule.barrier === 2 ? digit > 2 : digit < 8);
        const full = (digits.filter(matches).length * 100) / SAMPLE;
        const recent = (digits.slice(-RECENT).filter(matches).length * 100) / RECENT;
        return {
            ...rule,
            symbol: market.underlying_symbol,
            name: market.underlying_symbol_name,
            epoch,
            full,
            recent,
            score: Math.min(full, recent) - rule.baseline,
        };
    });
    return readings[0].score >= readings[1].score ? readings[0] : readings[1];
}

export type TProgress = {
    market: string;
    completed: number;
    skipped: number;
    best: TPick | null;
    line: string;
};

export async function scanDigits(
    feed: Pick<typeof public_market_feed, 'getTickHistory'>,
    markets: TActiveSymbol[],
    signal: AbortSignal,
    report: (update: TProgress) => void,
    mode: 'best' | 'first' = 'best'
) {
    let next = 0;
    let completed = 0;
    let skipped = 0;
    let matched = false;
    const readings: TPick[] = [];

    const best = () => readings.find(item => item.score > 0 && isFresh(item.epoch)) ?? null;

    // Keep at most three requests in flight. The feed owns the socket timeout.
    // A stopped scan must ignore late replies and never queue another request.
    const worker = async (accept?: (pick: TPick) => void) => {
        while (!signal.aborted && !matched && next < markets.length) {
            const market = markets[next++];
            const history = await feed.getTickHistory(market.underlying_symbol, SAMPLE).catch(() => null);
            if (signal.aborted || matched) return;
            const pick = history && readMarket(market, history);
            if (pick) readings.push(pick);
            else skipped++;
            const name = market.underlying_symbol_name;
            readings.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
            const candidate = best();
            report({
                market: name,
                completed: ++completed,
                skipped,
                best: candidate,
                line: pick ? `[INFO] Sampled ${name} (1,000 digits)` : `[WARNING] Skipped ${name} · data unavailable or stale`,
            });
            if (signal.aborted) return;
            if (accept && candidate) {
                matched = true;
                accept(candidate);
                return;
            }
            // Pace requests to the shared feed and keep the terminal readable.
            if (next < markets.length) await new Promise(resolve => setTimeout(resolve, 350));
        }
    };

    const run = (accept?: (pick: TPick) => void) =>
        Promise.all(Array.from({ length: Math.min(3, markets.length) }, () => worker(accept)));

    if (mode === 'first') {
        // Resolve on the first qualifying response. Outstanding history reads
        // cannot be cancelled, but cannot report or start more work once matched.
        return new Promise<TPick | null>((resolve, reject) => {
            run(resolve).then(() => resolve(null), reject);
        });
    }
    await run();
    return signal.aborted ? null : best();
}
