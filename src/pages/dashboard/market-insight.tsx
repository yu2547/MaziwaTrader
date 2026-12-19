import { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import { DBOT_TABS } from '@/constants/bot-contents';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import { useStore } from '@/hooks/useStore';
import { TCandle } from '@/utils/market-data/public-market-feed';
import { localize } from '@deriv-com/translations';

const SYMBOL = 'R_100';
const CANDLE_SECONDS = 5;
const CANDLE_COUNT = 24;
const TICK_LIMIT = 180;
type TPricePoint = { epoch: number; quote: number };

/** Real five-second OHLC candles, not a random decorative price animation.
 * Merge history and the subscription by epoch so the initial tick is not
 * counted twice, including when history arrives after the live feed.
 */
const makeCandles = (history: TPricePoint[], live: TPricePoint[]): TCandle[] => {
    const unique = new Map<number, number>();
    [...history, ...live].forEach(({ epoch, quote }) => unique.set(epoch, quote));
    const points = [...unique.entries()].sort(([a], [b]) => a - b).slice(-TICK_LIMIT);
    const candles: TCandle[] = [];
    points.forEach(([time, quote]) => {
        const epoch = Math.floor(time / CANDLE_SECONDS) * CANDLE_SECONDS;
        const last = candles[candles.length - 1];
        if (last?.epoch === epoch) {
            last.high = Math.max(last.high, quote);
            last.low = Math.min(last.low, quote);
            last.close = quote;
        } else {
            candles.push({ epoch, open: quote, high: quote, low: quote, close: quote });
        }
    });
    return candles.slice(-CANDLE_COUNT);
};

const MarketInsight = observer(() => {
    const { dashboard } = useStore();
    const { pathname } = useLocation();
    const { feed, isConnected } = usePublicMarketFeed();
    const active = pathname === '/' && dashboard.active_tab === DBOT_TABS.DASHBOARD;
    const [history, setHistory] = useState<TPricePoint[]>([]);
    const [live, setLive] = useState<TPricePoint[]>([]);

    useEffect(() => {
        setHistory([]);
        setLive([]);
        if (!active || !isConnected) return undefined;
        let disposed = false;
        // Keep the shared market-data connection and render a real tick
        // every time one arrives. Five-second buckets roll more visibly
        // than minute candles while retaining genuine OHLC values.
        feed.getTickHistory(SYMBOL, TICK_LIMIT).then(({ prices, times }) => {
            if (disposed) return;
            setHistory(prices.flatMap((quote, i) => {
                const epoch = times[i];
                return Number.isFinite(epoch) && Number.isFinite(quote) ? [{ epoch, quote }] : [];
            }));
        }).catch(() => { /* The subscription can populate the chart on its own. */ });
        const unsubscribe = feed.subscribeTicks(SYMBOL, tick => {
            if (disposed || tick.symbol !== SYMBOL || !Number.isFinite(tick.quote) || !Number.isFinite(tick.epoch)) return;
            setLive(previous => {
                const last = previous[previous.length - 1];
                if (last && tick.epoch < last.epoch) return previous;
                const point = { epoch: tick.epoch, quote: tick.quote };
                if (last?.epoch === tick.epoch) return [...previous.slice(0, -1), point];
                return [...previous, point].slice(-TICK_LIMIT);
            });
        });
        return () => { disposed = true; unsubscribe(); };
    }, [active, feed, isConnected]);

    const candles = useMemo(() => makeCandles(history, live), [history, live]);
    const first = candles[0]?.open;
    const latest = candles[candles.length - 1]?.close;
    const change = first && latest != null ? (latest - first) / first * 100 : null;
    const low = candles.length ? Math.min(...candles.map(c => c.low)) : 0;
    const high = candles.length ? Math.max(...candles.map(c => c.high)) : 1;
    const y = (price: number) => high === low ? 60 : 106 - (price - low) / (high - low) * 92;
    const has_live_price = active && isConnected && live.length > 0 && latest !== undefined;
    // The readout occupies at most 55% of the chart width. Use the extra
    // vertical space only when every wick above it clears the readout.
    const canExtend = candles.length > 0 &&
        candles.slice(-Math.ceil(CANDLE_COUNT * 0.55)).every(candle => y(candle.low) <= 72);

    return (
        <div className='mw-market-insight'>
            <div className='mw-market-insight__chart' aria-label={localize('Volatility 100 Index, five-second candles')}>
                <div className={'mw-market-insight__plot' + (canExtend ? ' mw-market-insight__plot--deep' : '')}>
                    {has_live_price && latest !== undefined && (
                        <span
                            aria-hidden='true'
                            className='mw-market-insight__price-line'
                            style={{ top: (y(latest) / 120) * 100 + '%' }}
                        >
                            <span className='mw-market-insight__price-dot' />
                        </span>
                    )}
                    <svg viewBox='0 0 400 120' preserveAspectRatio='none' role='img' aria-label={localize('Live candlestick chart')}>
                        {candles.map((candle, i) => {
                            const color = candle.close >= candle.open ? '#17e59c' : '#ff6268';
                            const x = (CANDLE_COUNT - candles.length + i) * 16 + 8;
                            const newest = i === candles.length - 1;
                            return (
                                <g
                                    key={candle.epoch}
                                    className={'mw-market-insight__candle' + (newest ? ' mw-market-insight__candle--latest' : '')}
                                    style={{ transform: 'translateX(' + x + 'px)' }}
                                >
                                    <rect x='-0.65' y={y(candle.high)} width='1.3'
                                        height={Math.max(1, y(candle.low) - y(candle.high))} fill={color} />
                                    <rect x='-4.5' y={Math.min(y(candle.open), y(candle.close))} width='9'
                                        height={Math.max(1.8, Math.abs(y(candle.open) - y(candle.close)))} rx='0.4' fill={color} />
                                </g>
                            );
                        })}
                    </svg>
                </div>
            </div>
            <div className='mw-market-insight__copy'>
                <strong>↗ {localize('Market Insight')}</strong>
                <span>{localize('Volatility 100 Index · 5s candles')}</span>
                <p>
                    {isConnected && change !== null ? (
                        <>
                            {localize('Observed price change')}{' '}
                            <b dir='ltr' className={change < 0 ? 'is-negative' : undefined}>
                                {change >= 0 ? '+' : ''}{change.toFixed(2)}%
                            </b>
                        </>
                    ) : localize('Waiting for market data…')}
                </p>
                <small>{live.length && isConnected ? localize('Live prices · Manage your risk') : localize('Connecting to market feed')}</small>
            </div>
        </div>
    );
});

export default MarketInsight;
