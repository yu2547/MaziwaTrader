import React from 'react';
import type { TStrategy } from '@/types/strategy.types';

const RECENT_WINDOW = 5 * 60 * 1000;

// The same workspaces back Bot Builder's Recent tab. Only expire the dashboard rows.
export function useRecentBots(bots: readonly TStrategy[], activeId?: string) {
    const [trackedId, setTrackedId] = React.useState(activeId);
    const [stoppedAt, setStoppedAt] = React.useState(() => new Map<string, number>());
    const [refreshCount, refresh] = React.useReducer((n: number) => n + 1, 0);

    // A run can outlast the original load timestamp. Give it a fresh window on stop.
    React.useEffect(() => {
        if (trackedId === activeId) return;
        if (trackedId) {
            const now = Date.now();
            setStoppedAt(previous => {
                const next = new Map([...previous].filter(([, time]) => time > now - RECENT_WINDOW));
                next.set(trackedId, now);
                return next;
            });
        }
        setTrackedId(activeId);
    }, [activeId, trackedId]);

    const now = Date.now();
    let nextExpiry = Infinity;
    const visible: { bot: TStrategy; index: number }[] = [];
    bots.forEach((bot, index) => {
        if (!bot.id || (bot.id !== activeId && bot.id !== trackedId)) {
            const lastUse = Math.max(Number(bot.timestamp) || 0, stoppedAt.get(bot.id) ?? 0);
            if (lastUse <= now - RECENT_WINDOW || lastUse > now) return;
            nextExpiry = Math.min(nextExpiry, lastUse + RECENT_WINDOW);
        }
        // Preserve the original index so expiry never auto-selects another workspace.
        visible.push({ bot, index });
    });

    React.useEffect(() => {
        if (!Number.isFinite(nextExpiry)) return;
        const timer = window.setTimeout(refresh, Math.max(0, nextExpiry - Date.now()));
        // Mobile browsers can suspend timers while the page is in the background.
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('pageshow', refresh);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', refresh);
            window.removeEventListener('pageshow', refresh);
        };
    }, [nextExpiry, refreshCount]);

    return visible;
}
