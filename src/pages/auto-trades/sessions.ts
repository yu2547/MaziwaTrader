import { type Card, cents, evaluate, hasBarrier, type Side, type Tick, validateCard } from './cards';
import type { TPlaceTradeParams } from '../bulk-trader/use-manual-trade';

export type Account = { id: string; kind: string; currency: string };
export type Status = { running: boolean; pending: boolean; message: string; spent: number; limit?: number };
type Session = Status & {
    card: Card;
    account: Account;
    lastEpoch: number;
    wait: number;
    deadline: number;
    contractId?: number;
};
type Approval = { account: Account; card: Card; limit: number };
type Trade = (params: TPlaceTradeParams, count: number, accepted: (id: number) => void, canBuy: () => boolean) => Promise<number>;
type Dependencies = {
    account: () => Account;
    authorized: (account: Account) => boolean;
    online: () => boolean;
    place: Trade;
    update: (id: string, status: Status) => void;
    now: () => number;
};

const CONTRACT: Record<Side, string> = {
    Even: 'DIGITEVEN', Odd: 'DIGITODD', Over: 'DIGITOVER', Under: 'DIGITUNDER',
    Rise: 'CALL', Fall: 'PUT', Match: 'DIGITMATCH', Differ: 'DIGITDIFF',
};
const DELAY = { every_trade: 0, after_2: 1, after_5: 4, after_10: 9 };
export const sameAccount = (a: Account, b: Account) =>
    a.id === b.id && a.kind === b.kind && a.currency === b.currency;

export function checkSocket(account: Account, info: unknown) {
    if (!info || typeof info !== 'object') return false;
    const live = info as Record<string, unknown>;
    if (!account.id || live.loginid !== account.id || !account.currency || live.currency !== account.currency) return false;
    const flag = live.is_virtual;
    return account.kind === 'demo' ? flag === 1 || flag === '1' || flag === true :
        account.kind === 'real' && (flag === 0 || flag === '0' || flag === false);
}

export function isFresh(epoch: number, time: number) {
    const age = time - epoch * 1000;
    return Number.isSafeInteger(epoch) && age >= -2000 && age <= 5000;
}

// Each Start grants one in-memory session for this exact card and account.
// Each session has at most one order in flight, including the settlement wait.
export function createSessions(deps: Dependencies) {
    const sessions = new Map<string, Session>();
    const publish = ({ card, running, pending, message, spent, limit }: Session) =>
        deps.update(card.id, { running, pending, message, spent, limit });
    const current = (s: Session) => sessions.get(s.card.id) === s;
    const active = (s: Session) => current(s) && s.running && deps.online() && sameAccount(s.account, deps.account());
    const fits = (s: Session) => s.limit === undefined || cents(s.card.stake) <= s.limit - s.spent;

    function stop(id: string, why = 'Stopped.') {
        const s = sessions.get(id);
        if (!s?.running) return;
        s.running = false;
        s.message = why + (s.pending ? ' Waiting for the current order.' : '');
        publish(s);
    }

    function start(card: Card, approval?: Approval) {
        const account = deps.account();
        const existing = sessions.get(card.id);
        if (existing?.running || existing?.pending) return 'This card already has an active session or order.';
        if (!account.id || !account.currency || !['real', 'demo'].includes(account.kind)) return 'Log in and select an account.';
        if (!deps.online()) return 'Wait for the market feed to reconnect.';
        const invalid = validateCard(card);
        if (invalid || !card.visible) return invalid || 'Show this card before starting.';
        if (approval && (approval.card !== card || !sameAccount(approval.account, account))) {
            return 'The account or card changed. Review it again.';
        }
        if (account.kind === 'real' && (!approval || !Number.isSafeInteger(approval.limit) || approval.limit < cents(card.stake))) {
            return 'Confirm a real session with a limit of at least one stake.';
        }
        const s: Session = {
            account: { ...account }, card, spent: 0, limit: approval?.limit, running: true, pending: false,
            lastEpoch: 0, wait: 0, deadline: 0, message: 'Waiting for a matching tick.',
        };
        sessions.set(card.id, s);
        publish(s);
        return '';
    }

    function fail(s: Session) {
        s.running = false;
        s.pending = false;
        s.message = 'Stopped. Order unconfirmed. Check Transactions before restarting.';
        publish(s);
    }

    async function submit(s: Session, side: Side, epoch: number) {
        const { card } = s;
        s.pending = true;
        s.deadline = deps.now() + 90000;
        s.message = 'Submitting ' + side + '…';
        publish(s);
        // The order hook calls this guard immediately before sending the buy,
        // including after any asynchronous authentication or account switch.
        let skipped = false;
        const canBuy = () => {
            if (!active(s) || !s.pending || s.contractId || !fits(s) || !deps.authorized(s.account)) return false;
            skipped = s.lastEpoch !== epoch || !isFresh(epoch, deps.now());
            return !skipped;
        };
        const accepted = (id: number) => {
            if (!current(s) || !s.pending || s.contractId || !Number.isSafeInteger(id) || id <= 0) return;
            s.contractId = id;
            s.spent += cents(card.stake);
            s.message = side + ' trade placed.' + (s.running ? '' : ' Stopped.');
            if (s.running && !fits(s)) {
                s.running = false;
                s.message += ' Session limit reached.';
            }
            publish(s);
        };
        try {
            const count = await deps.place({
                contract_type: CONTRACT[side], symbol: card.symbol, duration: card.ticks, stake: card.stake,
                ...(hasBarrier(card.kind) ? { barrier: card.barrier } : {}), direct_buy: true,
            }, 1, accepted, canBuy);
            if (!current(s) || !s.pending || s.contractId) return;
            // A superseded tick was explicitly blocked before sending. No order
            // was attempted, so the card can wait for the next fresh signal.
            if (skipped && count === 0 && active(s)) {
                s.pending = false;
                s.message = 'Waiting for a fresh matching tick.';
                publish(s);
            } else {
                fail(s);
            }
        } catch {
            if (current(s) && s.pending && !s.contractId) fail(s);
        }
    }

    function tick(data: Tick) {
        if (!isFresh(data.epoch, deps.now()) || data.quotes[data.quotes.length - 1]?.epoch !== data.epoch) return;
        for (const s of sessions.values()) {
            if (!s.running || s.card.symbol !== data.symbol || data.epoch <= s.lastEpoch) continue;
            s.lastEpoch = data.epoch;
            if (!active(s)) {
                stop(s.card.id, 'Stopped. Account or connection changed.');
                continue;
            }
            if (s.pending) continue;
            if (s.wait > 0) {
                s.wait--;
                continue;
            }
            const match = s.card.conditions.find(rule => evaluate(s.card, rule, data).met);
            if (match && fits(s)) void submit(s, match.trade, data.epoch);
        }
    }

    function settle(contract: Record<string, unknown>) {
        if (contract?.is_sold !== 1 && contract?.is_sold !== '1' && contract?.is_sold !== true) return;
        for (const s of sessions.values()) {
            if (!s.pending || !s.contractId || s.contractId !== Number(contract.contract_id) ||
                contract.accountID !== s.account.id || (contract.currency && contract.currency !== s.account.currency)) continue;
            s.contractId = undefined;
            s.pending = false;
            s.wait = DELAY[s.card.reanalyze];
            if (!s.running) s.message = fits(s) ? 'Stopped. Last trade settled.' : 'Session limit reached.';
            publish(s);
        }
    }

    return {
        start, stop, tick, settle,
        stopAll(why?: string) {
            sessions.forEach((_, id) => stop(id, why));
        },
        check() {
            for (const s of sessions.values()) {
                if (s.running && !active(s)) stop(s.card.id, 'Stopped. Account or connection changed.');
                if (s.pending && deps.now() > s.deadline) fail(s);
            }
        },
        clear() {
            sessions.clear();
        },
    };
}
