import { useEffect, useRef, useState } from 'react';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import { toDecimalPlaces } from '@/utils/market-data/last-digit';
import { HISTORY_SIZE, mergeHistory } from '../bulk-trader/bulk-reading';
import { type Card, DEFAULT_MARKETS, isVolatility, marketName, type Reading, type Tick } from './cards';
import { isFresh } from './sessions';

type Market = { symbol: string; name: string };
export type Stream = Reading & { live: boolean };
type Streams = Record<string, Stream | undefined>;

// One subscription per distinct market. A late history reply can populate the
// chart but only an actual new tick may trigger the session engine.
export default function useMarkets(cards: Card[], onTick: (tick: Tick) => void, stale: (symbol: string) => void) {
    const { feed, isConnected } = usePublicMarketFeed();
    const [markets, setMarkets] = useState<Market[]>(() => DEFAULT_MARKETS.map(symbol => ({ symbol, name: marketName(symbol) })));
    const [streams, setStreams] = useState<Streams>({});
    const wanted = [...new Set(cards.filter(c => c.visible).map(c => c.symbol))].sort().join(',');
    const listeners = useRef(new Map<string, () => void>());

    useEffect(() => {
        if (!isConnected) return;
        let closed = false;
        feed.getActiveSymbols().then(list => {
            if (closed) return;
            const open = list.filter(s => isVolatility(s.underlying_symbol) &&
                s.exchange_is_open !== 0 && s.is_trading_suspended !== 1);
            if (open.length) setMarkets(open.map(s => ({
                symbol: s.underlying_symbol, name: s.underlying_symbol_name || marketName(s.underlying_symbol),
            })));
        }).catch(() => { /* The built-in volatility list stays available. */ });
        return () => { closed = true; };
    }, [feed, isConnected]);

    useEffect(() => {
        const active = listeners.current;
        return () => {
            active.forEach(stop => stop());
            active.clear();
        };
    }, [feed, isConnected]);

    useEffect(() => {
        if (!isConnected) {
            setStreams({});
            return;
        }
        const active = listeners.current;
        const selected = new Set(wanted.split(',').filter(Boolean));
        active.forEach((stop, symbol) => {
            if (selected.has(symbol)) return;
            stop();
            active.delete(symbol);
        });
        setStreams(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => active.has(key))));

        for (const symbol of selected) {
            if (active.has(symbol)) continue;
            let closed = false;
            let reading: Stream = { quotes: [], decimals: 0, live: false };
            let acceptHistory = true;
            let timer: ReturnType<typeof setTimeout>;
            const publish = (next: Stream) => {
                reading = next;
                setStreams(prev => ({ ...prev, [symbol]: next }));
            };
            const expire = () => {
                if (closed) return;
                acceptHistory = false;
                publish({ ...reading, quotes: [], live: false });
                stale(symbol);
            };
            timer = setTimeout(expire, 8000);
            const unsubscribe = feed.subscribeTicks(symbol, tick => {
                const decimals = toDecimalPlaces(tick.pip_size);
                const { quote, epoch } = tick;
                const last = reading.quotes[reading.quotes.length - 1];
                if (closed || tick.symbol !== symbol || !Number.isFinite(quote) || decimals === undefined ||
                    !Number.isInteger(decimals) || decimals > 12 || (last && epoch <= last.epoch) || !isFresh(epoch, Date.now())) return;
                clearTimeout(timer);
                if (last && (epoch - last.epoch > 8 || reading.decimals !== decimals)) expire();
                timer = setTimeout(expire, 8000);
                const quotes = [...reading.quotes, { quote, epoch }].slice(-HISTORY_SIZE);
                publish({ quotes, decimals, live: true });
                onTick({ quotes, decimals, symbol, epoch });
            });
            active.set(symbol, () => {
                closed = true;
                clearTimeout(timer);
                unsubscribe();
            });
            feed.getTickHistory(symbol, HISTORY_SIZE).then(({ prices, times, pip_size }) => {
                const decimals = toDecimalPlaces(pip_size);
                if (closed || !acceptHistory || !prices.length || times.length !== prices.length || decimals === undefined ||
                    !Number.isInteger(decimals) || decimals > 12 || !prices.every(Number.isFinite) ||
                    !times.every((n, i) => Number.isSafeInteger(n) && (!i || n > times[i - 1]))) return;
                const first = reading.quotes[0];
                const cut = first ? times.findIndex(n => n >= first.epoch) : -1;
                const end = cut < 0 ? times.length : cut;
                if (!end || (first && (reading.decimals !== decimals || first.epoch - times[end - 1] > 8)) ||
                    (!first && !isFresh(times[end - 1], Date.now()))) return;
                let from = end - 1;
                while (from > 0 && times[from] - times[from - 1] <= 8) from--;
                const quotes = mergeHistory(prices.slice(from, end), times.slice(from, end), reading.quotes);
                publish({ ...reading, quotes, decimals: first ? reading.decimals : decimals });
            }).catch(() => { /* Continue collecting live ticks. */ });
        }
    }, [feed, isConnected, wanted, onTick, stale]);

    return { streams, isConnected, markets };
}
