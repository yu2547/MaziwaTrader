import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { getLastDigit, toDecimalPlaces } from '@/utils/market-data/last-digit';
import { public_market_feed, TActiveSymbol } from '@/utils/market-data/public-market-feed';
import type useManualTrade from '../bulk-trader/use-manual-trade';
import './ai-trader.scss';

type TRule = { contract_type: 'DIGITOVER' | 'DIGITUNDER'; barrier: number; label: string };
type TSample = { digit: number; epoch: number };
type TMarket = { symbol: string; name: string; ticks: TSample[]; received: number; used: number };
type TRanked = TMarket & { rate: number; sample: number; score: number; rule: TRule | null };
type TStats = { trades: number; wins: number; losses: number; profit: number };
type TSession = { account_id: string; currency: string; stake: number; tp: number | null; sl: number | null; started: number; attempts: number };
type TPending = { id: number; label: string; symbol: string; currency: string; since: number };
type TResult = { id: number; label: string; market: string; profit: number; currency: string };

const WINDOW = 120;
const MAX_TRADES = 20;
const EMPTY_STATS: TStats = { trades: 0, wins: 0, losses: 0, profit: 0 };
const FRESH_MS = 2500;

const ruleFor = (digit: number): TRule | null => {
    if (digit >= 0 && digit <= 2) {
        const barrier = digit + 1;
        return { contract_type: 'DIGITOVER', barrier, label: `Over ${barrier}` };
    }
    if (digit >= 7 && digit <= 9) {
        return { contract_type: 'DIGITUNDER', barrier: digit, label: `Under ${digit}` };
    }
    return null;
};

const rankMarket = (market: TMarket): TRanked => {
    let wins = 0;
    let sample = 0;
    for (let i = 1; i < market.ticks.length; i++) {
        const previous = market.ticks[i - 1];
        const current = market.ticks[i];
        // Only adjacent observed ticks, not gaps or duplicated timestamps.
        if (current.epoch <= previous.epoch || current.epoch - previous.epoch > 5) continue;
        const rule = ruleFor(previous.digit);
        if (!rule) continue;
        sample++;
        if (rule.contract_type === 'DIGITOVER' ? current.digit > rule.barrier : current.digit < rule.barrier) wins++;
    }
    const digit = market.ticks[market.ticks.length - 1]?.digit;
    return {
        ...market,
        rate: sample ? wins / sample : 0,
        sample,
        // Shrink small samples toward neutral for ordering only. The rate
        // displayed below is the actual fraction of historical rule hits.
        score: (wins + 5) / (sample + 10),
        rule: digit === undefined ? null : ruleFor(digit),
    };
};

const money = (value: number, currency: string) => `${value >= 0 ? '+' : '-'}${Math.abs(value).toFixed(2)} ${currency}`;
const labelFor = (symbol: string, name: string) => {
    const fast = /^1HZ(\d+)V$/.exec(symbol);
    const normal = /^R_(\d+)$/.exec(symbol);
    const jump = /^JD(\d+)$/.exec(symbol);
    if (fast) return `V${fast[1]} (1s)`;
    if (normal) return `V${normal[1]}`;
    if (jump) return `Jump ${jump[1]}`;
    return name;
};

type TProps = {
    account_id: string;
    account_kind: string;
    currency: string;
    feed: typeof public_market_feed;
    getAccountId: () => string;
    is_connected: boolean;
    manual_busy: boolean;
    onActiveChange: (active: boolean) => void;
    selected_symbol: string;
    symbols: TActiveSymbol[];
    trade: ReturnType<typeof useManualTrade>;
};

const AiTrader = ({ account_id, account_kind, currency, feed, getAccountId, is_connected, manual_busy, onActiveChange, selected_symbol, symbols, trade }: TProps) => {
    const [is_open, setIsOpen] = useState(false);
    const [is_engine_open, setIsEngineOpen] = useState(true);
    const [stake, setStake] = useState('1');
    const [take_profit, setTakeProfit] = useState('');
    const [stop_loss, setStopLoss] = useState('');
    const [running, setRunning] = useState(false);
    const [busy, setBusy] = useState(false);
    const [pending_id, setPendingId] = useState<number | null>(null);
    const [focus, setFocus] = useState('');
    const [stats, setStats] = useState<TStats>(EMPTY_STATS);
    const [results, setResults] = useState<TResult[]>([]);
    const [status, setStatus] = useState('Reading the market...');
    const [checked, setChecked] = useState(0);
    const [snapshot, setSnapshot] = useState<TRanked[]>([]);
    const [session_currency, setSessionCurrency] = useState(currency);

    const markets = useRef(new Map<string, TMarket>());
    const session = useRef<TSession | null>(null);
    const pending = useRef<TPending | null>(null);
    const requesting = useRef(false);
    const mounted = useRef(true);
    const cooldown_until = useRef(0);
    const counters = useRef<TStats>(EMPTY_STATS);
    const runtime = useRef({ account_id, getAccountId, is_connected, manual_busy, trade });
    useEffect(() => {
        runtime.current = { account_id, getAccountId, is_connected, manual_busy, trade };
    }, [account_id, getAccountId, is_connected, manual_busy, trade]);

    const stop = useCallback((message: string) => {
        session.current = null;
        if (mounted.current) {
            setRunning(false);
            setStatus(message);
        }
    }, []);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            session.current = null;
        };
    }, []);

    useEffect(() => {
        onActiveChange(running || busy || pending_id !== null);
    }, [running, busy, pending_id, onActiveChange]);

    useEffect(() => {
        const onVisibility = () => {
            if (document.hidden && session.current) stop('Stopped because the tab is no longer visible.');
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [stop]);

    useEffect(() => {
        const current = session.current;
        if (current && (!is_connected || account_id !== current.account_id || currency !== current.currency)) {
            stop('Connection or account changed. Check open positions before starting again.');
        }
    }, [account_id, currency, is_connected, stop]);

    // Discover the broker-supported synthetic markets rather than assuming
    // that every market can buy every contract. Scan both volatility speeds,
    // Jump and other derived markets where both digit contracts are offered.
    const eligible = useMemo(() => symbols.filter(item =>
        item.is_trading_suspended !== 1 && item.exchange_is_open !== 0 &&
        (item.market === 'synthetic_index' || /^(R_\d+|1HZ\d+V|JD\d+)$/.test(item.underlying_symbol))
    ).sort((a, b) => Number(b.underlying_symbol === selected_symbol) - Number(a.underlying_symbol === selected_symbol)), [symbols, selected_symbol]);

    // Do not rebuild every subscription when the user changes their manual
    // chart: the scanner's market list and the chart are independent.
    const scan_key = eligible.map(item => item.underlying_symbol).sort().join(',');
    const eligible_ref = useRef(eligible);
    useEffect(() => { eligible_ref.current = eligible; }, [eligible]);

    useEffect(() => {
        if (!is_open || !is_connected) return undefined;
        let cancelled = false;
        const releases: (() => void)[] = [];
        const book = markets.current;
        book.clear();
        setSnapshot([]);
        setChecked(0);
        const readMarkets = async () => {
            for (const item of eligible_ref.current) {
                if (cancelled) return;
                const symbol = item.underlying_symbol;
                try {
                    const offered = await feed.getContractsFor(symbol);
                    if (cancelled) return;
                    const types = new Set(offered.map(contract => contract.contract_type));
                    if (!types.has('DIGITOVER') || !types.has('DIGITUNDER')) continue;
                    const market: TMarket = { symbol, name: labelFor(symbol, item.underlying_symbol_name || symbol), ticks: [], received: 0, used: 0 };
                    const history = await feed.getTickHistory(symbol, WINDOW).catch(() => null);
                    if (cancelled) return;
                    if (history) {
                        const decimals = Math.max(0, Math.min(15, toDecimalPlaces(history.pip_size) ?? 2));
                        market.ticks = history.prices.flatMap((price, j) => Number.isFinite(price) && Number.isFinite(history.times[j])
                            ? [{ digit: getLastDigit(price, decimals), epoch: history.times[j] }]
                            : []).slice(-WINDOW);
                    }
                    book.set(symbol, market);
                    releases.push(feed.subscribeTicks(symbol, tick => {
                        if (cancelled || !Number.isFinite(tick.quote) || !Number.isFinite(tick.epoch)) return;
                        const last = market.ticks[market.ticks.length - 1];
                        if (last && tick.epoch <= last.epoch) return;
                        const decimals = Math.max(0, Math.min(15, toDecimalPlaces(tick.pip_size) ?? toDecimalPlaces(item.pip_size) ?? 2));
                        market.ticks = [...market.ticks, { digit: getLastDigit(tick.quote, decimals), epoch: tick.epoch }].slice(-WINDOW);
                        market.received = Date.now();
                    }));
                } catch {
                    // Unsupported/unavailable markets are not candidates.
                } finally {
                    if (!cancelled) setChecked(current => current + 1);
                }
                // Keep discovery serial so opening a panel does not burst
                // dozens of proposal/history requests into the broker.
                await new Promise<void>(resolve => window.setTimeout(resolve, 180));
            }
        };
        void readMarkets();
        const refresh = window.setInterval(() => {
            if (!cancelled) setSnapshot(Array.from(book.values(), rankMarket).sort((a, b) => b.score - a.score || b.sample - a.sample));
        }, 350);
        return () => {
            cancelled = true;
            window.clearInterval(refresh);
            releases.forEach(release => release());
            book.clear();
        };
    }, [feed, is_connected, is_open, scan_key]);

    // Only confirmed settlements from our own contract IDs update these
    // figures. Manual trades, bot trades and hypothetical signals never do.
    useEffect(() => {
        const onContract = (contract: Record<string, unknown>) => {
            const order = pending.current;
            if (!order || Number(contract.contract_id) !== order.id || !contract.is_sold) return;
            const profit = Number(contract.profit);
            if (!Number.isFinite(profit)) {
                stop('Settlement has no confirmed profit. Check your Deriv positions.');
                return;
            }
            pending.current = null;
            setPendingId(null);
            const previous = counters.current;
            const next = {
                trades: previous.trades + 1,
                wins: previous.wins + Number(profit > 0),
                losses: previous.losses + Number(profit < 0),
                profit: previous.profit + profit,
            };
            counters.current = next;
            setStats(next);
            setResults(current => [{ id: order.id, label: order.label, market: order.symbol, profit, currency: order.currency }, ...current].slice(0, 8));
            cooldown_until.current = Date.now() + 600;
            const active = session.current;
            if (!active) return;
            if (active.tp !== null && next.profit >= active.tp) stop('Take profit reached.');
            else if (active.sl !== null && next.profit <= -active.sl) stop('Stop loss reached.');
            else if (active.attempts >= MAX_TRADES) stop('Session trade limit reached.');
            else setStatus('Reading the market...');
        };
        globalObserver.register('bot.contract', onContract);
        return () => globalObserver.unregister('bot.contract', onContract);
    }, [stop]);

    useEffect(() => {
        const runTick = async () => {
            const order = pending.current;
            if (order && Date.now() - order.since > 30000 && session.current) {
                stop('Settlement not confirmed. Check open positions; no new orders will be sent.');
                return;
            }
            const active = session.current;
            const now = Date.now();
            const current = runtime.current;
            if (!active || requesting.current || order || current.trade.is_placing || current.trade.pending_count || current.manual_busy || now < cooldown_until.current) return;
            if (!current.is_connected || current.getAccountId() !== active.account_id || document.hidden) {
                stop('Account or connection changed. Trading stopped.');
                return;
            }
            if (active.attempts >= MAX_TRADES) {
                stop('Session trade limit reached.');
                return;
            }
            if (active.sl !== null && active.stake > active.sl + counters.current.profit + 1e-8) {
                stop('Remaining stop-loss allowance is below the next stake.');
                return;
            }
            const candidate = Array.from(markets.current.values(), rankMarket)
                .filter(item => item.rule && item.sample >= 8 && item.received > active.started && now - item.received <= FRESH_MS && item.received > item.used)
                .sort((a, b) => b.score - a.score || b.sample - a.sample)[0];
            if (!candidate?.rule) return;
            const { rule } = candidate;
            const market = markets.current.get(candidate.symbol);
            if (!market) return;
            market.used = candidate.received;
            requesting.current = true;
            active.attempts += 1;
            setBusy(true);
            setFocus(candidate.symbol);
            setStatus(`Requesting ${rule.label} on ${candidate.name}...`);
            const canBuy = () => mounted.current && session.current === active && !document.hidden &&
                runtime.current.is_connected && runtime.current.getAccountId() === active.account_id &&
                Date.now() - candidate.received <= FRESH_MS;
            try {
                const opened = await current.trade.placeTrades(
                    { contract_type: rule.contract_type, barrier: rule.barrier, duration: 1, duration_unit: 't', stake: active.stake, symbol: candidate.symbol },
                    1,
                    id => {
                        pending.current = { id, label: rule.label, symbol: candidate.name, currency: active.currency, since: Date.now() };
                        if (mounted.current) {
                            setPendingId(id);
                            setStatus(`${rule.label} • awaiting settlement`);
                        }
                    },
                    canBuy
                );
                if (mounted.current && !opened && session.current === active) {
                    stop('Purchase not confirmed or signal expired. Review the Deriv response before restarting.');
                }
            } catch {
                if (mounted.current) stop('Trading request failed. Check your Deriv positions before restarting.');
            } finally {
                requesting.current = false;
                if (mounted.current) setBusy(false);
            }
        };
        const timer = window.setInterval(() => { void runTick(); }, 250);
        return () => window.clearInterval(timer);
    }, [stop]);

    const start = () => {
        if (session.current || requesting.current || pending.current || trade.is_placing || trade.pending_count || manual_busy) return;
        const amount = Number(stake);
        const tp = take_profit.trim() ? Number(take_profit) : null;
        const sl = stop_loss.trim() ? Number(stop_loss) : null;
        if (!is_connected || !account_id || getAccountId() !== account_id || !/^(demo|real)$/i.test(account_kind)) {
            setStatus('Select a connected Deriv demo or real account first.');
            return;
        }
        if (!Number.isFinite(amount) || amount <= 0 || (tp !== null && (!Number.isFinite(tp) || tp <= 0)) ||
            (sl !== null && (!Number.isFinite(sl) || sl < amount))) {
            setStatus('Enter a positive stake and valid limits. Stop loss must cover at least one stake.');
            return;
        }
        if (!snapshot.some(item => item.sample >= 8 && Date.now() - item.received <= FRESH_MS)) {
            setStatus('Waiting for enough live ticks from supported markets.');
            return;
        }
        if (account_kind.toLowerCase() === 'real' && !window.confirm(
            `Start automated real-money Deriv trades? Stake: ${amount} ${currency} per contract. Maximum ${MAX_TRADES} orders per session. You can lose the entire stake on each order. ${sl === null ? 'Stop loss is OFF.' : 'Session stop loss: ' + sl + ' ' + currency + '.'}`
        )) return;
        counters.current = { ...EMPTY_STATS };
        setStats({ ...EMPTY_STATS });
        setResults([]);
        setSessionCurrency(currency);
        setIsEngineOpen(true);
        session.current = { account_id, currency, stake: amount, tp, sl, started: Date.now(), attempts: 0 };
        setRunning(true);
        setStatus('Waiting for a fresh entry signal...');
    };

    const toggle = () => {
        if (is_open) {
            stop('Stopped by user. Any confirmed open contract will settle normally.');
            setIsOpen(false);
        } else {
            setIsOpen(true);
            setIsEngineOpen(true);
            setStatus('Reading the market...');
        }
    };

    const now = Date.now();
    const live = snapshot.filter(item => item.received > 0 && now - item.received <= FRESH_MS);
    const best = live.find(item => item.sample >= 8 && item.rule) ?? live.find(item => item.sample >= 8);
    const active_market = snapshot.find(item => item.symbol === focus && (busy || pending_id !== null))
        ?? best ?? snapshot.find(item => item.symbol === selected_symbol) ?? snapshot[0];
    const digits = active_market?.ticks.slice(-30).map(item => item.digit) ?? [];
    const last = digits[digits.length - 1];
    const counts = Array.from({ length: 10 }, (_, digit) => digits.filter(value => value === digit).length);
    const max_count = Math.max(1, ...counts);
    const rule = active_market?.rule;
    const is_locked = running || busy || pending_id !== null;
    const rate = stats.trades ? Math.round(stats.wins / stats.trades * 100) : 0;

    return (
        <div className='mw-ai-trader'>
            <button type='button' className='mw-ai-trader__toggle' aria-expanded={is_open} onClick={toggle}>
                <span aria-hidden='true'>✦</span> AI {running && <small>LIVE</small>}
            </button>
            {is_open && (
                <div className='mw-ai-trader__dock'>
                    <section className='mw-ai-trader__controls' aria-label='AI Trader'>
                        <header><b>✦ AI Trader</b><small>{account_kind ? account_kind.charAt(0).toUpperCase() + account_kind.slice(1) : 'Guest'}</small></header>
                        <div className='mw-ai-trader__fields'>
                            <label>Stake<input aria-label='AI stake' inputMode='decimal' type='number' min='0.01' step='0.01' value={stake} disabled={is_locked} onChange={e => setStake(e.target.value)} /></label>
                            <label>Take profit<input aria-label='AI session take profit' inputMode='decimal' type='number' min='0' step='0.01' value={take_profit} placeholder='OFF' disabled={is_locked} onChange={e => setTakeProfit(e.target.value)} /></label>
                            <label>Stop loss<input aria-label='AI session stop loss' inputMode='decimal' type='number' min='0' step='0.01' value={stop_loss} placeholder='OFF' disabled={is_locked} onChange={e => setStopLoss(e.target.value)} /></label>
                        </div>
                        <button type='button' className='mw-ai-trader__find' onClick={() => {
                            setIsEngineOpen(true);
                            if (!is_locked) setStatus(best ? `Leading market: ${best.name}` : 'Reading live market data...');
                        }}>⌕ Find best market</button>
                        <button type='button' className={`mw-ai-trader__start${running ? ' mw-ai-trader__start--stop' : ''}`} disabled={!running && (busy || pending_id !== null)} onClick={() => running ? stop('Stopped by user. No new trades will be sent.') : start()}>
                            {running ? '■ Stop AI' : busy || pending_id !== null ? 'Awaiting confirmation...' : '▶ Start AI'}
                        </button>
                        <p className='mw-ai-trader__risk'>1 tick per order · max {MAX_TRADES} orders/session · capital at risk</p>
                    </section>
                    {is_engine_open && (
                        <section className='mw-ai-trader__engine' aria-label='AI Engine'>
                            <header><b><i className={running ? 'mw-ai-trader__dot--live' : ''} /> AI Engine</b><small>{running ? 'LIVE' : 'IDLE'}</small><button type='button' aria-label='Close AI Engine' onClick={() => setIsEngineOpen(false)}>×</button></header>
                            <div className='mw-ai-trader__beam' />
                            <p className='mw-ai-trader__caption'>Last digits {active_market ? '· ' + active_market.name : ''}</p>
                            <div className='mw-ai-trader__digits'>
                                {digits.slice(-10).map((digit, j) => (
                                    // eslint-disable-next-line react/no-array-index-key
                                    <span key={j} className={j === Math.min(9, digits.length - 1) ? 'mw-ai-trader__digit--last' : ''}>{digit}</span>
                                ))}
                            </div>
                            <p className='mw-ai-trader__caption'>Digit frequency (last {digits.length} ticks)</p>
                            <div className='mw-ai-trader__histogram'>
                                {counts.map((count, digit) => <div key={digit}><i style={{ height: `${count ? Math.max(5, count / max_count * 100) : 0}%` }} className={digit === last ? 'mw-ai-trader__bar--last' : ''} /><span>{digit}</span></div>)}
                            </div>
                            <div className='mw-ai-trader__signal'>
                                <b>{rule ? rule.label : 'Waiting'}</b>
                                <p>{rule ? `Last digit ${last}. ${rule.label} wins if the next digit is ${rule.contract_type === 'DIGITOVER' ? (rule.barrier + 1) + '–9' : '0–' + (rule.barrier - 1)}. Historical rule hits are not predictions.` : 'Watching for a low (0–2) or high (7–9) digit.'}</p>
                            </div>
                            <p className='mw-ai-trader__status' role='status'>{status}</p>
                            {!running && trade.error_message && status.startsWith('Purchase') && <p className='mw-ai-trader__status'>{trade.error_message}</p>}
                            <div className='mw-ai-trader__stats'>
                                <div>Trades<b>{stats.trades}</b></div><div>Wins<b className='mw-ai-trader__win'>{stats.wins}</b></div><div>Losses<b className='mw-ai-trader__loss'>{stats.losses}</b></div><div>Rate<b>{rate}%</b></div>
                            </div>
                            <div className='mw-ai-trader__pl'>Session P/L {money(stats.profit, session_currency)}</div>
                            <p className='mw-ai-trader__caption'>Supported markets · rule hit rate</p>
                            <p className='mw-ai-trader__progress'>{live.length} live · {checked}/{eligible.length} checked</p>
                            <div className='mw-ai-trader__markets'>
                                {snapshot.map(item => <div key={item.symbol} className={item.symbol === active_market?.symbol ? 'mw-ai-trader__market--active' : ''}>
                                    <b title={item.symbol}>{item.name}</b><span>{item.ticks[item.ticks.length - 1]?.digit ?? '–'}</span><i><em style={{ width: `${item.rate * 100}%` }} /></i><span title={`${item.sample} observed signals`}>{item.sample ? Math.round(item.rate * 100) + '%' : '–'}<small>{item.sample} obs.</small></span>
                                </div>)}
                            </div>
                            {results.length > 0 && <div className='mw-ai-trader__results'>{results.map(result => <div key={result.id} className={result.profit >= 0 ? 'mw-ai-trader__win' : 'mw-ai-trader__loss'}><span>{result.profit > 0 ? '✓' : result.profit < 0 ? '×' : '–'} {result.label} · {result.market}</span><b>{money(result.profit, result.currency)}</b></div>)}</div>}
                        </section>
                    )}
                </div>
            )}
        </div>
    );
};

export default AiTrader;
