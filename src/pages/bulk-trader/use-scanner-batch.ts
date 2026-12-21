import { useCallback, useEffect, useRef, useState } from 'react';
import { api_base, observer as globalObserver } from '@/external/bot-skeleton';
import { feedConnectionState$ } from '@/utils/market-data/public-market-feed';
import { isFresh } from './market-matrix';
import { createScannerBatch, TSummary } from './scanner-batch';

export type TScannerAccount = { id: string; kind: string; currency: string };

export function useScannerBatch(account: TScannerAccount, getAccount: () => TScannerAccount) {
    const { id, currency, kind } = account;
    const batch = useRef<ReturnType<typeof createScannerBatch> | null>(null);
    const [waiting, setWaiting] = useState(false);
    const [summary, setSummary] = useState<TSummary | null>(null);
    const [timed_out, setTimedOut] = useState(false);

    const checkResult = useCallback(() => {
        const result = batch.current?.summary();
        if (!result) return;
        batch.current = null;
        setWaiting(false);
        setSummary(result);
    }, []);

    useEffect(() => {
        setWaiting(false);
        setSummary(null);
        setTimedOut(false);
        const onContract = (contract: Record<string, unknown>) => {
            if (!batch.current) return;
            batch.current.settle(contract);
            checkResult();
        };
        globalObserver.register('bot.contract', onContract);
        return () => {
            batch.current = null;
            globalObserver.unregister('bot.contract', onContract);
        };
    }, [id, currency, kind, checkResult]);

    useEffect(() => {
        if (!waiting) return;
        const timeout = setTimeout(() => {
            if (!batch.current) return;
            batch.current = null;
            setWaiting(false);
            setTimedOut(true);
        }, 90000);
        return () => clearTimeout(timeout);
    }, [waiting]);

    const start = (requested: number, epoch: number) => {
        if (batch.current || !id || !currency || (kind !== 'real' && kind !== 'demo')) return null;
        const current = createScannerBatch(id, currency, requested);
        batch.current = current;
        setWaiting(true);
        setTimedOut(false);
        return {
            add: current.add,
            // Called by the shared order handler after connection setup, just
            // before sending each buy. Check the socket as well as the header.
            canBuy: () => {
                const selected = getAccount();
                const live = api_base.account_info as {
                    loginid?: string;
                    currency?: string;
                    is_virtual?: boolean | number | string;
                };
                // Missing or blank flags must never be interpreted as a real account.
                const flag = live?.is_virtual;
                const matchesKind = kind === 'demo'
                    ? flag === 1 || flag === true || flag === '1'
                    : flag === 0 || flag === false || flag === '0';
                return (
                    batch.current === current &&
                    selected.id === id &&
                    selected.kind === kind &&
                    selected.currency === currency &&
                    live?.loginid === id &&
                    live.currency === currency &&
                    matchesKind &&
                    feedConnectionState$.getValue() === 'open' &&
                    !document.hidden &&
                    isFresh(epoch)
                );
            },
            finish: (opened: number) => {
                if (batch.current !== current) return;
                if (opened === 0) {
                    batch.current = null;
                    setWaiting(false);
                    return;
                }
                current.finish(opened);
                checkResult();
            },
        };
    };

    return { start, waiting, timed_out, summary, dismiss: () => setSummary(null) };
}
