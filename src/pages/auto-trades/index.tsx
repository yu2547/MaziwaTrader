import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { type Card, DEFAULT_CARDS, parseCards, serialize, validateCard } from './cards';
import { Dialog, Icon } from './controls';
import { CardSettings, ConfirmReal, DisplaySettings } from './dialogs';
import { type Account, sameAccount } from './sessions';
import TradeCard from './trade-card';
import useMarkets from './use-markets';
import useSessions from './use-sessions';
import './auto-trades.scss';

const KEY = 'mw.auto-trades.v1';

function initialCards() {
    try {
        const saved = localStorage.getItem(KEY);
        if (saved) return parseCards(saved);
    } catch {
        // Keep the editor usable when browser storage is restricted.
    }
    return DEFAULT_CARDS;
}

type Popup = { kind: 'display' } | { kind: 'card'; card: Card } |
    { kind: 'confirm'; card: Card; account: Account } | { kind: 'import'; cards: Card[] };

function download(cards: Card[]) {
    const url = URL.createObjectURL(new Blob([serialize(cards)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'auto-trader-cards.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const AutoTrades = observer(() => {
    const [cards, setCards] = useState<Card[]>(initialCards);
    const [popup, setPopup] = useState<Popup | null>(null);
    const [notice, setNotice] = useState('');
    const [reading, setReading] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const { account, sessions, statuses, stale, reset, dismiss } = useSessions(cards);
    const { isConnected, markets, streams } = useMarkets(cards, sessions.tick, stale);
    const active = Object.values(statuses).filter(s => s?.running);
    const busy = active.length > 0 || Object.values(statuses).some(s => s?.pending);
    const visible = cards.filter(c => c.visible);
    const valid = cards.every(c => !validateCard(c));
    const close = () => setPopup(null);
    const edit = (next: Card) => {
        if (statuses[next.id]?.running || statuses[next.id]?.pending) return;
        if (statuses[next.id]) dismiss(next.id);
        setCards(previous => previous.map(c => c.id === next.id ? next : c));
        setNotice('');
        close();
    };

    useEffect(() => {
        if (valid) {
            try {
                localStorage.setItem(KEY, serialize(cards));
            } catch {
                setNotice('Settings could not be saved on this device. Use Download bot to keep them.');
            }
        }
    }, [cards, valid]);

    useEffect(() => {
        if (popup?.kind === 'confirm' && !sameAccount(popup.account, account)) {
            setPopup(null);
            setNotice('Account changed. Start again to confirm the new account.');
        }
    }, [account.id, account.currency, account.kind, popup]);

    useEffect(() => {
        for (const c of cards) {
            if (!markets.some(m => m.symbol === c.symbol)) sessions.stop(c.id, 'Stopped. Market unavailable.');
        }
    }, [markets, cards, sessions]);

    async function upload(file: File) {
        if (busy || reading) return;
        setReading(true);
        try {
            if (file.size > 100_000) throw Error();
            const next = parseCards(await file.text());
            setPopup({ kind: 'import', cards: next });
        } catch {
            setNotice('Upload failed. Choose a valid six-card JSON file under 100 KB. Your settings are unchanged.');
        } finally {
            setReading(false);
        }
    }

    function replaceAll(next: Card[]) {
        if (busy) return;
        reset();
        setCards(next);
        setNotice('');
        close();
    }

    function start(card: Card, confirmed?: { account: Account; limit: number }) {
        close();
        if (!account.id || !account.currency || !['real', 'demo'].includes(account.kind)) {
            setNotice('Log in and select a demo or real account before starting.');
        } else if (!isConnected || !streams[card.symbol]?.live || !markets.some(m => m.symbol === card.symbol)) {
            setNotice('Wait for a live digit on the selected market, then start again.');
        } else if (!confirmed && account.kind === 'real') {
            setNotice('');
            setPopup({ kind: 'confirm', card, account });
        } else if (cards.includes(card)) {
            setNotice(sessions.start(card, confirmed && { ...confirmed, card }));
        }
    }

    return (
        <section className='mw-auto-trades' aria-label='Auto Trades'>
            <div className='at-bar'>
                <div>
                    <h1>Auto Trader cards</h1>
                    <span>{visible.length} of {cards.length} visible{account.id && ['real', 'demo'].includes(account.kind)
                        ? ' · ' + (account.kind === 'real' ? 'Real' : 'Demo') + ' · ' + account.currency : ''}
                        {active.length ? ' · ' + active.length + ' running' : ''}
                    </span>
                </div>
                {active.length > 0 && (
                    <button type='button' className='at-stop-all' onClick={() => sessions.stopAll()}>
                        <Icon name='stop' />Stop all
                    </button>
                )}
                <div className='at-tools'>
                    <button type='button' disabled={busy || reading} onClick={() => setPopup({ kind: 'display' })}>
                        <Icon name='settings' />Settings
                    </button>
                    <button type='button' disabled={!valid} onClick={() => download(cards)}>
                        <Icon name='download' />Download bot
                    </button>
                    <button type='button' disabled={busy || reading} onClick={() => input.current?.click()}>
                        <Icon name='upload' />Upload bot
                    </button>
                    <input type='file' ref={input} hidden accept='.json,application/json' aria-label='Upload card file'
                        onChange={e => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) void upload(file);
                        }} />
                </div>
            </div>
            {notice && <div role='alert' className='at-notice'>
                {notice}
                <button className='at-icon' aria-label='Dismiss' onClick={() => setNotice('')}><Icon name='cross' /></button>
            </div>}
            <div className='at-grid'>
                {visible.map(card => (
                    <TradeCard key={card.id} card={card} stream={streams[card.symbol]} markets={markets}
                        status={statuses[card.id]} connected={isConnected} currency={account.currency} update={edit}
                        settings={() => setPopup({ kind: 'card', card })} start={() => start(card)}
                        stop={() => sessions.stop(card.id)} />
                ))}
            </div>
            {popup?.kind === 'display' && <DisplaySettings cards={cards} apply={replaceAll} close={close} />}
            {popup?.kind === 'card' && <CardSettings card={popup.card} apply={edit} close={close} />}
            {popup?.kind === 'confirm' && sameAccount(popup.account, account) && (
                <ConfirmReal card={popup.card} account={popup.account} close={close}
                    other={active.reduce((total, s) => total + (s?.limit ? s.limit - s.spent : 0), 0)}
                    confirm={limit => start(popup.card, { account: popup.account, limit })} />
            )}
            {popup?.kind === 'import' && (
                <Dialog title='Load Auto Trader cards?' close={close}>
                    <p>This replaces all six cards and their settings. Each card will be stopped.</p>
                    <div className='at-actions'>
                        <button type='button' onClick={close}>Cancel</button>
                        <button type='button' className='at-confirm' disabled={busy} onClick={() => replaceAll(popup.cards)}>
                            Load settings
                        </button>
                    </div>
                </Dialog>
            )}
        </section>
    );
});

export default AutoTrades;
