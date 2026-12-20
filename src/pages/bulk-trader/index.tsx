import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import { useStore } from '@/hooks/useStore';
import { toDecimalPlaces } from '@/utils/market-data/last-digit';
import { TActiveSymbol, TTick } from '@/utils/market-data/public-market-feed';
import { useTranslations } from '@deriv-com/translations';
import TradingConfiguration from '../analysis-tool/trading-configuration';
import { getBulkReading, HISTORY_SIZE, MAX_SAMPLE, mergeHistory, TRADE_TYPES, TTradeType } from './bulk-reading';
import DigitScanner, { SessionResult } from './digit-scanner';
import type { TPick } from './market-matrix';
import useManualTrade from './use-manual-trade';
import { useScannerBatch } from './use-scanner-batch';
import './bulk-trader.scss';

const DEFAULT_SYMBOL = '1HZ25V';
const MIN_SAMPLE = 10;

const NumberField = ({
    label,
    value,
    onChange,
    onBlur,
    min,
    max,
    step = 1,
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    onBlur?: () => void;
    min: number;
    max?: number;
    step?: number;
}) => (
    <label className='mw-bulk-trader__field'>
        <span>{label}</span>
        <input
            type='number'
            inputMode={step === 1 ? 'numeric' : 'decimal'}
            value={value}
            onChange={event => onChange(event.target.value)}
            onBlur={onBlur}
            min={min}
            max={max}
            step={step}
            required
        />
    </label>
);

const BulkTraderPage = observer(() => {
    const { feed, isConnected } = usePublicMarketFeed();
    const { oauth_session, client, run_panel } = useStore() ?? {};
    const { localize } = useTranslations();
    const trade = useManualTrade();

    const [symbols, setSymbols] = useState<TActiveSymbol[]>([]);
    const [selected_symbol, setSelectedSymbol] = useState(DEFAULT_SYMBOL);
    const [trade_type, setTradeType] = useState<TTradeType>('Over/Under');
    const [sample_input, setSampleInput] = useState(String(MAX_SAMPLE));
    const [barrier, setBarrier] = useState(2);
    const [quotes, setQuotes] = useState<Pick<TTick, 'epoch' | 'quote'>[]>([]);
    const [pip_size, setPipSize] = useState<number>();
    const [is_config_open, setIsConfigOpen] = useState(false);
    const [scanner_open, setScannerOpen] = useState(false);
    const closeConfig = useCallback(() => setIsConfigOpen(false), []);

    const [stake_input, setStakeInput] = useState('0.5');
    const [duration_input, setDurationInput] = useState('1');
    const [count_input, setCountInput] = useState('1');
    const [last_batch, setLastBatch] = useState<{ requested: number; opened: number; contract: string } | null>(null);

    useEffect(() => {
        if (!isConnected) return;
        let cancelled = false;
        feed.getActiveSymbols()
            .then(list => {
                if (cancelled) return;
                const synthetics = list.filter(item => item.market === 'synthetic_index');
                setSymbols(synthetics.length ? synthetics : list);
            })
            .catch(() => {
                // The default market is still available if the list fails.
            });
        return () => {
            cancelled = true;
        };
    }, [isConnected, feed]);

    useEffect(() => {
        setQuotes([]);
        setPipSize(undefined);
        if (!isConnected) return;
        let cancelled = false;
        const unsubscribe = feed.subscribeTicks(selected_symbol, tick => {
            if (cancelled) return;
            setPipSize(tick.pip_size);
            setQuotes(previous => {
                const latest = previous[previous.length - 1];
                if (latest && tick.epoch <= latest.epoch) return previous;
                return [...previous, { epoch: tick.epoch, quote: tick.quote }].slice(-HISTORY_SIZE);
            });
        });

        feed.getTickHistory(selected_symbol, HISTORY_SIZE)
            .then(({ prices, pip_size: precision, times }) => {
                if (cancelled || !prices.length) return;
                setPipSize(current => current ?? precision);
                setQuotes(live => mergeHistory(prices, times, live));
            })
            .catch(() => {
                // Keep collecting live prices if the history request fails.
            });

        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [isConnected, feed, selected_symbol]);

    const selected_symbol_info = symbols.find(item => item.underlying_symbol === selected_symbol);
    const decimals = toDecimalPlaces(pip_size) ?? toDecimalPlaces(selected_symbol_info?.pip_size) ?? 2;
    const last_tick = quotes[quotes.length - 1];
    const sample_size = Math.min(MAX_SAMPLE, Math.max(MIN_SAMPLE, Math.trunc(Number(sample_input) || MAX_SAMPLE)));
    const reading = useMemo(
        () => getBulkReading(quotes, decimals, sample_size, trade_type, barrier),
        [quotes, decimals, sample_size, trade_type, barrier]
    );
    const config = TRADE_TYPES[trade_type];
    const is_logged_in = Boolean(oauth_session?.is_authenticated || client?.is_logged_in);
    const duration_ticks = Number(duration_input);
    const stake = Number(stake_input);
    const trades_per_click = Number(count_input);
    const ticket_error =
        !Number.isInteger(duration_ticks) || duration_ticks < 1 || duration_ticks > 10
            ? localize('Enter a duration of 1 to 10 whole ticks.')
            : !Number.isFinite(stake) || stake < 0.35
              ? localize('Enter a stake of at least 0.35.')
              : !Number.isSafeInteger(trades_per_click) || trades_per_click < 1
                ? localize('Enter a whole number of trades greater than zero.')
                : '';
    const can_trade = is_logged_in && !trade.is_placing && !ticket_error;
    const getAccount = () => {
        if (oauth_session?.is_authenticated) {
            return { id: oauth_session.account_id, kind: oauth_session.account_type, currency: oauth_session.currency };
        }
        return {
            id: client?.is_logged_in ? client.loginid : '',
            kind: client?.is_virtual ? 'demo' : 'real',
            currency: (client?.currency as string) || '',
        };
    };
    const account = getAccount();
    const scanner = useScannerBatch(account, getAccount);

    // A buy can be confirmed after navigation. Only the current ticket
    // should be able to open the shared panel.
    const is_active = useRef(false);
    useLayoutEffect(() => {
        is_active.current = true;
        return () => {
            is_active.current = false;
        };
    }, []);

    // A "placed" trade must be backed by a confirmed Deriv buy contract ID.
    // Failed quote/buy requests never count as opened contracts.
    const placeSide = async (
        contract_type: string,
        scan?: { pick: TPick; amount: number; count: number }
    ) => {
        if (!is_logged_in || trade.is_placing || (!scan && ticket_error)) return;
        const requested = scan?.count ?? trades_per_click;
        const batch = scan && scanner.start(requested, scan.pick.epoch);
        if (scan && !batch) return;
        setLastBatch(null);
        let showed_transactions = false;
        // Use the scanner's snapshot directly. React hasn't rendered the new
        // ticket yet and the previous type may not even have a barrier.
        let opened = 0;
        try {
            opened = await trade.placeTrades(
                {
                    contract_type,
                    symbol: scan?.pick.symbol ?? selected_symbol,
                    stake: scan?.amount ?? stake,
                    duration: duration_ticks,
                    direct_buy: true,
                    ...(scan || config.barrier ? { barrier: scan?.pick.barrier ?? barrier } : {}),
                },
                requested,
                id => {
                    batch?.add(id);
                    if (!showed_transactions && is_active.current && Number.isFinite(id) && id > 0) {
                        showed_transactions = true;
                        run_panel?.openTransactions();
                    }
                },
                batch?.canBuy
            );
        } finally {
            batch?.finish(opened);
        }
        const labels: Record<string, string> = {
            DIGITEVEN: 'EVEN',
            DIGITODD: 'ODD',
            DIGITOVER: 'OVER',
            DIGITUNDER: 'UNDER',
            DIGITMATCH: 'MATCHES',
            DIGITDIFF: 'DIFFERS',
            CALL: 'RISE',
            PUT: 'FALL',
        };
        setLastBatch({ requested, opened, contract: labels[contract_type] ?? contract_type });
    };

    const applyScan = (pick: TPick, amount: number, count: number, place: boolean) => {
        setScannerOpen(false);
        setSelectedSymbol(pick.symbol);
        setTradeType('Over/Under');
        setBarrier(pick.barrier);
        setStakeInput(String(amount));
        setCountInput(String(count));
        if (place) void placeSide(pick.contract_type, { pick, amount, count });
    };

    return (
        <div className='mw-bulk-trader'>
            <div className='mw-bulk-trader__main'>
                <div className='mw-bulk-trader__row'>
                    <label className='mw-bulk-trader__field mw-bulk-trader__field--select'>
                        <span>{localize('Market')}</span>
                        <select value={selected_symbol} onChange={event => setSelectedSymbol(event.target.value)}>
                            {!selected_symbol_info && (
                                <option value={selected_symbol}>
                                    {selected_symbol === DEFAULT_SYMBOL ? 'Volatility 25 (1s) Index' : selected_symbol}
                                </option>
                            )}
                            {symbols.map(item => (
                                <option key={item.underlying_symbol} value={item.underlying_symbol}>
                                    {item.underlying_symbol_name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='mw-bulk-trader__field mw-bulk-trader__field--select'>
                        <span>{localize('Trade type')}</span>
                        <select value={trade_type} onChange={event => setTradeType(event.target.value as TTradeType)}>
                            {Object.keys(TRADE_TYPES).map(type => (
                                <option key={type} value={type}>
                                    {type}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>

                <NumberField
                    label={localize('Number of ticks')}
                    value={sample_input}
                    onChange={setSampleInput}
                    onBlur={() => setSampleInput(String(sample_size))}
                    min={MIN_SAMPLE}
                    max={MAX_SAMPLE}
                />

                <div className='mw-bulk-trader__summary'>
                    <div className='mw-bulk-trader__current-tick'>
                        <span>{localize('Current tick')}</span>
                        <strong dir='ltr'>{last_tick ? last_tick.quote.toFixed(decimals) : '—'}</strong>
                    </div>
                    <button
                        type='button'
                        className='mw-bulk-trader__scanner'
                        aria-haspopup='dialog'
                        aria-expanded={scanner_open}
                        disabled={scanner.waiting || trade.is_placing}
                        onClick={() => setScannerOpen(true)}
                    >
                        <svg
                            width='15'
                            height='15'
                            viewBox='0 0 20 20'
                            fill='none'
                            stroke='currentColor'
                            aria-hidden='true'
                        >
                            <rect x='3' y='3' width='14' height='14' rx='2' />
                            <path d='M6 7h8m-8 3h6m-6 3h4' />
                        </svg>
                        {scanner.waiting ? localize('Settling…') : localize('AI Scanner')}
                    </button>
                </div>

                <div className='mw-bulk-trader__analysis'>
                    {config.barrier && (
                        <div className='mw-bulk-trader__hint'>
                            {localize('Tap a digit below to set barrier: {{digit}}', { digit: barrier })}
                        </div>
                    )}
                    <div className='mw-bulk-trader__digits' role='group' aria-label={localize('Last digits')}>
                        {reading.percentages.map((pct, digit) => {
                            const rank = reading.leaders.indexOf(digit);
                            const current = digit === reading.current_digit;
                            const frequency = last_tick ? `${pct.toFixed(2)}%` : '—';
                            const content = (
                                <>
                                    <span className='mw-bulk-trader__circle' data-rank={rank + 1}>
                                        {digit}
                                    </span>
                                    <span className='mw-bulk-trader__frequency'>{frequency}</span>
                                    {current && <span className='mw-bulk-trader__pointer' aria-hidden='true' />}
                                </>
                            );
                            return config.barrier ? (
                                <button
                                    type='button'
                                    className='mw-bulk-trader__digit'
                                    key={digit}
                                    aria-label={localize('Set barrier to {{digit}} ({{frequency}})', { digit, frequency })}
                                    aria-current={current}
                                    aria-pressed={barrier === digit}
                                    onClick={() => setBarrier(digit)}
                                >
                                    {content}
                                </button>
                            ) : (
                                <div className='mw-bulk-trader__digit' key={digit} aria-current={current}>
                                    {content}
                                </div>
                            );
                        })}
                    </div>
                    <div className='mw-bulk-trader__history' role='group' aria-label={localize('Recent ticks')} dir='ltr'>
                        {reading.history.map(({ side, label }, index) => (
                            <span key={index} className={`mw-bulk-trader__chip mw-bulk-trader__chip--${side}`}>
                                {label}
                            </span>
                        ))}
                    </div>
                </div>

                <div className='mw-bulk-trader__row mw-bulk-trader__row--three'>
                    <NumberField
                        label={localize('Ticks')}
                        value={duration_input}
                        onChange={setDurationInput}
                        min={1}
                        max={10}
                    />
                    <NumberField
                        label={localize('Stake')}
                        value={stake_input}
                        onChange={setStakeInput}
                        min={0.35}
                        step={0.01}
                    />
                    <NumberField
                        label={localize('No. of bulk trades')}
                        value={count_input}
                        onChange={setCountInput}
                        min={1}
                    />
                </div>

                <button
                    type='button'
                    className='mw-bulk-trader__auto'
                    aria-haspopup='dialog'
                    aria-expanded={is_config_open}
                    onClick={() => setIsConfigOpen(true)}
                >
                    <svg
                        width='15'
                        height='15'
                        viewBox='0 0 24 24'
                        fill='none'
                        stroke='currentColor'
                        strokeWidth='1.6'
                        aria-hidden='true'
                    >
                        <circle cx='12' cy='12' r='3' />
                        <path
                            strokeLinejoin='round'
                            d='M10 2h4l.5 2.6 2.6 1.5 2.5-.8 2 3.5-2 1.8v2.8l2 1.8-2 3.5-2.5-.8-2.6 1.5L14 22h-4l-.5-2.6-2.6-1.5-2.5.8-2-3.5 2-1.8v-2.8l-2-1.8 2-3.5 2.5.8 2.6-1.5Z'
                        />
                    </svg>
                    {localize('Auto trader')}
                </button>
                {is_config_open && (
                    <TradingConfiguration default_symbol={selected_symbol} feed_symbols={symbols} onClose={closeConfig} />
                )}

                <div className='mw-bulk-trader__actions'>
                    {(['left', 'right'] as const).map(side => (
                        <button
                            key={side}
                            type='button'
                            className={`mw-bulk-trader__action mw-bulk-trader__action--${side}`}
                            onClick={() => placeSide(config[side])}
                            disabled={!can_trade}
                        >
                            <span>
                                {localize(side === 'left' ? config.left_label : config.right_label)}
                                {config.barrier && ` ${barrier}`}
                            </span>
                            <span>{reading[side]}</span>
                        </button>
                    ))}
                </div>

                <div className='mw-bulk-trader__result' role='status' aria-live='polite'>
                    {trade.batch_progress && trade.is_placing
                        ? localize('{{attempted}} of {{requested}} processed; {{opened}} confirmed.', {
                              attempted: trade.batch_progress.attempted,
                              requested: trade.batch_progress.requested,
                              opened: trade.batch_progress.opened,
                          })
                        : last_batch?.opened
                          ? `Placed ${last_batch.opened} ${last_batch.contract} contracts.${
                                last_batch.opened < last_batch.requested
                                    ? ` Requested ${last_batch.requested}; some orders were not confirmed.`
                                    : ''
                            }`
                          : last_batch
                            ? localize('No contracts confirmed. Check Transactions before trying again.')
                            : ''}
                </div>

                {scanner.timed_out && (
                    <div className='mw-bulk-trader__error' role='alert'>
                        {localize('Some scanner results are still unconfirmed. Check Transactions.')}
                    </div>
                )}
                {(ticket_error || trade.error_message) && (
                    <div className='mw-bulk-trader__error' role='alert'>
                        {ticket_error || trade.error_message}
                    </div>
                )}
            </div>
            {scanner_open && (
                <DigitScanner
                    key={`${account.id}-${account.kind}-${account.currency}-${isConnected}`}
                    account={account}
                    connected={isConnected}
                    duration={duration_ticks}
                    feed={feed}
                    symbols={symbols}
                    initialStake={stake_input}
                    initialCount={count_input}
                    onClose={() => setScannerOpen(false)}
                    onSelect={applyScan}
                />
            )}
            {scanner.summary && <SessionResult result={scanner.summary} onClose={scanner.dismiss} />}
        </div>
    );
});

export default BulkTraderPage;
