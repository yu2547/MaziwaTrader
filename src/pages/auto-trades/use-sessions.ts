import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api_base, observer as events } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { feedConnectionState$ } from '@/utils/market-data/public-market-feed';
import useManualTrade from '../bulk-trader/use-manual-trade';
import { type Card } from './cards';
import { type Account, checkSocket, createSessions, type Status } from './sessions';

export default function useSessions(cards: Card[]) {
    const { client, oauth_session, run_panel } = useStore() ?? {};
    const { placeTrades } = useManualTrade();
    const [statuses, setStatuses] = useState<Record<string, Status | undefined>>({});
    const account = (): Account => {
        if (oauth_session?.is_authenticated) {
            return { id: oauth_session.account_id, currency: oauth_session.currency, kind: oauth_session.account_type };
        }
        return {
            id: client?.is_logged_in ? client.loginid : '',
            kind: client?.is_virtual ? 'demo' : 'real',
            currency: (client?.currency as string) || '',
        };
    };
    const selected = account();
    const latest = useRef({ account, placeTrades, cards });
    useLayoutEffect(() => {
        latest.current = { account, placeTrades, cards };
    });
    const [sessions] = useState(() => createSessions({
        now: () => Date.now(),
        account: () => latest.current.account(),
        online: () => !document.hidden && feedConnectionState$.getValue() === 'open',
        authorized: a => Boolean(api_base.is_authorized) && checkSocket(a, api_base.account_info) &&
            (!api_base.is_otp_transport || api_base.account_id === a.id),
        place: (...args) => latest.current.placeTrades(...args),
        update: (id, status) => setStatuses(previous => ({ ...previous, [id]: status })),
    }));
    const stale = useCallback((symbol: string) => {
        latest.current.cards.forEach(c => {
            if (c.symbol === symbol) sessions.stop(c.id, 'Stopped. Price updates paused.');
        });
    }, [sessions]);

    useLayoutEffect(() => {
        if (!run_panel) return;
        // Keep the card grid visible on entry. The existing panel remains available via its handle.
        run_panel.toggleDrawer(false);
    }, [run_panel]);

    const reset = useCallback(() => {
        sessions.clear();
        setStatuses({});
    }, [sessions]);
    useLayoutEffect(reset, [reset, selected.id, selected.kind, selected.currency]);

    useLayoutEffect(() => {
        const stop = () => sessions.stopAll('Stopped. Start again to continue.');
        const visibility = () => { if (document.hidden) stop(); };
        const connection = feedConnectionState$.subscribe(state => { if (state !== 'open') stop(); });
        const timer = setInterval(sessions.check, 1000);
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('pagehide', stop);
        return () => {
            sessions.clear();
            clearInterval(timer);
            document.removeEventListener('visibilitychange', visibility);
            window.removeEventListener('pagehide', stop);
            connection.unsubscribe();
        };
    }, [sessions]);

    // The previous route can release all contract listeners during passive
    // cleanup. Subscribe after that cleanup and after the order hook mounts.
    useEffect(() => {
        events.register('bot.contract', sessions.settle);
        return () => { events.unregister('bot.contract', sessions.settle); };
    }, [sessions, selected.id, selected.kind]);

    const dismiss = (id: string) => setStatuses(prev =>
        prev[id] && !prev[id]?.pending && !prev[id]?.running ? { ...prev, [id]: undefined } : prev);
    return { statuses, sessions, account: selected, stale, reset, dismiss };
}
