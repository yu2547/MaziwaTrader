import { Fragment, memo, useCallback, useEffect, useRef, useState } from 'react';
import { localize } from '@deriv-com/translations';
import usePublicMarketFeed from '@/hooks/usePublicMarketFeed';
import MarketOptions from '../market-options';
import {
    HISTORY_SIZE,
    isWin,
    LOOKBACK,
    metrics,
    rankMarkets,
    SIDES,
    TMarketScore,
    TReport,
    TSettings,
    TSide,
    TSideFilter,
    TVolatilityMarket,
} from './model';
import useMarkets, { TMarketData } from './use-market';
import type { TEntrySound } from './use-entry-sound';
import './strategy-tester.scss';

const INITIAL: TSettings = { stake: 200, gain: 162 };
const dollars = (cents: number) => '$' + (cents / 100).toFixed(2);
const breakEven = ({ stake, gain }: TSettings) => ((100 * stake) / (stake + gain)).toFixed(2) + '%';
const pct = (count: number, total: number) => ((100 * count) / total).toFixed(1) + '%';
const paths = {
    sound: 'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',
    muted: 'M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5',
    ranking: 'M3 20v-8h6v8H3zm6 0V4h6v16H9zm6 0V9h6v11h-6z',
    target: 'M21 12a9 9 0 1 1-9-9m4 9a4 4 0 1 1-4-4m0 4L21 3m-5 0h5v5',
    up: 'M12 20V4m-7 7 7-7 7 7',
    down: 'M12 4v16m-7-7 7 7 7-7',
    chart: 'M3 3v18h18M8 16v-6m5 6V5m5 11v-4',
    checks: 'M3 6l2 2 4-5M3 16l2 2 4-5M13 6h8m-8 10h8',
    table: 'M3 3h18v18H3zM3 9h18M3 15h18M12 3v18',
    settings: 'M3 6h4m4 0h10M3 18h10m4 0h4M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    market: 'M5 4v5m0 6v5m-2-11h4v6H3zM12 2v3m0 8v4m-2-12h4v8h-4zM19 5v6m0 6v5m-2-11h4v6h-4z',
    clock: 'M12 3a9 9 0 1 0 .01 0M12 7v5h4',
    info: 'M12 3a9 9 0 1 0 .01 0M12 11v5m0-9v.2',
    check: 'M5 12l4 4L19 6',
    close: 'M6 6l12 12M18 6L6 18',
};
const Icon = ({ name }: { name: keyof typeof paths }) => (
    <svg
        aria-hidden='true'
        width='20'
        height='20'
        viewBox='0 0 24 24'
        stroke='currentColor'
        fill='none'
        strokeWidth='2'
        strokeLinecap='round'
        strokeLinejoin='round'
    >
        <path d={paths[name]} />
    </svg>
);

function SoundControl({ sound }: { sound: TEntrySound }) {
    const enabled = sound.state === 'on';
    const labels = {
        on: localize('Sound on'),
        off: localize('Sound off'),
        loading: localize('Loading sound'),
        failed: localize('Retry sound'),
        blocked: localize('Enable sound'),
        unavailable: localize('Sound unavailable'),
    };
    return (
        <button
            type='button'
            className='st-sound'
            onClick={sound.toggle}
            aria-pressed={enabled}
            disabled={sound.state === 'unavailable'}
            title={localize('When all four checks pass, the chime rises for Even and falls for Odd.')}
        >
            <Icon name={enabled ? 'sound' : 'muted'} />
            {labels[sound.state]}
        </button>
    );
}

function Settings({
    initial,
    apply,
    close,
}: {
    initial: TSettings;
    apply: (values: TSettings) => void;
    close: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [stake, setStake] = useState((initial.stake / 100).toFixed(2));
    const [gain, setGain] = useState((initial.gain / 100).toFixed(2));
    const values = { stake: Math.round(Number(stake) * 100), gain: Math.round(Number(gain) * 100) };
    const valid = values.stake > 0 && values.gain > 0;
    useEffect(() => {
        dialog.current?.showModal();
    }, []);
    return (
        <dialog className='st-settings' ref={dialog} onCancel={close} aria-labelledby='st-settings-title'>
            <form
                onSubmit={e => {
                    e.preventDefault();
                    if (valid) apply(values);
                }}
            >
                <h3 id='st-settings-title'>
                    {localize('Test settings')}
                    <button type='button' aria-label={localize('Close')} onClick={close}>
                        <Icon name='close' />
                    </button>
                </h3>
                <p>
                    {localize(
                        'Each match tests the next tick. Each loss costs one fixed stake. Changes recalculate all markets.'
                    )}
                </p>
                <label>
                    {localize('Stake per test (USD)')}
                    <input
                        type='number'
                        required
                        min='0.01'
                        step='0.01'
                        max='999999.99'
                        value={stake}
                        onChange={e => setStake(e.target.value)}
                    />
                </label>
                <label>
                    {localize('Net profit per win (USD)')}
                    <input
                        type='number'
                        required
                        min='0.01'
                        step='0.01'
                        max='999999.99'
                        value={gain}
                        onChange={e => setGain(e.target.value)}
                    />
                </label>
                <p>
                    {localize('Break-even win rate')} <b>{valid ? breakEven(values) : '—'}</b>
                </p>
                <div className='st-actions'>
                    <button
                        type='button'
                        onClick={() => {
                            setStake((INITIAL.stake / 100).toFixed(2));
                            setGain((INITIAL.gain / 100).toFixed(2));
                        }}
                    >
                        {localize('Reset')}
                    </button>
                    <button type='submit' className='st-primary' disabled={!valid}>
                        {localize('Apply settings')}
                    </button>
                </div>
            </form>
        </dialog>
    );
}

function Distribution({ report }: { report: TReport }) {
    const { counts, rank, windows, digit } = report;
    return (
        <section className='st-card'>
            <div className='st-head'>
                <h3>
                    <Icon name='chart' />
                    {localize('Digit distribution')}
                </h3>
                <span>{localize('Last 1,000 ticks')}</span>
            </div>
            <div className='st-digits'>
                {counts.map((count, value) => (
                    <div
                        className='st-digit'
                        key={value}
                        data-rank={rank.indexOf(value) + 1}
                        aria-current={digit === value}
                    >
                        <strong>{value}</strong>
                        {pct(count, LOOKBACK)}
                    </div>
                ))}
            </div>
            <div className='st-bars'>
                <b>{localize('Ticks')}</b>
                <b className='st-even'>{localize('Even')}</b>
                <span />
                <b className='st-odd'>{localize('Odd')}</b>
                {windows.map(({ size, even, previous }) => {
                    const change = previous === null ? 0 : even - previous;
                    return (
                        <Fragment key={size}>
                            <b>{size.toLocaleString('en-US')}</b>
                            <b className='st-even'>
                                {pct(even, size)} {change > 0 ? '↑' : change < 0 ? '↓' : '–'}
                            </b>
                            <span className='st-track' aria-hidden='true'>
                                <span style={{ width: pct(even, size) }} />
                            </span>
                            <b className='st-odd'>
                                {pct(size - even, size)} {change < 0 ? '↑' : change > 0 ? '↓' : '–'}
                            </b>
                        </Fragment>
                    );
                })}
            </div>
            <div className='st-note'>
                <Icon name='info' />
                {localize('Arrows compare each period with the one before it.')}
            </div>
        </section>
    );
}

function EntryChecks({ report }: { report: TReport }) {
    const { checks, match, windows } = report;
    const labels = [
        localize('Crossed above 52% on 1,000 ticks'),
        localize('Leads over 100 ticks'),
        localize('Leads over 250 ticks'),
        localize('At least 2 of the top 3 digits'),
    ];
    const even = windows[windows.length - 1].even;
    const lead = even > LOOKBACK / 2 ? 'Even' : 'Odd';
    const share = pct(Math.max(even, LOOKBACK - even), LOOKBACK);
    const reasons = [
        Math.max(even, LOOKBACK - even) <= 520
            ? localize('is at {{share}}. Waiting for a move above 52%.', { share })
            : localize('is already above 52%. Only a new crossing counts.'),
        localize('does not lead over 100 ticks.'),
        localize('does not lead over 250 ticks.'),
        localize('has fewer than two of the top three digits.'),
    ];
    const explanation = match
        ? localize(match) + ' ' + localize('met all four rules. Waiting for the next tick.')
        : even === LOOKBACK / 2
          ? localize('Even and Odd are tied over 1,000 ticks.')
          : localize(lead) + ' ' + reasons[checks[lead].indexOf(false)];
    return (
        <section className='st-card st-checks' data-match={!!match}>
            <div className='st-head'>
                <h3>
                    <Icon name='checks' />
                    {localize('Entry checks')}
                </h3>
                <strong className='st-status' role='status'>
                    <Icon name={match ? 'check' : 'clock'} />
                    {match ? localize(match) + ' ' + localize('MATCH') : localize('WAIT')}
                </strong>
            </div>
            <table>
                <thead>
                    <tr>
                        <th>{localize('Rule')}</th>
                        <th className='st-even'>{localize('Even')}</th>
                        <th className='st-odd'>{localize('Odd')}</th>
                    </tr>
                </thead>
                <tbody>
                    {labels.map((label, i) => (
                        <tr key={label}>
                            <th scope='row'>{label}</th>
                            {SIDES.map(side => (
                                <td key={side}>
                                    <span
                                        className='st-mark'
                                        data-pass={checks[side][i]}
                                        role='img'
                                        aria-label={checks[side][i] ? localize('Met') : localize('Unmet')}
                                    >
                                        <Icon name={checks[side][i] ? 'check' : 'close'} />
                                    </span>
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
                <tfoot>
                    <tr>
                        <th>{localize('Rules met')}</th>
                        {SIDES.map(side => (
                            <td key={side}>{checks[side].filter(Boolean).length} / 4</td>
                        ))}
                    </tr>
                </tfoot>
            </table>
            <div className='st-explanation'>
                <Icon name={match ? 'check' : 'clock'} />
                {explanation}
            </div>
        </section>
    );
}

function FeedStatus({ market }: { market: TMarketData }) {
    if (market.state === 'error' || market.state === 'stale')
        return (
            <span className='st-feed'>
                {market.state === 'error' ? localize('History unavailable') : localize('Tick stream paused')}
                <button type='button' onClick={market.retry}>
                    {localize('Retry')}
                </button>
            </span>
        );
    if (market.state === 'loading') return <>{localize('Loading tick history…')}</>;
    if (!market.report)
        return (
            <>
                {localize('Collecting ticks')} ({market.count} / {LOOKBACK + 1})
            </>
        );
    return <>{localize('Waiting for a live tick…')}</>;
}

const shortName = (market: TVolatilityMarket) => market.underlying_symbol_name.replace(/ Index$/, '');

function Side({ side }: { side: TSide }) {
    return (
        <span className='st-side' data-good={side === 'Even'}>
            {localize(side)}
        </span>
    );
}

function ScoreSummary({ score, markets }: { score: TMarketScore; markets: TVolatilityMarket[] }) {
    const { index, side, wins, tests } = score;
    return (
        <div className='st-score'>
            <div className='st-score-name'>
                <strong>{shortName(markets[index])}</strong>
                <Side side={side} />
            </div>
            <div className='st-score-result'>
                {tests ? (
                    <>
                        <b>{pct(wins, tests)}</b>
                        <span>{localize('{{wins}} of {{tests}} won', { wins, tests })}</span>
                    </>
                ) : (
                    <span>{localize('No completed tests')}</span>
                )}
            </div>
        </div>
    );
}

function MarketOverview({
    markets,
    leader,
    entry,
    live,
}: {
    markets: TVolatilityMarket[];
    leader: TMarketScore | null;
    entry: TMarketScore | null;
    live: number;
}) {
    return (
        <div className='st-overview' data-entry={entry?.side}>
            <section className='st-card st-history' aria-label={localize('Highest historical win rate')}>
                <div className='st-overview-title'>
                    <Icon name='ranking' />
                    {localize('Highest historical win rate')}
                </div>
                {leader ? (
                    <ScoreSummary score={leader} markets={markets} />
                ) : (
                    <div className='st-wait'>{localize('Waiting for completed tests')}</div>
                )}
            </section>
            <section className='st-card st-entry' aria-label={localize('Simulated entry')}>
                <div className='st-overview-title'>
                    <Icon name='target' />
                    {localize('Simulated entry')}
                    {entry && (
                        <span className='st-passed'>
                            <Icon name='check' />
                            {localize('4/4 checks')}
                        </span>
                    )}
                    <span className='st-live' data-complete={live === markets.length}>
                        {live}/{markets.length} {localize('live')}
                    </span>
                </div>
                <div role='status' aria-atomic='true'>
                    {entry ? (
                        <ScoreSummary score={entry} markets={markets} />
                    ) : (
                        <div className='st-wait'>
                            <strong className='st-status'>
                                <Icon name='clock' />
                                {localize('Wait')}
                            </strong>
                            {live ? localize('All four entry checks must pass.') : localize('No live results yet.')}
                        </div>
                    )}
                </div>
            </section>
        </div>
    );
}

// Skip unchanged rows when another market ticks or moves in the rankings.
const MarketRows = memo(function MarketRows({
    marketInfo,
    market,
    rank,
    best,
    entrySide,
    filter,
    settings,
    inspect,
}: {
    marketInfo: TVolatilityMarket;
    market: TMarketData;
    rank: number | null;
    best: TSide;
    entrySide?: TSide;
    filter: TSideFilter;
    settings: TSettings;
    inspect: (symbol: string) => void;
}) {
    const visible: TSide[] = filter === 'Both' ? [best, best === 'Even' ? 'Odd' : 'Even'] : [filter];
    const report = market.state === 'live' && market.report;
    const heading = (
        <th scope='rowgroup' rowSpan={report ? visible.length : 1}>
            <span className='st-market-name'>
                <span className='st-rank' data-first={rank === 1}>
                    {rank ?? '—'}
                </span>
                <button
                    type='button'
                    onClick={() => inspect(marketInfo.underlying_symbol)}
                    title={localize('View digit distribution and entry checks')}
                >
                    {shortName(marketInfo)}
                </button>
            </span>
        </th>
    );
    return (
        <tbody data-leader={rank === 1} data-entry={entrySide}>
            {report ? (
                visible.map((side, row) => {
                    const outcome = report.results[side];
                    const { tests, rate, net } = metrics(outcome, settings);
                    return (
                        <tr key={side} data-current={report.match === side} aria-current={entrySide === side}>
                            {row === 0 && heading}
                            <th scope='row'>
                                <Side side={side} />
                            </th>
                            <td>{tests}</td>
                            <td>
                                {outcome.wins} / {outcome.losses}
                            </td>
                            <td>
                                <strong>{rate}</strong>
                            </td>
                            <td>
                                <strong className={!net ? '' : net > 0 ? 'st-even' : 'st-odd'}>
                                    {net === null ? '—' : (net < 0 ? '−' : net > 0 ? '+' : '') + dollars(Math.abs(net))}
                                </strong>
                            </td>
                            <td>
                                <div className='st-recent'>
                                    {outcome.recent.length
                                        ? outcome.recent.map((d, j) => (
                                              <span
                                                  key={j}
                                                  data-good={isWin(side, d)}
                                                  title={isWin(side, d) ? localize('Win') : localize('Loss')}
                                              >
                                                  {d}
                                              </span>
                                          ))
                                        : localize('No completed tests')}
                                </div>
                            </td>
                        </tr>
                    );
                })
            ) : (
                <tr>
                    {heading}
                    <td className='st-pending' colSpan={6}>
                        <FeedStatus market={market} />
                    </td>
                </tr>
            )}
        </tbody>
    );
});

function Results({
    markets,
    series,
    settings,
    inspect,
    notify,
}: {
    markets: TVolatilityMarket[];
    series: TMarketData[];
    settings: TSettings;
    inspect: (symbol: string) => void;
    notify: TEntrySound['notify'];
}) {
    const [filter, setFilter] = useState<TSideFilter>('Both');
    const { ranking, leader, entry, live } = rankMarkets(
        series.map(m => (m.state === 'live' ? m.report : null)),
        filter
    );
    const tick = entry && series[entry.index].matchTick;
    const symbol = entry && markets[entry.index].underlying_symbol;
    const side = entry?.side;
    useEffect(() => {
        if (symbol && side && tick) notify(symbol, side, tick.epoch, tick.validUntil);
    }, [notify, symbol, side, tick]);
    return (
        <>
            <MarketOverview markets={markets} leader={leader} entry={entry} live={live} />
            <section className='st-card st-results'>
                <div className='st-head'>
                    <h3>
                        <Icon name='table' />
                        {localize('Market rankings')}
                    </h3>
                    <span>
                        {localize('{{count}} markets', { count: markets.length })} · {localize('Break-even')}{' '}
                        {breakEven(settings)}
                    </span>
                    <div className='st-switch' role='group' aria-label={localize('Show results for')}>
                        {(['Both', ...SIDES] as const).map(side => (
                            <button
                                type='button'
                                key={side}
                                aria-pressed={filter === side}
                                onClick={() => setFilter(side)}
                            >
                                {localize(side)}
                            </button>
                        ))}
                    </div>
                </div>
                <div className='st-ranking-info'>
                    {filter === 'Both'
                        ? localize('Each market ranks by its higher win rate across Even and Odd.')
                        : localize('Ranked by {{side}} win rate.', { side: localize(filter) })}{' '}
                    {localize('More tests break ties. Past results cannot predict the next tick.')}
                </div>
                <div
                    className='st-scroll'
                    key={filter}
                    tabIndex={0}
                    role='region'
                    aria-label={localize('Market results')}
                >
                    <table>
                        <thead>
                            <tr>
                                <th>
                                    {localize('Rank')} · {localize('Market')}
                                </th>
                                <th>{localize('Side')}</th>
                                <th>{localize('Tests')}</th>
                                <th>{localize('Wins / losses')}</th>
                                <th aria-sort='descending'>
                                    <span className='st-sort'>
                                        {localize('Win rate')} <Icon name='down' />
                                    </span>
                                </th>
                                <th>{localize('Net P&L')}</th>
                                <th>
                                    {localize('Last 8 digits')}{' '}
                                    <span className='st-key'>
                                        <i />
                                        {localize('Win')}
                                        <i />
                                        {localize('Loss')}
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        {ranking.map(({ index: i, tests, side }, position) => (
                            <MarketRows
                                key={markets[i].underlying_symbol}
                                marketInfo={markets[i]}
                                market={series[i]}
                                rank={tests ? position + 1 : null}
                                best={side}
                                entrySide={entry?.index === i ? entry.side : undefined}
                                inspect={inspect}
                                filter={filter}
                                settings={settings}
                            />
                        ))}
                    </table>
                </div>
            </section>
        </>
    );
}

const MarketDetails = memo(function MarketDetails({ market }: { market: TMarketData }) {
    return market.state === 'live' && market.report ? (
        <div className='st-pair'>
            <Distribution report={market.report} />
            <EntryChecks report={market.report} />
        </div>
    ) : (
        <div className='st-card st-loading' role='status'>
            <FeedStatus market={market} />
        </div>
    );
});

export default function StrategyTester({ sound }: { sound: TEntrySound }) {
    const { feed, isConnected } = usePublicMarketFeed();
    const { markets, series } = useMarkets(feed, isConnected);
    const [symbol, setSymbol] = useState('1HZ10V');
    const current = Math.max(
        0,
        markets.findIndex(m => m.underlying_symbol === symbol)
    );
    const [settings, setSettings] = useState(INITIAL);
    const [open, setOpen] = useState(false);
    const market = series[current];
    const top = useRef<HTMLDivElement>(null);
    const details = useRef<HTMLDivElement>(null);
    const inspect = useCallback((next: string) => {
        setSymbol(next);
        details.current?.focus({ preventScroll: true });
        details.current?.scrollIntoView({ block: 'start' });
    }, []);
    return (
        <div className='mw-strategy-tester' ref={top}>
            <div className='st-toolbar'>
                <div className='st-summary'>
                    <h2>
                        {localize('Even & Odd')} <span>{localize('Simulation')}</span>
                    </h2>
                    <div>
                        1 {localize('tick')} · {dollars(settings.stake)} {localize('stake')} · {dollars(settings.gain)}{' '}
                        {localize('profit per win')}
                    </div>
                </div>
                <span className='st-history-size'>
                    <Icon name='clock' />
                    {localize('Up to {{count}} ticks per market', { count: HISTORY_SIZE.toLocaleString('en-US') })}
                </span>
                <SoundControl sound={sound} />
                <button type='button' className='st-primary' onClick={() => setOpen(true)}>
                    <Icon name='settings' />
                    {localize('Test settings')}
                </button>
            </div>
            {!isConnected ? (
                <div className='st-card st-loading' role='status'>
                    {localize('Waiting for the market feed…')}
                </div>
            ) : (
                <>
                    <Results
                        markets={markets}
                        series={series}
                        settings={settings}
                        inspect={inspect}
                        notify={sound.notify}
                    />
                    <div className='st-detail-title' tabIndex={-1} ref={details}>
                        <h3>{localize('Market details')}</h3>
                        <label className='st-picker'>
                            <Icon name='market' />
                            <select
                                aria-label={localize('Select market')}
                                value={markets[current].underlying_symbol}
                                onChange={e => setSymbol(e.target.value)}
                            >
                                <MarketOptions symbols={markets} />
                            </select>
                        </label>

                        <button
                            type='button'
                            className='st-back'
                            onClick={() => top.current?.scrollIntoView({ block: 'start' })}
                        >
                            <Icon name='up' />
                            {localize('Back to rankings')}
                        </button>
                    </div>
                    <MarketDetails market={market} />
                </>
            )}
            <div className='st-note'>
                <Icon name='info' />
                {localize(
                    'Simulated results use up to {{count}} recent ticks per market. Each match tests the following tick. No trades are placed.',
                    { count: HISTORY_SIZE.toLocaleString('en-US') }
                )}
            </div>
            {open && (
                <Settings
                    initial={settings}
                    apply={values => {
                        setSettings(values);
                        setOpen(false);
                    }}
                    close={() => setOpen(false)}
                />
            )}
        </div>
    );
}
