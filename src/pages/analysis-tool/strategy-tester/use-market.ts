import { useEffect, useState } from 'react';
import type { public_market_feed } from '@/utils/market-data/public-market-feed';
import { analyse, asDigit, HISTORY_SIZE, seedHistory, TReport, TTickDigit } from './model';

type TMarket = { report: TReport | null; state: 'loading' | 'waiting' | 'live' | 'stale' | 'error'; count: number };
const loading: TMarket = { report: null, state: 'loading', count: 0 };

/** One independent history request per index, using the existing public socket. */
export default function useMarket(symbol: string, feed: typeof public_market_feed, connected: boolean) {
    const [market, setMarket] = useState<TMarket>(loading);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!connected) return;
        let active = true;
        let seeded = false;
        let ticks: TTickDigit[] = [];
        let timer: ReturnType<typeof setTimeout>;
        setMarket(loading);

        const publish = (live: boolean) => {
            setMarket({ report: analyse(ticks), state: live ? 'live' : 'waiting', count: ticks.length });
            clearTimeout(timer);
            timer = setTimeout(() => {
                if (active) setMarket(last => ({ ...last, state: 'stale' }));
            }, 10000);
        };

        const unsubscribe = feed.subscribeTicks(symbol, quote => {
            if (!active || quote.symbol !== symbol) return;
            const tick = asDigit(quote.epoch, quote.quote, quote.pip_size);
            if (!tick) return;
            const last = ticks[ticks.length - 1];
            if (last && tick.epoch < last.epoch) return;
            if (last && tick.epoch === last.epoch) ticks[ticks.length - 1] = tick;
            else ticks.push(tick);
            if (ticks.length > HISTORY_SIZE) ticks.shift();
            if (seeded) publish(true);
        });

        feed.getTickHistory(symbol, HISTORY_SIZE)
            .then(history => {
                if (!active) return;
                const lastLive = ticks[ticks.length - 1];
                ticks = seedHistory(history, ticks);
                seeded = true;
                publish(lastLive?.epoch === ticks[ticks.length - 1].epoch);
            })
            .catch(() => {
                if (!active) return;
                setMarket({ ...loading, state: 'error' });
            });

        return () => {
            active = false;
            clearTimeout(timer);
            unsubscribe();
        };
    }, [symbol, feed, connected, attempt]);

    return { ...(connected ? market : loading), retry: () => setAttempt(n => n + 1) };
}

export type TMarketData = ReturnType<typeof useMarket>;
