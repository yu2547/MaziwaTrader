import { act, renderHook } from '@testing-library/react';
import useEntrySound from '../strategy-tester/use-entry-sound';

function audioMock() {
    return {
        currentTime: 1,
        state: 'running',
        resume: jest.fn().mockResolvedValue(undefined),
        close: jest.fn().mockResolvedValue(undefined),
        decodeAudioData: jest.fn(async (data: ArrayBuffer) => data),
        createBufferSource: jest.fn(() => ({
            buffer: null,
            connect: jest.fn(),
            start: jest.fn(),
        })),
    };
}

describe('Desktop Strategy Tester entry sound', () => {
    const original = window.AudioContext;
    const originalFetch = window.fetch;
    const fetchMock = jest.fn(async (url: string) => ({ ok: true, arrayBuffer: async () => url }));
    let audio: ReturnType<typeof audioMock>;
    const setup = () => renderHook((active: boolean) => useEntrySound(active), { initialProps: true });

    beforeEach(() => {
        window.fetch = fetchMock as unknown as typeof fetch;
        audio = audioMock();
        window.AudioContext = jest.fn().mockImplementation(() => audio);
    });

    afterEach(() => {
        window.AudioContext = original;
        window.fetch = originalFetch;
        fetchMock.mockClear();
        localStorage.removeItem('mw.strategy-tester.muted');
    });

    it('plays a rising Even and falling Odd chime once per displayed market tick', async () => {
        const { result } = setup();
        expect(window.AudioContext).not.toHaveBeenCalled();
        await act(async () => result.current.open());
        expect(result.current.state).toBe('on');
        expect(audio.createBufferSource).not.toHaveBeenCalled();
        const until = performance.now() + 2000;
        result.current.notify('R_75', 'Even', 12, until);
        result.current.notify('1HZ10V', 'Odd', 12, until);
        result.current.notify('R_75', 'Even', 12, until);
        result.current.notify('R_75', 'Even', 11, until);
        const tones = audio.createBufferSource.mock.results.map(r => r.value);
        expect(tones.map(t => t.buffer)).toEqual([
            '/sounds/strategy-tester-even.mp3',
            '/sounds/strategy-tester-odd.mp3',
        ]);
        tones.forEach(t => expect(t.start).toHaveBeenCalledTimes(1));
        expect(fetchMock).toHaveBeenCalledTimes(2);
        result.current.notify('R_75', 'Odd', 14, until);
        expect(audio.createBufferSource).toHaveBeenCalledTimes(3);
    });

    it('drops expired matches and closes audio when leaving the desktop tester', async () => {
        const { result, rerender } = setup();
        await act(async () => result.current.open());
        result.current.notify('1HZ75V', 'Odd', 100, performance.now() - 1);
        rerender(false);
        expect(audio.close).toHaveBeenCalledTimes(1);
        result.current.notify('1HZ75V', 'Odd', 101, performance.now() + 1000);
        expect(audio.createBufferSource).not.toHaveBeenCalled();
    });

    it('remembers mute on reopening and never replays a match received while muted', async () => {
        const first = setup();
        await act(async () => first.result.current.open());
        act(() => first.result.current.toggle());
        expect(audio.close).toHaveBeenCalledTimes(1);
        first.unmount();
        const { result } = setup();
        await act(async () => result.current.open());
        expect(result.current.state).toBe('off');
        expect(window.AudioContext).toHaveBeenCalledTimes(1);
        const until = performance.now() + 1000;
        result.current.notify('R_10', 'Even', 100, until);
        await act(async () => result.current.toggle());
        result.current.notify('R_10', 'Even', 100, until);
        expect(audio.createBufferSource).not.toHaveBeenCalled();
        result.current.notify('R_10', 'Even', 102, until);
        expect(audio.createBufferSource).toHaveBeenCalledTimes(1);
    });

    it('allows another click to enable blocked audio without replaying an old signal', async () => {
        const { result } = setup();
        audio.state = 'suspended';
        audio.resume.mockRejectedValueOnce(new Error('Blocked'));
        await act(async () => result.current.open());
        expect(result.current.state).toBe('blocked');
        const until = performance.now() + 1000;
        result.current.notify('1HZ25V', 'Odd', 200, until);
        audio.resume.mockImplementationOnce(async () => {
            audio.state = 'running';
        });
        await act(async () => result.current.toggle());
        expect(result.current.state).toBe('on');
        result.current.notify('1HZ25V', 'Odd', 200, until);
        expect(audio.createBufferSource).not.toHaveBeenCalled();
    });

    it('allows a failed clip download to be retried before reporting sound on', async () => {
        fetchMock.mockRejectedValueOnce(new Error('offline'));
        const { result } = setup();
        await act(async () => result.current.open());
        expect(result.current.state).toBe('failed');
        expect(audio.close).toHaveBeenCalledTimes(1);
        await act(async () => result.current.toggle());
        expect(result.current.state).toBe('on');
        expect(audio.createBufferSource).not.toHaveBeenCalled();
    });
});
