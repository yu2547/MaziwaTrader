import { useEffect, useState } from 'react';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import { getLastDigit, toDecimalPlaces } from '@/utils/market-data/last-digit';
import { TActiveSymbol } from '@/utils/market-data/public-market-feed';
import {
    DASHBOARD_MARKETS,
    rankDashboardSignals,
    SIGNAL_DEPTH,
    TDashboardReading,
    TDashboardSignal,
} from './dashboard-signals-model';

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
                    listed.find(
                        item =>
                            item.underlying_symbol === wanted.symbol ||
                            item.underlying_symbol_name === wanted.name
                    )
                ).filter(
                    (item): item is TActiveSymbol =>
                        !!item && item.exchange_is_open !== 0 && item.is_trading_suspended !== 1
                );

                let failed = DASHBOARD_MARKETS.length - available.length;
                let done = 0;

                // Every requested market receives the same full 1,000-tick scan.
                // Requests are paced so all 18 share the public socket cleanly.
                for (const item of available) {
                    if (disposed) return;
                    try {
                        const symbol = item.underlying_symbol;
                        const history = await feed.getTickHistory(symbol, SIGNAL_DEPTH);
                        if (disposed) return;

                        const precision = toDecimalPlaces(item.pip_size) ?? toDecimalPlaces(history.pip_size);
                        if (
                            precision === undefined ||
                            precision < 0 ||
                            precision > 12 ||
                            history.prices.length !== SIGNAL_DEPTH ||
                            history.times.length !== history.prices.length ||
                            !history.prices.every(Number.isFinite) ||
                            !history.times.every(Number.isFinite)
                        ) {
                            throw new Error('Incomplete history');
                        }

                        const entry: TWindow = {
                            symbol,
                            name: item.underlying_symbol_name,
                            market: item.market,
                            submarket: item.submarket,
                            prices: history.prices.slice(-SIGNAL_DEPTH),
                            digits: history.prices
                                .map(price => getLastDigit(price, precision))
                                .slice(-SIGNAL_DEPTH),
                            lastEpoch: history.times[history.times.length - 1],
                            updatedAt: 0,
                        };

                        windows.set(symbol, entry);

                        unsubscribes.push(
                            feed.subscribeTicks(symbol, tick => {
                                if (
                                    disposed ||
                                    tick.symbol !== symbol ||
                                    !Number.isFinite(tick.quote) ||
                                    !Number.isFinite(tick.epoch) ||
                                    tick.epoch <= entry.lastEpoch
                                ) {
                                    return;
                                }

                                // If the feed has a long gap, rebuild a complete
                                // 1,000-tick window before publishing that market again.
                                if (tick.epoch - entry.lastEpoch > 15) {
                                    entry.prices = [];
                                    entry.digits = [];
                                }

                                entry.lastEpoch = tick.epoch;
                                entry.updatedAt = Date.now();
                                entry.prices = [...entry.prices, tick.quote].slice(-SIGNAL_DEPTH);
                                entry.digits = [
                                    ...entry.digits,
                                    getLastDigit(tick.quote, precision),
                                ].slice(-SIGNAL_DEPTH);
                            })
                        );
                    } catch {
                        failed += 1;
                    }

                    done += 1;
                    if (!disposed) setProgress({ done, total: DASHBOARD_MARKETS.length, failed });
                    await pause(180);
                }

                if (!disposed) {
                    setStatus(windows.size ? 'ready' : 'error');
                    publish();
                }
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
