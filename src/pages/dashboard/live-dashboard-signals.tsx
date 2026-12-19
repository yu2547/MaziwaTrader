import { startTransition, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import { DBOT_TABS } from '@/constants/bot-contents';
import { load, save_types } from '@/external/bot-skeleton';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useStore } from '@/hooks/useStore';
import { waitForDerivWorkspace } from '@/utils/wait-for-workspace';
import { localize } from '@deriv-com/translations';
import { configureSignalScanner, SCANNER_BOT_NAME } from './configure-signal-scanner';
import { SIGNAL_STALE_MS, TDashboardSignal } from './dashboard-signals-model';
import { useDashboardSignals } from './use-dashboard-signals';
import './live-dashboard-signals.scss';

const DEFAULT_SIGNAL_STAKE = 0.5;
const PHONE_VISIBLE_SIGNALS = 5;

const marketFamily = (signal: TDashboardSignal) => {
    if (/^1HZ/.test(signal.symbol)) return 'volatility-1s';
    if (/^R_/.test(signal.symbol)) return 'volatility';
    if (/^JD/.test(signal.symbol)) return 'jump';
    return signal.submarket || signal.market || signal.symbol;
};

const pickDiverseSignals = (signals: TDashboardSignal[], limit: number) => {
    const unique = signals.filter(
        (signal, index) => signals.findIndex(item => item.symbol === signal.symbol) === index
    );
    const picked: TDashboardSignal[] = [];
    const usedFamilies = new Set<string>();

    for (const signal of unique) {
        const family = marketFamily(signal);
        if (usedFamilies.has(family)) continue;
        picked.push(signal);
        usedFamilies.add(family);
        if (picked.length === limit) return picked;
    }

    for (const signal of unique) {
        if (picked.some(item => item.symbol === signal.symbol)) continue;
        picked.push(signal);
        if (picked.length === limit) break;
    }

    return picked;
};

const pct = (value: number) => value.toFixed(1).replace(/\.0$/, '') + '%';

const LiveDashboardSignals = observer(() => {
    const { client, oauth_session, dashboard, run_panel, save_modal } = useStore();
    const { pathname } = useLocation();
    const active = pathname === '/' && dashboard.active_tab === DBOT_TABS.DASHBOARD;
    const { signals, progress, status, isConnected } = useDashboardSignals(active);

    const [expanded, setExpanded] = useState<string | null>(null);
    const [isPhone, setIsPhone] = useState(() => window.matchMedia('(max-width: 768px)').matches);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const busy = useRef(false);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        const media = window.matchMedia('(max-width: 768px)');
        const update = () => setIsPhone(media.matches);
        update();
        media.addEventListener?.('change', update);
        return () => media.removeEventListener?.('change', update);
    }, []);

    const accountId = () =>
        oauth_session.is_authenticated ? oauth_session.account_id : client.loginid;
    const isDemo = () =>
        oauth_session.is_authenticated ? oauth_session.account_type === 'demo' : !!client.is_virtual;
    const currency = oauth_session.is_authenticated ? oauth_session.currency : client.currency;
    const maxVisibleSignals = isPhone ? PHONE_VISIBLE_SIGNALS : 10;
    const visibleSignals = pickDiverseSignals(signals, maxVisibleSignals);

    const loadSignal = async (requested: TDashboardSignal) => {
        if (busy.current || run_panel.is_stop_button_visible) return;

        const signal = signals.find(
            item => item.symbol === requested.symbol && item.side === requested.side
        );
        const amount = DEFAULT_SIGNAL_STAKE;

        if (!active || !isConnected || !signal || Date.now() - signal.updatedAt > SIGNAL_STALE_MS) {
            setError(localize('This signal has changed or expired. Select a fresh signal.'));
            return;
        }

        if (!Number.isFinite(amount) || amount <= 0 || !accountId() || !currency) {
            setError(localize('Sign in before loading the signal bot.'));
            return;
        }

        const account = accountId();
        const was_demo = isDemo();
        busy.current = true;
        setLoading(true);
        setError('');
        let switched = false;

        try {
            const response = await fetch('/bots/AI_Signal_Scanner.xml');
            if (!response.ok) throw new Error('Scanner bot could not be downloaded.');

            const xml = configureSignalScanner(await response.text(), signal, amount, currency);

            if (
                !mounted.current ||
                dashboard.active_tab !== DBOT_TABS.DASHBOARD ||
                window.location.pathname !== '/' ||
                accountId() !== account ||
                run_panel.is_stop_button_visible
            ) {
                throw new Error('Dashboard or account changed. No bot was started.');
            }

            startTransition(() => dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER));
            switched = true;

            const workspace = await waitForDerivWorkspace();
            if (!workspace) throw new Error('Bot Builder did not finish loading.');

            if (
                !mounted.current ||
                dashboard.active_tab !== DBOT_TABS.BOT_BUILDER ||
                accountId() !== account ||
                run_panel.is_stop_button_visible
            ) {
                throw new Error('Account or workspace changed. No bot was started.');
            }

            const ws = workspace as {
                current_strategy_id?: string;
                getAllBlocks: () => Array<{
                    type: string;
                    getFieldValue: (name: string) => string;
                }>;
            };
            const previous_id = ws.current_strategy_id;

            const result = await load({
                block_string: xml,
                file_name: SCANNER_BOT_NAME,
                workspace,
                from: save_types.UNSAVED,
                drop_event: null,
                strategy_id: null,
                showIncompatibleStrategyDialog: null,
            });

            if (result?.error) throw new Error(result.error);

            const blocks = ws.getAllBlocks();
            const field = (type: string, name: string) =>
                blocks.find(b => b.type === type)?.getFieldValue(name);

            if (
                save_modal.bot_name !== SCANNER_BOT_NAME ||
                !ws.current_strategy_id ||
                ws.current_strategy_id === previous_id ||
                field('trade_definition_market', 'SYMBOL_LIST') !== signal.symbol ||
                field('trade_definition_contracttype', 'TYPE_LIST') !== signal.side ||
                field('purchase', 'PURCHASE_LIST') !== signal.side
            ) {
                throw new Error('Loaded blocks could not be verified. Do not run the bot.');
            }

            if (
                !mounted.current ||
                window.location.pathname !== '/' ||
                dashboard.active_tab !== DBOT_TABS.BOT_BUILDER ||
                accountId() !== account ||
                run_panel.is_stop_button_visible
            ) {
                throw new Error('Account or workspace changed. No bot was started.');
            }

            if (was_demo) {
                if (
                    !isDemo() ||
                    !api_base.is_authorized ||
                    api_base.account_id !== account ||
                    api_base.api?.connection?.readyState !== 1 ||
                    (oauth_session.is_authenticated &&
                        api_base.otp_account?.account_type !== 'demo')
                ) {
                    throw new Error(
                        'Bot loaded, but demo trading connection is not verified. Check the account before pressing Run.'
                    );
                }

                if (Date.now() - signal.updatedAt > SIGNAL_STALE_MS) {
                    throw new Error(
                        'Bot loaded; the signal expired during loading. Rescan before running.'
                    );
                }

                await run_panel.onRunButtonClick();
                if (!run_panel.is_running) {
                    throw new Error('Bot loaded but did not start. Check the Journal.');
                }
            }

        } catch (err) {
            const message =
                err instanceof Error ? err.message : localize('Could not load the signal.');
            if (mounted.current) setError(message);
            if (switched) window.alert(message);
        } finally {
            busy.current = false;
            if (mounted.current) setLoading(false);
        }
    };

    return (
        <section className='mw-dashboard-signals' aria-label={localize('Live Trading Signals')}>
            <div className='mw-dashboard-signals__heading'>
                <h2>
                    <svg
                        className={
                            'mw-dashboard-signals__radar' +
                            (isConnected && active && status !== 'error' ? ' is-live' : '') +
                            (active && status !== 'error' ? ' is-searching' : '')
                        }
                        viewBox='0 0 40 32'
                        fill='none'
                        aria-hidden='true'
                        focusable='false'
                    >
                        <circle
                            className='mw-dashboard-signals__radar-core'
                            cx='20'
                            cy='16'
                            r='3.5'
                            fill='currentColor'
                        />
                        <g
                            className='mw-dashboard-signals__radar-inner'
                            stroke='currentColor'
                            strokeWidth='2.6'
                            strokeLinecap='round'
                        >
                            <path d='M13.5 9.5a9.2 9.2 0 0 0 0 13M26.5 9.5a9.2 9.2 0 0 1 0 13' />
                        </g>
                        <g
                            className='mw-dashboard-signals__radar-outer'
                            stroke='currentColor'
                            strokeWidth='2.6'
                            strokeLinecap='round'
                        >
                            <path d='M8.2 4.2a16.7 16.7 0 0 0 0 23.6M31.8 4.2a16.7 16.7 0 0 1 0 23.6' />
                        </g>
                    </svg>
                    {localize('Live Trading Signals')}
                </h2>

                <span className='mw-dashboard-signals__count' role='status'>
                    {visibleSignals.length} {visibleSignals.length === 1 ? localize('Live Market') : localize('Live Markets')}
                </span>
            </div>

            {status !== 'ready' && (
                <p className='mw-dashboard-signals__status' role='status'>
                    {status === 'scanning'
                        ? localize('Scanning 1,000 ticks across markets: {{done}}/{{total}}', progress)
                        : status === 'connecting'
                          ? localize('Connecting to market feed…')
                          : localize('Market data unavailable. Reconnect or revisit Dashboard to retry.')}
                </p>
            )}

            <div className='mw-dashboard-signals__grid'>
                {visibleSignals.map(signal => {
                    const key = signal.symbol + signal.side;
                    const is_expanded = expanded === key;
                    return (
                        <article key={key} className='mw-dashboard-signal'>
                            <h3>
                                <button
                                    type='button'
                                    className='mw-dashboard-signal__summary'
                                    aria-expanded={is_expanded}
                                    onClick={() => setExpanded(is_expanded ? null : key)}
                                >
                                    <span className='mw-dashboard-signal__name'>{signal.name}</span>
                                    <span className='mw-dashboard-signal__tag' data-side={signal.side}>
                                        {signal.label}
                                    </span>
                                    <span className='mw-dashboard-signal__details'>
                                        {is_expanded ? localize('Hide details') : localize('Show details')}
                                    </span>
                                </button>
                            </h3>

                            {is_expanded && (
                                <>
                                    <div className='mw-dashboard-signal__frequency'>
                                        <span>{localize('Confidence')}</span>
                                        <strong>{Math.round(signal.confidence)}%</strong>
                                    </div>

                                    <div
                                        className='mw-dashboard-signal__track'
                                        role='meter'
                                        aria-label={localize('Confidence')}
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={signal.confidence}
                                    >
                                        <span style={{ width: signal.confidence + '%' }} />
                                    </div>

                                    <div className='mw-dashboard-signal__stats'>
                                        {[
                                            ['Even', signal.even],
                                            ['Odd', signal.odd],
                                            ['Over 4', signal.over],
                                            ['Under 5', signal.under],
                                        ].map(([label, value]) => (
                                            <div key={label}>
                                                <span>{label}</span>
                                                <strong>{pct(Number(value))}</strong>
                                            </div>
                                        ))}
                                    </div>

                                    <div className='mw-dashboard-signal__more'>
                                        {signal.family === 'risefall' ? (
                                            <>
                                                {localize('Rise: {{rise}} | Fall: {{fall}} | Ticks: {{count}}', {
                                                    rise: pct(signal.rise),
                                                    fall: pct(signal.fall),
                                                    count: signal.n,
                                                })}
                                            </>
                                        ) : (
                                            <>
                                                {localize('Recent signal strength: {{recent}} | Ticks: {{count}}', {
                                                    recent: pct(signal.recent_frequency),
                                                    count: signal.n,
                                                })}
                                                {signal.family === 'overunder' && (
                                                    <div>
                                                        {localize(
                                                            'Entry digit: {{digit}}; next digit must be {{range}}.',
                                                            {
                                                                digit: signal.entryDigit,
                                                                range:
                                                                    signal.side === 'DIGITOVER'
                                                                        ? '5–9'
                                                                        : '0–4',
                                                            }
                                                        )}
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </div>

                                    <button
                                        type='button'
                                        className={
                                            'mw-dashboard-signal__load' +
                                            (signal.side === 'DIGITODD'
                                                ? ' mw-dashboard-signal__load--odd'
                                                : '')
                                        }
                                        disabled={loading || run_panel.is_stop_button_visible}
                                        onClick={() => {
                                            setError('');
                                            void loadSignal(signal);
                                        }}
                                    >
                                        ⚡ {loading
                                            ? localize('Loading…')
                                            : localize('Load {{signal}} Signal', { signal: signal.label })}
                                    </button>
                                </>
                            )}
                        </article>
                    );
                })}
            </div>

            {!signals.length && (
                <div className='mw-dashboard-signals__empty'>
                    {status === 'ready'
                        ? localize('No live markets currently meet the signal threshold. Scanning continues…')
                        : localize('Live signals will appear as the 1,000-tick market scans complete.')}
                </div>
            )}

            {error && (
                <p role='alert' className='mw-dashboard-signals__error'>
                    {error}
                </p>
            )}
        </section>
    );
});

export default LiveDashboardSignals;
