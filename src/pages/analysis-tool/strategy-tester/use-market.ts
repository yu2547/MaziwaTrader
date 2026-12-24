import { useEffect, useState } from 'react';
import type { public_market_feed } from '@/utils/market-data/public-market-feed';
import {
    analyse,
    asDigit,
    DEFAULT_MARKETS,
    HISTORY_SIZE,
    seedHistory,
    TReport,
    TTickDigit,
    TVolatilityMarket,
    volatilityMarkets,
} from './model';

type TFeed = typeof public_market_feed;
export type TMarketData = {
    report: TReport | null;
    state: 'loading' | 'waiting' | 'live' | 'stale' | 'error';
    count: number;
    matchTick?: { epoch: number; validUntil: number };
    retry?: () => void;
};
const loading: TMarketData = { report: null, state: 'loading', count: 0 };
const MAX_HISTORY_REQUESTS = 3;

function watchMarket(
    { underlying_symbol: symbol, seconds }: TVolatilityMarket,
    feed: TFeed,
    update: (data: TMarketData) => void
) {
    let active = true;
    let seeded = false;
    let ticks: TTickDigit[] = [];
    let timer: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let liveEpoch = 0;
    let validUntil = 0;

    const publish = (live: boolean) => {
        const report = analyse(ticks, seconds);
        const remaining = validUntil - performance.now();
        const fresh = live && (!report?.match || remaining > 0);
        update({
            report,
            state: fresh ? 'live' : 'waiting',
            count: ticks.length,
            matchTick: fresh && report?.match ? { epoch: liveEpoch, validUntil } : undefined,
        });
        clearTimeout(expiry);
        // A match applies to the next tick only. Never keep an entry visible
        // for the full feed timeout when that tick is delayed or missing.
        if (fresh && report?.match) {
            expiry = setTimeout(() => {
                if (active) update({ report, state: 'waiting', count: ticks.length });
            }, remaining);
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (active) update({ ...loading, state: 'stale' });
        }, 10000);
    };

    const unsubscribe = feed.subscribeTicks(symbol, quote => {
        if (!active || quote.symbol !== symbol) return;
        const tick = asDigit(quote.epoch, quote.quote, quote.pip_size);
        if (!tick) return;
        const last = ticks[ticks.length - 1];
        if (last && tick.epoch < last.epoch) return;
        if (tick.epoch !== liveEpoch) {
            liveEpoch = tick.epoch;
            validUntil = performance.now() + seconds * 1000;
        }
        if (last && tick.epoch === last.epoch) ticks[ticks.length - 1] = tick;
        else ticks.push(tick);
        if (ticks.length > HISTORY_SIZE) ticks.shift();
        if (seeded) publish(true);
    });

    const ready = feed
        .getTickHistory(symbol, HISTORY_SIZE)
        .then(history => {
            if (!active) return;
            const lastLive = ticks[ticks.length - 1];
            ticks = seedHistory(history, ticks);
            seeded = true;
            publish(lastLive?.epoch === ticks[ticks.length - 1].epoch);
        })
        .catch(() => {
            if (active) update({ ...loading, state: 'error' });
        });

    return {
        ready,
        stop() {
            active = false;
            clearTimeout(timer);
            clearTimeout(expiry);
            unsubscribe();
        },
    };
}

/** Share each market's report between the picker and its comparison rows. */
export default function useMarkets(feed: TFeed, connected: boolean) {
    const [markets, setMarkets] = useState(DEFAULT_MARKETS);
    const [bySymbol, setBySymbol] = useState<Record<string, TMarketData>>({});

    useEffect(() => {
        setBySymbol({});
        if (!connected) return;
        let active = true;
        const stops = new Map<string, () => void>();

        const load = (market: TVolatilityMarket) => {
            if (!active) return;
            const symbol = market.underlying_symbol;
            const retry = () => {
                if (!active) return;
                stops.get(symbol)?.();
                setBySymbol(last => ({ ...last, [symbol]: loading }));
                void load(market);
            };
            const stream = watchMarket(market, feed, data => {
                setBySymbol(last => ({ ...last, [symbol]: { ...data, retry } }));
            });
            stops.set(symbol, stream.stop);
            return stream.ready;
        };

        const start = async () => {
            const symbols = await feed.getActiveSymbols().catch(() => []);
            if (!active) return;
            const listed = volatilityMarkets(symbols.map(item => item.underlying_symbol));
            const available = listed.length ? listed : DEFAULT_MARKETS;
            setMarkets(available);

            // Keep the initial 5,000-tick downloads bounded on the shared socket.
            // A failed history frees its slot and can be retried independently.
            const queue = [...available];
            const worker = async () => {
                while (active && queue.length) await load(queue.shift()!);
            };
            await Promise.all(Array.from({ length: MAX_HISTORY_REQUESTS }, worker));
        };
        void start();
        return () => {
            active = false;
            stops.forEach(stop => stop());
        };
    }, [feed, connected]);

    return { markets, series: markets.map(m => (connected && bySymbol[m.underlying_symbol]) || loading) };
}
