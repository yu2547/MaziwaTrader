import { act, renderHook } from '@testing-library/react';
import { useRecentBots } from '../bot-list/use-recent-bots';

const threeMinutes = 3 * 60 * 1000;
const bot = (id: string, age = 0) => ({
    id,
    name: id,
    xml: '<xml/>',
    save_type: 'local',
    timestamp: Date.now() - age,
});

describe('Your Bots', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('filters old history on mount and expires each remaining row without changing the saved list', () => {
        const bots = Object.freeze([bot('new'), bot('older', 60000), bot('expired', threeMinutes)]);
        const { result } = renderHook(() => useRecentBots(bots));
        expect(result.current.map(row => row.bot.id)).toEqual(['new', 'older']);
        act(() => {
            jest.advanceTimersByTime(threeMinutes - 60000);
        });
        expect(result.current.map(row => row.bot.id)).toEqual(['new']);
        act(() => {
            jest.advanceTimersByTime(60000);
        });
        expect(result.current).toEqual([]);
        expect(bots).toHaveLength(3);
    });

    it('keeps an active bot visible until three minutes after the run ends', () => {
        const bots = [bot('active', threeMinutes)];
        const { result, rerender } = renderHook((id: string) => useRecentBots(bots, id), { initialProps: 'active' });
        act(() => {
            jest.advanceTimersByTime(threeMinutes * 2);
        });
        expect(result.current[0].secondsLeft).toBeNull();
        rerender('');
        expect(result.current[0].secondsLeft).toBe(180);
        act(() => {
            jest.advanceTimersByTime(threeMinutes - 1);
        });
        expect(result.current[0].secondsLeft).toBe(1);
        act(() => {
            jest.advanceTimersByTime(1);
        });
        expect(result.current).toEqual([]);
    });

    it('counts down and checks the deadline immediately when returning to the Dashboard', () => {
        const bots = [bot('one'), bot('two', 15000)];
        const { result, rerender } = renderHook((visible: boolean) => useRecentBots(bots, undefined, visible), {
            initialProps: true,
        });
        expect(result.current.map(row => row.secondsLeft)).toEqual([180, 165]);
        act(() => {
            jest.advanceTimersByTime(1000);
        });
        expect(result.current.map(row => row.secondsLeft)).toEqual([179, 164]);
        rerender(false);
        jest.setSystemTime(Date.now() + 165000);
        rerender(true);
        expect(result.current.map(row => row.secondsLeft)).toEqual([14]);
        jest.setSystemTime(Date.now() + 14000);
        act(() => {
            window.dispatchEvent(new Event('focus'));
        });
        expect(result.current).toEqual([]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('shows the newest import of each named bot and keeps the original workspace index', () => {
        const bots = Object.freeze([
            { ...bot('older', 90000), name: 'Alpha Bot' },
            bot('other', 30000),
            { ...bot('newest'), name: '  ALPHA   bot ' },
        ]);
        const { result } = renderHook(() => useRecentBots(bots));
        expect(result.current).toEqual([
            { bot: bots[2], index: 2, secondsLeft: 180 },
            { bot: bots[1], index: 1, secondsLeft: 150 },
        ]);
        act(() => {
            jest.advanceTimersByTime(threeMinutes);
        });
        expect(result.current).toEqual([]);
    });

    it('limits a burst to three rows including the active copy, even with a newer copy of the same bot', () => {
        const bots = Object.freeze([
            ...Array.from({ length: 9 }, (_, i) => bot('bot-' + i, i * 1000)),
            { ...bot('running', threeMinutes), name: 'bot-0' },
        ]);
        const { result, rerender } = renderHook((id: string) => useRecentBots(bots, id), { initialProps: '' });
        const visibleIds = () => result.current.map(row => row.bot.id);
        expect(visibleIds()).toEqual(['bot-0', 'bot-1', 'bot-2']);
        rerender('running');
        expect(visibleIds()).toEqual(['running', 'bot-1', 'bot-2']);
        act(() => {
            jest.advanceTimersByTime(threeMinutes);
        });
        expect(visibleIds()).toEqual(['running']);
        expect(bots).toHaveLength(10);
    });

    it('reschedules a reused bot and catches up when a suspended page becomes visible', () => {
        const { result, rerender, unmount } = renderHook((bots: ReturnType<typeof bot>[]) => useRecentBots(bots), {
            initialProps: [bot('reload', threeMinutes - 1000)],
        });
        rerender([bot('reload')]);
        act(() => {
            jest.advanceTimersByTime(1000);
        });
        expect(result.current).toHaveLength(1);
        jest.setSystemTime(Date.now() + threeMinutes);
        act(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(result.current).toEqual([]);
        rerender([bot('next')]);
        unmount();
        expect(jest.getTimerCount()).toBe(0);
    });
});
