import React from 'react';
import type { TStrategy } from '@/types/strategy.types';

const RECENT_WINDOW = 5 * 60 * 1000;
const MAX_VISIBLE_BOTS = 3;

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
    const runningId = activeId || trackedId;
    const candidates = bots
        .map((bot, index) => ({
            bot,
            index,
            active: !!runningId && bot.id === runningId,
            lastUse: Math.max(Number(bot.timestamp) || 0, stoppedAt.get(bot.id) ?? 0),
        }))
        .filter(({ active, lastUse }) => active || (lastUse > now - RECENT_WINDOW && lastUse <= now))
        .sort((a, b) => Number(b.active) - Number(a.active) || b.lastUse - a.lastUse);

    // Each import gets its own workspace ID. Keep the active copy or the newest
    // copy of each named bot, without merging the underlying saved strategies.
    const names = new Set<string>();
    let nextExpiry = Infinity;
    const visible: { bot: TStrategy; index: number }[] = [];
    for (const { bot, index, active, lastUse } of candidates) {
        const name = bot.name?.trim().replace(/\s+/g, ' ').toLowerCase();
        if (name && names.has(name)) continue;
        if (name) names.add(name);
        if (!active) nextExpiry = Math.min(nextExpiry, lastUse + RECENT_WINDOW);
        // Preserve the original index so expiry never auto-selects another workspace.
        visible.push({ bot, index });
        if (visible.length === MAX_VISIBLE_BOTS) break;
    }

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
