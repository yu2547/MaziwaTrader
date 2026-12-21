import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { public_market_feed, TActiveSymbol } from '@/utils/market-data/public-market-feed';
import { isFresh, RESULT_TTL_MS, scanDigits, scanMarkets, TPick, TProgress } from './market-matrix';
import type { TSummary } from './scanner-batch';
import type { TScannerAccount } from './use-scanner-batch';
import './digit-scanner.scss';

type TProps = {
    account: TScannerAccount;
    feed: Pick<typeof public_market_feed, 'getTickHistory'>;
    symbols: TActiveSymbol[];
    connected: boolean;
    initialStake: string;
    initialCount: string;
    duration: number;
    onClose: () => void;
    onSelect: (pick: TPick, stake: number, count: number, place: boolean) => void;
};

type TScanMode = 'trade' | 'review';

const Modal = ({ children, label, onClose, className }: {
    children: ReactNode;
    label: string;
    onClose: () => void;
    className: string;
}) => {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return (
        <dialog
            ref={ref}
            className={`mw-matrix ${className}`}
            aria-label={label}
            onCancel={event => {
                event.preventDefault();
                onClose();
            }}
        >
            {children}
        </dialog>
    );
};

export const SessionResult = ({ result, onClose }: { result: TSummary; onClose: () => void }) => {
    const { requested, trades, profit, currency, won, lost } = result;
    return (
        <Modal className='mw-matrix-result' label={trades === requested ? 'Bulk session complete' : 'Partial bulk session'} onClose={onClose}>
            <h2>{trades === requested ? 'Bulk session complete' : 'Partial bulk session'}</h2>
            <p>Total Profit</p>
            <strong className={profit < 0 ? 'loss' : 'gain'}>{profit > 0 ? '+' : ''}{profit.toFixed(2)} {currency}</strong>
            <div className='mw-matrix-result__counts'>
                <span>Trades<b>{trades}</b></span>
                <span>Won<b className='gain'>{won}</b></span>
                <span>Lost<b className='loss'>{lost}</b></span>
            </div>
            {trades < requested && <p>Only {trades} of {requested} confirmed. Check Transactions before trading again.</p>}
            <button type='button' className='mw-matrix__action' onClick={onClose}>Continue</button>
        </Modal>
    );
};

const Rain = () => (
    <div className='mw-matrix__rain' aria-hidden='true'>
        {Array.from({ length: 32 }, (_, i) => (
            <i key={i} style={{ animationDelay: `-${(i * 1.77) % 5}s`, animationDuration: `${3 + (i % 5) * 0.7}s` }}>
                {['01ア9テ3ナ7キ', 'カ1ミ5ト0レ6', '5オ3ン7モ0ヒ'][i % 3]}
            </i>
        ))}
    </div>
);

// The sound is confined to a user-started scan. A blocked audio context
// should never prevent the market feed or Stop button from working.
const scanSound = (signal: AbortSignal) => {
    try {
        const audio = new AudioContext();
        const gain = audio.createGain();
        gain.connect(audio.destination);
        const notes = [330, 494, 392, 659, 494, 440];
        let index = 0;
        const timer = window.setInterval(() => {
            const tone = audio.createOscillator();
            const now = audio.currentTime;
            tone.frequency.value = notes[index++ % notes.length];
            gain.gain.setValueAtTime(0.018, now);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
            tone.connect(gain);
            tone.start(now);
            tone.stop(now + 0.08);
        }, 225);
        signal.addEventListener('abort', () => {
            window.clearInterval(timer);
            void audio.close();
        }, { once: true });
    } catch {
        // Audio is optional.
    }
};

const DigitScanner = ({ account, feed, symbols, connected, initialStake, initialCount, duration, onClose, onSelect }: TProps) => {
    const [stake, setStake] = useState(initialStake);
    const [count, setCount] = useState(initialCount);
    const [phase, setPhase] = useState<'idle' | 'confirm' | TScanMode>('idle');
    const running = phase === 'trade' || phase === 'review';
    const confirming = phase === 'confirm';
    const [progress, setProgress] = useState<TProgress | null>(null);
    const [lines, setLines] = useState<string[]>([]);
    const [pick, setPick] = useState<TPick | null>(null);
    const [canConfirm, setCanConfirm] = useState(false);
    const [notice, setNotice] = useState('');
    const [sound, setSound] = useState(true);
    const log = useRef<HTMLDivElement>(null);
    const active = useRef<AbortController | null>(null);
    const submitted = useRef(false);
    const markets = scanMarkets(symbols);
    const amount = Number(stake);
    const size = Number(count);
    const total = (size * amount).toFixed(2);
    const valid_account = Boolean(account.id && account.currency && ['demo', 'real'].includes(account.kind));
    const error = !connected ? 'Waiting for the market feed…'
        : !markets.length ? 'Waiting for available volatility markets…'
        : !Number.isInteger(duration) || duration < 1 || duration > 10 ? 'Set Ticks to 1–10 on your ticket.'
        : !Number.isFinite(amount) || amount < 0.35 || Number(amount.toFixed(2)) !== amount || amount * size * 100 > Number.MAX_SAFE_INTEGER ? 'Enter a valid stake of at least 0.35 with up to two decimals.'
        : !Number.isInteger(size) || size < 1 || size > 100 ? 'Enter 1–100 whole trades.'
        : '';
    const trades = `${size} ${size === 1 ? 'trade' : 'trades'}`;
    const ticket = `${duration} ${duration === 1 ? 'tick' : 'ticks'} · ${total} ${account.currency} total`;
    const progress_pct = progress && markets.length ? Math.round((progress.completed * 100) / markets.length) : 0;

    const reset = useCallback((message: string) => {
        active.current?.abort();
        active.current = null;
        setPhase('idle');
        setProgress(null);
        setLines([]);
        setPick(null);
        setCanConfirm(false);
        setNotice(message);
    }, []);
    const close = () => {
        active.current?.abort();
        onClose();
    };

    useLayoutEffect(() => {
        const hide = () => {
            if (document.hidden) reset('Scan cleared while this page was hidden.');
        };
        document.addEventListener('visibilitychange', hide);
        return () => {
            document.removeEventListener('visibilitychange', hide);
            active.current?.abort();
        };
    }, [reset]);
    // Protect the real-account confirmation and manual Place button from a
    // second tap on the previous screen. No timer runs between a match and entry.
    useEffect(() => {
        if (!confirming && !pick) return;
        const delay = window.setTimeout(() => setCanConfirm(true), 800);
        return () => window.clearTimeout(delay);
    }, [confirming, pick]);
    useEffect(() => {
        if (!pick) return;
        const expires = pick.epoch * 1000 + RESULT_TTL_MS;
        const id = window.setTimeout(() => reset('Result expired. Scan again.'), expires - Date.now());
        return () => window.clearTimeout(id);
    }, [pick, reset]);
    useEffect(() => {
        if (log.current) log.current.scrollTop = log.current.scrollHeight;
    }, [lines]);

    const select = (result: TPick, place: boolean) => {
        if (error || submitted.current || document.hidden || (place && !valid_account)) return;
        if (!(result.score > 0) || !isFresh(result.epoch)) return reset('No fresh match. No orders sent.');
        submitted.current = true;
        onSelect(result, amount, size, place);
    };

    const start = async (mode: TScanMode) => {
        if (active.current || submitted.current || error || document.hidden || pick) return;
        const automatic = mode === 'trade';
        if (automatic && !valid_account) return;
        if (automatic && account.kind === 'real') {
            if (!confirming) {
                setCanConfirm(false);
                setPhase('confirm');
                return;
            }
            if (!canConfirm) return;
        }
        const controller = new AbortController();
        active.current = controller;
        const { signal } = controller;
        if (sound) scanSound(signal);
        setCanConfirm(false);
        setPhase(mode);
        setNotice('');
        setProgress(null);
        setLines([
            '[INFO] Initializing AI market matrix…',
            '[OK] Synthetic stream linked',
            '[INFO] Over 2 / Under 8 markets only',
            `[INFO] Bulk size locked: ${trades}`,
            '[INFO] Reading volatility markets…',
            '[WARNING] Stale or incomplete samples will be skipped.',
            '[INFO] Checking last digit sequences…',
            `[INFO] Scanning ${markets.length} markets · 1,000 digits each`,
        ]);
        try {
            const best = await scanDigits(
                feed,
                markets,
                signal,
                update => {
                    setProgress(update);
                    setLines(current => [...current, update.line]);
                },
                automatic ? 'first' : 'best'
            );
            if (signal.aborted || document.hidden) return;
            if (!best || !isFresh(best.epoch)) {
                setNotice('No qualifying market with fresh data. No orders sent.');
                return;
            }
            if (automatic) {
                // Hand the locked ticket directly to the guarded batch path.
                // Only a review scan can enter the expiring manual-pick state.
                select(best, true);
                return;
            }
            setLines(current => [
                ...current,
                `[OK] Best market: ${best.name}`,
                `[OK] Signal: ${best.label.toUpperCase()} · Last 1,000: ${best.full.toFixed(1)}% · Last 200: ${best.recent.toFixed(1)}%`,
                `[INFO] Baseline: ${best.baseline}% · Past digits do not predict the next tick.`,
                '[STANDBY] Review the result before placing trades.',
            ]);
            setPick(best);
        } catch {
            if (!signal.aborted) setNotice('Scan interrupted. Check the feed and try again.');
        } finally {
            if (active.current === controller) {
                controller.abort();
                active.current = null;
                setPhase('idle');
            }
        }
    };

    const ready = pick !== null && !running;
    const instruction = valid_account
        ? 'Scan & trade places one batch on the first fresh Over 2 or Under 8 match.'
        : 'Scan for Over 2 or Under 8. Sign in to trade.';
    const status = error || notice || (ready ? `${pick.name} · ${pick.label}` : instruction);
    const standby = [
        '[INFO] Initializing AI market matrix…',
        connected ? '[OK] Synthetic stream linked' : '[INFO] Connecting to market feed…',
        `[INFO] ${markets.length} volatility markets · 1,000 digits per market`,
        '[WARNING] You can lose the full stake.',
        '[INFO] Checking the last 200 digits against the full sample',
    ];
    return (
        <Modal className='mw-matrix-scanner' label='Analysis Dashboard - Digit Scanner' onClose={close}>
            <link rel='stylesheet' href='https://fonts.googleapis.com/css2?family=Orbitron:wght@700;800&display=swap' />
            {running && <Rain />}
            <div className='mw-matrix__content'>
                <div className='mw-matrix__tools'>
                    <span aria-hidden='true' />
                    <button
                        type='button'
                        aria-label='Scan sound'
                        aria-pressed={sound}
                        title={sound ? 'Mute scan sound' : 'Enable scan sound'}
                        onClick={() => setSound(!sound)}
                        disabled={running}
                    >
                        <svg width='16' height='16' viewBox='0 0 24 24' stroke='currentColor' strokeWidth='2' fill='none' aria-hidden='true'>
                            <path d='M3 9h4l5-5v16l-5-5H3z' />
                            <path d={sound ? 'M15 8q4 4 0 8M18 5q7 7 0 14' : 'm15 9 6 6m-6 0 6-6'} />
                        </svg>
                    </button>
                    <button type='button' aria-label='Close scanner' onClick={close}>×</button>
                </div>
                <header>
                    <p>AI Market Matrix</p>
                    <h2>Analysis Dashboard - Digit Scanner</h2>
                </header>
                <div className='mw-matrix__fields'>
                    <label>Stake
                        <input type='number' inputMode='decimal' min='0.35' step='0.01' disabled={running || confirming || !!pick}
                            value={stake} onChange={e => setStake(e.target.value)} />
                    </label>
                    <label>No. of bulk trades
                        <input type='number' inputMode='numeric' min='1' max='100' step='1' disabled={running || confirming || !!pick}
                            value={count} onChange={e => setCount(e.target.value)} />
                    </label>
                </div>
                <div className='mw-matrix__terminal' hidden={confirming}>
                    <div className='mw-matrix__line'>
                        <b>Markets</b>
                        <span>{pick?.name ?? progress?.market ?? (running ? 'Scanning live markets…' : 'Waiting for scan data…')}</span>
                    </div>
                    <div ref={log} className='mw-matrix__log' data-expanded={running || !!pick} data-intro={running && !progress ? 'scan' : lines.length ? 'stream' : 'idle'}>
                        {(lines.length ? lines : standby).map((line, i) => (
                            <div key={`${i}-${line}`} data-tone={line.split(']')[0].slice(1)}>{line}</div>
                        ))}
                        {valid_account && !error && (
                            <div data-tone='STANDBY'>[{account.kind.toUpperCase()}] {trades} · {ticket}</div>
                        )}
                    </div>
                </div>
                {confirming ? (
                    <section className='mw-matrix__confirm' aria-label='Confirm real trades' role='alert'>
                        <h3>Real account · {account.id}</h3>
                        <p>{trades} × {amount.toFixed(2)} {account.currency} · {ticket}</p>
                        <p>
                            The first qualifying market will trigger one batch of Over 2 or Under 8 trades immediately.
                            You could lose the full {total} {account.currency}.
                        </p>
                        <p>If no market qualifies, the scan ends without placing a trade.</p>
                    </section>
                ) : running ? (
                    <div className='mw-matrix__progress'>
                        <div className='mw-matrix__line'><b>Digit scan</b><b>{progress_pct}%</b></div>
                        <progress aria-label='Digit scan' max='100' value={progress_pct} />
                        <p aria-live='polite'>
                            {phase === 'trade'
                                ? `Waiting for the first qualifying market · ${trades} · ${ticket}`
                                : progress?.best
                                  ? `Best so far: ${progress.best.name} · ${progress.best.label}`
                                  : `Checking ${markets.length} volatility markets…`}
                        </p>
                    </div>
                ) : (
                    <div className='mw-matrix__status' role='status'>
                        <b>{error || notice ? 'Notice' : ready ? 'Result' : 'Standby'}</b> {status}
                        {!!progress?.skipped && ` · ${progress.skipped} skipped`}
                    </div>
                )}
                {confirming ? (
                    <>
                        <button
                            type='button'
                            className='mw-matrix__action'
                            disabled={!canConfirm || !!error}
                            onClick={() => start('trade')}
                        >
                            Confirm &amp; scan · real · {total} {account.currency}
                        </button>
                        <div className='mw-matrix__choices'>
                            <button type='button' onClick={() => reset('')}>Cancel</button>
                        </div>
                    </>
                ) : running ? (
                    <button type='button' className='mw-matrix__action' onClick={() => reset('Scanner stopped. No orders sent.')}>
                        Stop scanner
                    </button>
                ) : ready ? (
                    <>
                        {valid_account && (
                            <button type='button' className='mw-matrix__action' disabled={!canConfirm} onClick={() => select(pick, true)}>
                                Place {trades} · {pick.label} · {account.kind} · {total} {account.currency}
                            </button>
                        )}
                        <div className='mw-matrix__choices'>
                            <button type='button' onClick={() => select(pick, false)}>Use on ticket</button>
                            <button type='button' onClick={() => reset('')}>New scan</button>
                        </div>
                    </>
                ) : valid_account ? (
                    <>
                        <button type='button' className='mw-matrix__action' onClick={() => start('trade')} disabled={!!error}>
                            Scan &amp; trade · {account.kind}{!error && ` · ${trades} · ${total} ${account.currency}`}
                        </button>
                        <div className='mw-matrix__choices'>
                            <button type='button' onClick={() => start('review')} disabled={!!error}>
                                Scan only · best market
                            </button>
                        </div>
                    </>
                ) : (
                    <button type='button' className='mw-matrix__action' onClick={() => start('review')} disabled={!!error}>
                        Scan for best market
                    </button>
                )}
            </div>
        </Modal>
    );
};

export default DigitScanner;
