import React from 'react';
import type { TStrategy } from '@/types/strategy.types';

const RECENT_WINDOW = 3 * 60 * 1000;
const MAX_VISIBLE_BOTS = 3;

// The same workspaces back Bot Builder's Recent tab. Only expire the dashboard rows.
export function useRecentBots(bots: readonly TStrategy[], activeId?: string, onDashboard = true) {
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
    const visible: { bot: TStrategy; index: number; secondsLeft: number | null }[] = [];
    for (const { bot, index, active, lastUse } of candidates) {
        const name = bot.name?.trim().replace(/\s+/g, ' ').toLowerCase();
        if (name && names.has(name)) continue;
        if (name) names.add(name);
        const expiresAt = lastUse + RECENT_WINDOW;
        if (!active) nextExpiry = Math.min(nextExpiry, expiresAt);
        // Preserve the original index so expiry never auto-selects another workspace.
        visible.push({ bot, index, secondsLeft: active ? null : Math.ceil((expiresAt - now) / 1000) });
        if (visible.length === MAX_VISIBLE_BOTS) break;
    }

    const hasCountdown = Number.isFinite(nextExpiry);
    React.useEffect(() => {
        if (!onDashboard || !hasCountdown) return;
        // A suspended phone tab may resume before its next scheduled timer.
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('pageshow', refresh);
        window.addEventListener('focus', refresh);
        return () => {
            document.removeEventListener('visibilitychange', refresh);
            window.removeEventListener('pageshow', refresh);
            window.removeEventListener('focus', refresh);
        };
    }, [hasCountdown, onDashboard]);

    React.useEffect(() => {
        if (!Number.isFinite(nextExpiry)) return;
        // Share one timer across rows. Only tick every second while the list is visible.
        const remaining = Math.max(0, nextExpiry - Date.now());
        const delay = onDashboard && !document.hidden ? Math.min(1000, remaining) : remaining;
        const timer = window.setTimeout(refresh, delay);
        return () => window.clearTimeout(timer);
    }, [nextExpiry, onDashboard, refreshCount]);

    return visible;
}
