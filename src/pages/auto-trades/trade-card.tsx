import { useState } from 'react';
import {
    type Card, type Rule, type Side, DIGITS, KINDS, OPERATORS, RECHECK, MAX_LOOKBACK, MAX_RULES,
    digitsOf, evaluate, isPercent, marketName, newRule, validateCard,
} from './cards';
import { Icon, NumberBox } from './controls';
import type { Status } from './sessions';
import type { Stream } from './use-markets';

type Props = {
    card: Card;
    stream?: Stream;
    markets: { symbol: string; name: string }[];
    connected: boolean;
    status?: Status;
    currency: string;
    update: (next: Card) => void;
    settings: () => void;
    start: () => void;
    stop: () => void;
};

function Condition({ card, rule, index, stream, update, remove }: {
    card: Card; rule: Rule; index: number; stream?: Stream;
    update: (next: Partial<Rule>) => void; remove: () => void;
}) {
    const pct = isPercent(card.kind);
    const digits = card.kind === 'over_under_digits';
    const result = evaluate(card, rule, stream?.live ? stream : undefined);
    const label = (side: Side) => {
        if (pct) return side + '%';
        if (digits) return (side === 'Over' ? 'Greater than ' : 'Less than ') + card.barrier;
        return side;
    };
    return (
        <div className='at-rule'>
            <div className='at-sentence'>
                {pct ? 'If' : 'If the last'}
                {!pct && <>
                    <NumberBox label={'Lookback ' + (index + 1)} min={1} max={MAX_LOOKBACK} value={rule.lookback}
                        change={lookback => update({ lookback })} />
                    {card.kind === 'rise_fall' ? 'moves are' : 'digits are'}
                </>}
                <select aria-label={'Pattern ' + (index + 1)} value={rule.pattern}
                    onChange={e => update({ pattern: e.target.value as Side })}>
                    {KINDS[card.kind].map(side => <option key={side} value={side}>{label(side)}</option>)}
                </select>
                {pct && <>
                    <select aria-label={'Comparison ' + (index + 1)} value={rule.operator}
                        onChange={e => update({ operator: e.target.value as Rule['operator'] })}>
                        {OPERATORS.map(op => <option key={op}>{op}</option>)}
                    </select>
                    <NumberBox label={'Percentage ' + (index + 1)} min={0} max={100} step={0.01} value={rule.percent}
                        change={percent => update({ percent })} /> %
                </>}
                <span className='at-action'>
                    Then trade
                    <select aria-label={'Trade ' + (index + 1)} value={rule.trade}
                        onChange={e => update({ trade: e.target.value as Side })}>
                        {KINDS[card.kind].map(side => <option key={side}>{side}</option>)}
                    </select>
                </span>
                {digits && <span className='at-prediction'>prediction <b>{card.barrier}</b></span>}
            </div>
            <span className='at-rule-end'>
                <span className={result.met ? 'at-met' : 'at-unmet'} title={pct && result.percent !== null
                    ? result.percent.toFixed(2) + '% in the last ' + rule.lookback + ' digits' : undefined}>
                    {result.met ? 'Met' : 'Not met'}
                </span>
                {card.conditions.length > 1 &&
                    <button type='button' aria-label={'Remove condition ' + (index + 1)} onClick={remove}><Icon name='cross' /></button>}
            </span>
        </div>
    );
}

function MarketData({ card, stream, change }: { card: Card; stream?: Stream; change: (barrier: number) => void }) {
    const [expanded, setExpanded] = useState(false);
    if (card.kind === 'over_under_digits') return (
        <div className='at-digits' role='group' aria-label='Prediction'>
            {DIGITS.map(n => (
                <button key={n} type='button' aria-pressed={n === card.barrier} onClick={() => change(n)}>{n}</button>
            ))}
        </div>
    );
    if (isPercent(card.kind)) {
        const first = card.conditions[0];
        const left = KINDS[card.kind][0];
        const right = KINDS[card.kind][1];
        const a = evaluate(card, { ...first, pattern: left }, stream).percent;
        const b = evaluate(card, { ...first, pattern: right }, stream).percent;
        return (
            <div className='at-percentages'>
                {a !== null && b !== null ? <>
                    <span>{left} {a.toFixed(1)}%</span>
                    <div className='at-meter'>
                        <i style={{ width: a + '%' }} /><i style={{ width: b + '%' }} />
                    </div>
                    <span>{right} {b.toFixed(1)}%</span>
                    <span>· {first.lookback} ticks{left === 'Over' ? ' · ' + card.barrier : ''}</span>
                </> : 'Waiting for data'}
            </div>
        );
    }
    const digits = stream ? digitsOf(stream, expanded ? 50 : 12) : [];
    return (
        <div className='at-history'>
            <span>{digits.length ? digits.join(' ') : 'No data'}</span>
            <button type='button' aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? 'Show less' : 'Show more'}
            </button>
        </div>
    );
}

export default function TradeCard({ card, stream, markets, connected, status, currency, update, settings, start, stop }: Props) {
    const { id, kind, conditions, barrier, title, symbol } = card;
    const patch = (changes: Partial<Card>) => update({ ...card, ...changes });
    const error = validateCard(card);
    const blocked = Boolean(status?.running || status?.pending);
    const digit = stream && digitsOf(stream, 1)[0];
    const available = markets.some(m => m.symbol === symbol);
    const live = connected && stream?.live && available;
    const add = () => {
        const key = DIGITS.find(n => n > 0 && !conditions.some(r => r.id === 'c' + n));
        if (key && conditions.length < MAX_RULES) patch({ conditions: [...conditions, newRule(kind, 'c' + key)] });
    };
    return (
        <article className='at-card' aria-labelledby={'at-name-' + id} style={{ borderTopColor: card.accent }}>
            <div className='at-heading'>
                <span className='at-emblem' aria-hidden='true'><i /><i /></span>
                <h2 id={'at-name-' + id}>{title}</h2>
                {kind === 'matches' && <span className='at-target'>Digit {barrier}</span>}
                <button type='button' className='at-icon at-pin' aria-pressed={card.pinned} disabled={blocked}
                    title={card.pinned ? 'Unpin card' : 'Pin card'} aria-label={card.pinned ? 'Unpin card' : 'Pin card'}
                    onClick={() => patch({ pinned: !card.pinned })}
                    style={{ color: card.pinned ? card.accent : undefined }}>
                    <Icon name='pin' />
                </button>
            </div>
            <fieldset disabled={blocked}>
                <label className='at-label' htmlFor={'at-market-' + id}>Select market</label>
                <div className='at-market'>
                    <select id={'at-market-' + id} value={symbol} onChange={e => patch({ symbol: e.target.value })}>
                        {!available && <option value={symbol}>{marketName(symbol)} (unavailable)</option>}
                        {markets.map(m => <option key={m.symbol} value={m.symbol}>{m.name}</option>)}
                    </select>
                    <span className='at-tick' aria-label='Last digit'>
                        {!available ? 'Closed' : !connected ? 'Offline' : live ? digit : stream && !stream.live && !stream.quotes.length ? 'Waiting' : 'Loading…'}
                    </span>
                </div>
            </fieldset>
            <fieldset disabled={blocked && kind === 'over_under_digits'}>
                <MarketData card={card} stream={stream} change={barrier => patch({ barrier })} />
            </fieldset>
            <fieldset className='at-rules' disabled={blocked}>
                <span className='at-label'>Condition</span>
                {conditions.map((rule, i) => (
                    <Condition key={rule.id} rule={rule} card={card} index={i} stream={live ? stream : undefined}
                        update={change => patch({ conditions: conditions.map(r => r === rule ? { ...r, ...change } : r) })}
                        remove={() => patch({ conditions: conditions.filter(r => r !== rule) })} />
                ))}
                <button type='button' className='at-add' onClick={add} disabled={conditions.length >= MAX_RULES}>
                    <Icon name='plus' />Add condition
                </button>
            </fieldset>
            <fieldset className='at-ticket' disabled={blocked}>
                <label className='at-recheck'>
                    Re-Analyze after
                    <select value={card.reanalyze} onChange={e => patch({ reanalyze: e.target.value as Card['reanalyze'] })}>
                        {Object.entries(RECHECK).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
                    </select>
                </label>
                <div className='at-fields'>
                    <label><span className='at-label'>Ticks</span>
                        <NumberBox label='Ticks' min={1} max={10} value={card.ticks} change={ticks => patch({ ticks })} />
                    </label>
                    <label><span className='at-label'>Stake</span>
                        <NumberBox label='Stake' min={0.35} step={0.01} value={card.stake} change={stake => patch({ stake })} />
                    </label>
                    <div>
                        <span className='at-label'>Settings</span>
                        <button type='button' className='at-icon' aria-label={title + ' settings'} onClick={settings}>
                            <Icon name='settings' />
                        </button>
                    </div>
                </div>
            </fieldset>
            <div className='at-foot'>
                {(error || status || !available) && (
                    <div className={'at-note' + (error || !available ? ' at-error' : '')} role='status'>
                        {error || (!available ? 'Choose an open market.' : status?.message)}
                        {status?.limit !== undefined && <span>
                            {(status.spent / 100).toFixed(2)} / {(status.limit / 100).toFixed(2)} {currency}
                        </span>}
                    </div>
                )}
                <button type='button' className={'at-start' + (status?.running ? ' at-stop' : '')}
                    disabled={!status?.running && (Boolean(error) || !available || status?.pending)}
                    onClick={status?.running ? stop : start}>
                    <Icon name={status?.running ? 'stop' : 'start'} />
                    {status?.running ? 'Stop Auto Trading' : status?.pending ? 'Waiting for settlement' : 'Start Auto Trading'}
                </button>
            </div>
        </article>
    );
}
