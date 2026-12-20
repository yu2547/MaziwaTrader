import { act, renderHook } from '@testing-library/react';
import { useRecentBots } from '../bot-list/use-recent-bots';

const fiveMinutes = 5 * 60 * 1000;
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
        const bots = Object.freeze([bot('new'), bot('older', 60000), bot('expired', fiveMinutes)]);
        const { result } = renderHook(() => useRecentBots(bots));
        expect(result.current.map(row => row.bot.id)).toEqual(['new', 'older']);
        act(() => {
            jest.advanceTimersByTime(fiveMinutes - 60000);
        });
        expect(result.current.map(row => row.bot.id)).toEqual(['new']);
        act(() => {
            jest.advanceTimersByTime(60000);
        });
        expect(result.current).toEqual([]);
        expect(bots).toHaveLength(3);
    });

    it('keeps an active bot visible until five minutes after the run ends', () => {
        const bots = [bot('active', fiveMinutes)];
        const { result, rerender } = renderHook((id: string) => useRecentBots(bots, id), { initialProps: 'active' });
        act(() => {
            jest.advanceTimersByTime(fiveMinutes * 2);
        });
        expect(result.current).toHaveLength(1);
        rerender('');
        act(() => {
            jest.advanceTimersByTime(fiveMinutes - 1);
        });
        expect(result.current).toHaveLength(1);
        act(() => {
            jest.advanceTimersByTime(1);
        });
        expect(result.current).toEqual([]);
    });

    it('reschedules a reused bot and catches up when a suspended page becomes visible', () => {
        const { result, rerender, unmount } = renderHook((bots: ReturnType<typeof bot>[]) => useRecentBots(bots), {
            initialProps: [bot('reload', fiveMinutes - 1000)],
        });
        rerender([bot('reload')]);
        act(() => {
            jest.advanceTimersByTime(1000);
        });
        expect(result.current).toHaveLength(1);
        jest.setSystemTime(Date.now() + fiveMinutes);
        act(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(result.current).toEqual([]);
        rerender([bot('next')]);
        unmount();
        expect(jest.getTimerCount()).toBe(0);
    });
});
