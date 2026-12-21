import { useState } from 'react';
import { type Card, cents, DEFAULT_CARDS, hasBarrier, isPercent, marketName, MAX_LOOKBACK, RECHECK } from './cards';
import { Dialog, NumberBox } from './controls';
import type { Account } from './sessions';

type Actions = { close: () => void };
function Footer({ close, disabled, label = 'Save settings' }: Actions & { disabled?: boolean; label?: string }) {
    return (
        <div className='at-actions'>
            <button type='button' onClick={close}>Cancel</button>
            <button type='submit' disabled={disabled} className='at-confirm'>{label}</button>
        </div>
    );
}

export function DisplaySettings({ cards, apply, close }: Actions & { cards: Card[]; apply: (cards: Card[]) => void }) {
    const [list, setList] = useState(cards);
    return (
        <Dialog title='Auto Trader cards' close={close}>
            <form onSubmit={e => { e.preventDefault(); apply(list); }}>
                <p>Choose which cards to show. Unpin a card to hide it.</p>
                <div className='at-list'>
                    {list.map(c => (
                        <label key={c.id}>
                            <input type='checkbox' checked={c.visible} disabled={c.pinned}
                                onChange={() => setList(list.map(row => row === c ? { ...c, visible: !c.visible } : row))} />
                            {c.title}
                            {c.pinned && <small>Pinned</small>}
                        </label>
                    ))}
                </div>
                <button type='button' className='at-text' onClick={() => setList(DEFAULT_CARDS)}>Restore all defaults</button>
                <Footer close={close} disabled={!list.some(c => c.visible)} />
            </form>
        </Dialog>
    );
}

export function CardSettings({ card, apply, close }: Actions & { card: Card; apply: (card: Card) => void }) {
    const [draft, setDraft] = useState(card);
    const change = (values: Partial<Card>) => setDraft({ ...draft, ...values });
    return (
        <Dialog title={card.title} close={close}>
            <form onSubmit={e => { e.preventDefault(); apply(draft); }}>
                <p>Conditions run from top to bottom. Only the first match can open a trade. The card waits for settlement before trading again.</p>
                {hasBarrier(card.kind) &&
                    <label>Prediction digit
                        <NumberBox label='Prediction digit' value={draft.barrier} min={0} max={9}
                            change={barrier => change({ barrier })} />
                    </label>}
                {isPercent(card.kind) && draft.conditions.map((r, i) => (
                    <label key={r.id}>Condition {i + 1} · number of digits
                        <NumberBox label={'Sample ' + (i + 1)} min={1} max={MAX_LOOKBACK} value={r.lookback}
                            change={lookback => change({ conditions: draft.conditions.map(x => x === r ? { ...r, lookback } : x) })} />
                    </label>
                ))}
                <label>Duration in ticks
                    <NumberBox label='Duration in ticks' value={draft.ticks} min={1} max={10} change={ticks => change({ ticks })} />
                </label>
                <label>Stake per trade
                    <NumberBox label='Stake per trade' value={draft.stake} min={0.35} step={0.01} change={stake => change({ stake })} />
                </label>
                <button type='button' className='at-text' onClick={() => setDraft(DEFAULT_CARDS.find(c => c.id === card.id)!)}>
                    Restore card defaults
                </button>
                <Footer close={close} />
            </form>
        </Dialog>
    );
}

export function ConfirmReal({ card, account, other, confirm, close }: Actions & {
    card: Card; account: Account; other: number; confirm: (limit: number) => void;
}) {
    const [amount, setAmount] = useState('');
    const stake = cents(card.stake);
    const limit = cents(Number(amount));
    const count = Math.floor(limit / stake);
    const { currency } = account;
    return (
        <Dialog title='Confirm real auto trading' close={close}>
            <form onSubmit={e => { e.preventDefault(); if (count > 0) confirm(limit); }}>
                <p><strong>Real account {account.id}</strong> · {currency}</p>
                <div className='at-summary'>
                    <strong>{card.title}</strong>
                    <span>{marketName(card.symbol)} · {card.ticks} {card.ticks === 1 ? 'tick' : 'ticks'} · {card.stake.toFixed(2)} {currency} each</span>
                    {hasBarrier(card.kind) && <span>Prediction digit {card.barrier}</span>}
                    {card.conditions.map((r, i) => (
                        <span key={r.id}>{i + 1}. {isPercent(card.kind)
                            ? r.pattern + ' ' + r.operator + ' ' + r.percent + '% of ' + r.lookback
                            : r.lookback + ' consecutive ' + r.pattern} → {r.trade}</span>
                    ))}
                    <span>First match only · {RECHECK[card.reanalyze]}</span>
                </div>
                <label>Spending limit for this card ({currency})
                    <input aria-label='Session spending limit' type='number' inputMode='decimal' value={amount}
                        step='0.01' min={card.stake} required placeholder={'Minimum ' + card.stake.toFixed(2)}
                        onChange={e => setAmount(e.target.value)} />
                </label>
                {count > 0 && <p>Up to <strong>{count} {count === 1 ? 'trade' : 'trades'}</strong> this session. Winnings do not increase the limit.</p>}
                {other > 0 && <p>Other active cards have separate limits with up to {(other / 100).toFixed(2)} {currency} remaining.</p>}
                <p className='at-warning'>You could lose the full amount staked. Leaving this page stops new entries. Orders already sent may still settle.</p>
                <Footer close={close} label='Confirm & start real trades' disabled={count < 1} />
            </form>
        </Dialog>
    );
}
