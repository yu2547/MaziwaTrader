import { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import { DBOT_TABS } from '@/constants/bot-contents';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import { useStore } from '@/hooks/useStore';
import { TCandle, TTick } from '@/utils/market-data/public-market-feed';
import { localize } from '@deriv-com/translations';

const MarketInsight = observer(() => {
    const { dashboard } = useStore();
    const { pathname } = useLocation();
    const { feed, isConnected } = usePublicMarketFeed();
    const active = pathname === '/' && dashboard.active_tab === DBOT_TABS.DASHBOARD;
    const [history, setHistory] = useState<TCandle[]>([]);
    const [tick, setTick] = useState<TTick | null>(null);
    const [live_candles, setLiveCandles] = useState<TCandle[]>([]);

    useEffect(() => {
        setHistory([]);
        setTick(null);
        setLiveCandles([]);
        if (!active || !isConnected) return undefined;
        let disposed = false;
        feed.getCandles('R_100', 60, 24).then(candles => {
            if (!disposed) setHistory(candles.filter(c => [c.epoch, c.open, c.high, c.low, c.close].every(Number.isFinite)));
        }).catch(() => { /* Keep the chart empty until a real tick arrives. */ });
        const unsubscribe = feed.subscribeTicks('R_100', next => {
            if (disposed || !Number.isFinite(next.quote) || !Number.isFinite(next.epoch)) return;
            setTick(next);
            const epoch = Math.floor(next.epoch / 60) * 60;
            setLiveCandles(previous => {
                const last = previous[previous.length - 1];
                if (last && epoch < last.epoch) return previous;
                if (last?.epoch === epoch) return [...previous.slice(0, -1), { ...last, high: Math.max(last.high, next.quote), low: Math.min(last.low, next.quote), close: next.quote }];
                return [...previous, { epoch, open: next.quote, high: next.quote, low: next.quote, close: next.quote }].slice(-24);
            });
        });
        return () => { disposed = true; unsubscribe(); };
    }, [active, feed, isConnected]);

    const candles = useMemo(() => {
        const map = new Map(history.map(c => [c.epoch, c]));
        live_candles.forEach(c => {
            const old = map.get(c.epoch);
            map.set(c.epoch, old ? { ...old, high: Math.max(old.high, c.high), low: Math.min(old.low, c.low), close: c.close } : c);
        });
        return [...map.values()].sort((a, b) => a.epoch - b.epoch).slice(-24);
    }, [history, live_candles]);
    const first = candles[0]?.open;
    const latest = candles[candles.length - 1]?.close;
    const change = first && latest != null ? (latest - first) / first * 100 : null;
    const low = candles.length ? Math.min(...candles.map(c => c.low)) : 0;
    const high = candles.length ? Math.max(...candles.map(c => c.high)) : 1;
    const y = (price: number) => 108 - (price - low) / (high - low || 1) * 94;

    return (
        <div className='mw-market-insight'>
            <div className='mw-market-insight__chart' aria-label={localize('Volatility 100 Index, one-minute candles')}>
                <svg viewBox='0 0 384 120' preserveAspectRatio='none' role='img' aria-label={localize('Live candlestick chart')}>
                    {candles.map((candle, i) => {
                        const color = candle.close >= candle.open ? '#19d3a5' : '#ff6575';
                        const x = (24 - candles.length + i) * 16 + 8;
                        return <g key={candle.epoch} stroke={color} fill={color}>
                            <line x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} strokeWidth='1.4' />
                            <rect x={x - 4} y={Math.min(y(candle.open), y(candle.close))} width='8' height={Math.max(1.8, Math.abs(y(candle.open) - y(candle.close)))} rx='0.7' />
                        </g>;
                    })}
                </svg>
            </div>
            <div className='mw-market-insight__copy'>
                <strong>↗ {localize('Market Insight')}</strong>
                <span>{localize('Volatility 100 Index · 1m candles')}</span>
                <p>{isConnected && change !== null ? localize('Observed price change: {{change}}%', { change: (change >= 0 ? '+' : '') + change.toFixed(2) }) : localize('Waiting for market data…')}</p>
                <small>{tick && isConnected ? localize('Live prices · Manage your risk') : localize('Connecting to market feed')}</small>
            </div>
        </div>
    );
});

export default MarketInsight;
