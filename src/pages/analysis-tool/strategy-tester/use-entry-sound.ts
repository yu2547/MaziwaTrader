import { useCallback, useEffect, useRef, useState } from 'react';
import type { TSide } from './model';

const MUTE_KEY = 'mw.strategy-tester.muted';
type TSoundState = 'on' | 'off' | 'loading' | 'blocked' | 'failed' | 'unavailable';

async function loadClip(audio: AudioContext, side: TSide) {
    const response = await fetch(`/sounds/strategy-tester-${side.toLowerCase()}.mp3`);
    if (!response.ok) throw new Error('Entry sound unavailable');
    return audio.decodeAudioData(await response.arrayBuffer());
}

export default function useEntrySound(active: boolean) {
    const context = useRef<AudioContext | null>(null);
    const clips = useRef<Record<TSide, AudioBuffer> | null>(null);
    const [state, setState] = useState<TSoundState>('blocked');
    const loading = state === 'loading';
    const seen = useRef(new Map<string, number>());

    const release = useCallback(() => {
        const audio = context.current;
        context.current = null;
        clips.current = null;
        if (!audio) return;
        audio.onstatechange = null;
        if (audio.state !== 'closed') void audio.close().catch(() => {});
    }, []);

    useEffect(() => {
        if (!active) {
            setState('blocked');
            return;
        }
        const ticks = seen.current;
        return () => {
            release();
            ticks.clear();
        };
    }, [active, release]);

    // Run synchronously in the desktop tab click, before the lazy view loads.
    function enable() {
        const Ctor =
            window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) {
            setState('unavailable');
            return;
        }
        try {
            const fresh = !context.current;
            const audio = context.current ?? new Ctor();
            context.current = audio;
            const sync = () => {
                if (audio !== context.current) return;
                setState(audio.state !== 'running' ? 'blocked' : clips.current ? 'on' : 'loading');
                if (audio.state === 'closed') release();
            };
            audio.onstatechange = sync;
            sync();
            if (audio.state !== 'running') void audio.resume().then(sync, sync);
            // Fetch once on desktop activation so the tick handler needs no network round trip.
            if (fresh) {
                void Promise.all([loadClip(audio, 'Even'), loadClip(audio, 'Odd')])
                    .then(([Even, Odd]) => {
                        if (audio !== context.current) return;
                        clips.current = { Even, Odd };
                        sync();
                    })
                    .catch(() => {
                        if (audio !== context.current) return;
                        release();
                        setState('failed');
                    });
            }
        } catch {
            release();
            setState('blocked');
        }
    }

    function open() {
        try {
            if (localStorage.getItem(MUTE_KEY) === '1') {
                setState('off');
                return;
            }
        } catch {
            // The sound control still works when storage is disabled.
        }
        enable();
    }

    function toggle() {
        const mute = state === 'on' || loading;
        if (mute) {
            release();
            setState('off');
        } else enable();
        try {
            localStorage.setItem(MUTE_KEY, mute ? '1' : '0');
        } catch {
            // Keep the preference for this session.
        }
    }

    const notify = useCallback(
        (symbol: string, side: TSide, epoch: number, validUntil: number) => {
            // Different symbols can match together. Changing filters, reconnecting or
            // unmuting must never replay a market's already displayed tick.
            // Recheck the current selection when the clips are ready. Never queue stale alerts.
            if (loading || (seen.current.get(symbol) ?? 0) >= epoch) return;
            seen.current.set(symbol, epoch);
            const audio = context.current;
            if (audio?.state !== 'running' || !clips.current || performance.now() >= validUntil) return;
            try {
                const source = audio.createBufferSource();
                source.buffer = clips.current[side];
                source.connect(audio.destination);
                source.start();
            } catch {
                release();
                setState('blocked');
            }
        },
        [loading, release]
    );

    return { state, open, toggle, notify };
}

export type TEntrySound = ReturnType<typeof useEntrySound>;
