import { useEffect, useState } from 'react';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import { getLastDigit, toDecimalPlaces } from '@/utils/market-data/last-digit';
import { TActiveSymbol } from '@/utils/market-data/public-market-feed';
import { DASHBOARD_MARKETS, rankDashboardSignals, SIGNAL_DEPTH, TDashboardReading, TDashboardSignal } from './dashboard-signals-model';

type TWindow = TDashboardReading & { lastEpoch: number };

const pause = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

export const useDashboardSignals = (active: boolean) => {
    const { feed, isConnected } = usePublicMarketFeed();
    const [signals, setSignals] = useState<TDashboardSignal[]>([]);
    const [progress, setProgress] = useState({ done: 0, total: DASHBOARD_MARKETS.length, failed: 0 });
    const [status, setStatus] = useState<'connecting' | 'scanning' | 'ready' | 'error'>('connecting');

    useEffect(() => {
        setSignals([]);
        setProgress({ done: 0, total: DASHBOARD_MARKETS.length, failed: 0 });
        setStatus('connecting');
        if (!active || !isConnected) return undefined;
        let disposed = false;
        const windows = new Map<string, TWindow>();
        const unsubscribes: Array<() => void> = [];
        const publish = () => {
            if (!disposed) setSignals(rankDashboardSignals([...windows.values()], Date.now()));
        };
        const timer = window.setInterval(publish, 1000);
        const initialise = async () => {
            setStatus('scanning');
            try {
                const listed = await feed.getActiveSymbols();
                if (disposed) return;
                const available = DASHBOARD_MARKETS.map(wanted =>
                    listed.find(item => item.underlying_symbol === wanted.symbol || item.underlying_symbol_name === wanted.name)
                ).filter((item): item is TActiveSymbol => !!item && item.exchange_is_open !== 0 && item.is_trading_suspended !== 1);
                let failed = DASHBOARD_MARKETS.length - available.length;
                let done = 0;
                for (const item of available) {
                    if (disposed) return;
                    try {
                        const symbol = item.underlying_symbol;
                        const history = await feed.getTickHistory(symbol, SIGNAL_DEPTH);
                        if (disposed) return;
                        const precision = toDecimalPlaces(item.pip_size) ?? toDecimalPlaces(history.pip_size);
                        if (precision === undefined || precision < 0 || precision > 12 ||
                            history.prices.length !== SIGNAL_DEPTH || history.times.length !== history.prices.length ||
                            !history.prices.every(Number.isFinite) || !history.times.every(Number.isFinite)) throw new Error('Incomplete history');
                        const entry: TWindow = {
                            symbol, name: item.underlying_symbol_name, market: item.market, submarket: item.submarket,
                            digits: history.prices.map(price => getLastDigit(price, precision)),
                            lastEpoch: history.times[history.times.length - 1], updatedAt: 0,
                        };
                        windows.set(symbol, entry);
                        unsubscribes.push(feed.subscribeTicks(symbol, tick => {
                            if (disposed || tick.symbol !== symbol || !Number.isFinite(tick.quote) || !Number.isFinite(tick.epoch) || tick.epoch <= entry.lastEpoch) return;
                            // A gap means the rolling sample is no longer consecutive.
                            // Drop old history and let fresh ticks refill it instead of
                            // reporting a stale window as a current market signal.
                            if (tick.epoch - entry.lastEpoch > 15) entry.digits = [];
                            entry.lastEpoch = tick.epoch;
                            entry.updatedAt = Date.now();
                            entry.digits = [...entry.digits, getLastDigit(tick.quote, precision)].slice(-SIGNAL_DEPTH);
                        }));
                    } catch { failed += 1; }
                    done += 1;
                    if (!disposed) setProgress({ done, total: DASHBOARD_MARKETS.length, failed });
                    // Pace the shared public socket; never send a burst of 18 requests.
                    await pause(180);
                }
                if (!disposed) { setStatus(windows.size ? 'ready' : 'error'); publish(); }
            } catch {
                if (!disposed) setStatus('error');
            }
        };
        void initialise();
        return () => {
            disposed = true;
            window.clearInterval(timer);
            unsubscribes.forEach(unsubscribe => unsubscribe());
        };
    }, [active, feed, isConnected]);
    return { signals, progress, status, isConnected };
};
