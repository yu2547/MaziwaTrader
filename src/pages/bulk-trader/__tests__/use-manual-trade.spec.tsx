import { api_base } from '@/external/bot-skeleton';
import { act, cleanup, renderHook } from '@testing-library/react';
import useManualTrade from '../use-manual-trade';

jest.mock('@/external/bot-skeleton', () => ({
    api_base: {},
    LogTypes: { PROFIT: 'profit', LOST: 'lost', PURCHASE: 'purchase' },
    observer: { emit: jest.fn() },
}));

const mockSession = { selected_account_id: 'demo-1' };
const mockRunPanel = {
    registerBotListeners: jest.fn(),
    unregisterBotListeners: jest.fn(),
    is_running: false,
};

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({ oauth_session: mockSession, run_panel: mockRunPanel }),
}));
jest.mock('@/utils/auth/deriv-oauth', () => ({ getStoredAccessToken: () => 'test-session' }));

type Request = Record<string, unknown>;

class TestSocket extends EventTarget {
    readyState = 1;

    close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
    }
}

const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(accept => {
        resolve = accept;
    });
    return { promise, resolve };
};

const makeApi = () => {
    let contract_id = 100;
    return {
        connection: new TestSocket(),
        onMessage: () => ({ subscribe: () => ({ unsubscribe: jest.fn() }) }),
        send: jest.fn((request: Request): Promise<Record<string, unknown>> => {
            if (request.balance) return Promise.resolve({ balance: { currency: 'USD' } });
            if (request.proposal) return Promise.resolve({ proposal: { id: 'quote', ask_price: 0.5 } });
            if (request.buy) return Promise.resolve({ buy: { contract_id: ++contract_id } });
            return Promise.resolve({});
        }),
    };
};

const params = { contract_type: 'DIGITEVEN', symbol: 'R_100', stake: 0.5, duration: 1 };
const quote = { proposal: { id: 'quote', ask_price: 0.5 } };

describe('manual and bulk trade execution', () => {
    let api: ReturnType<typeof makeApi>;

    beforeEach(() => {
        jest.useFakeTimers();
        api = makeApi();
        Object.assign(api_base, {
            api,
            account_id: 'demo-1',
            account_info: { loginid: 'demo-1', currency: 'USD' },
            is_authorized: true,
            is_otp_transport: true,
            is_running: false,
        });
        mockSession.selected_account_id = 'demo-1';
    });

    afterEach(() => {
        cleanup();
        jest.useRealTimers();
    });

    it('places the requested count from one call and counts only confirmed contract IDs', async () => {
        const { result } = renderHook(() => useManualTrade());
        const onContract = jest.fn();
        let batch!: Promise<number>;
        act(() => {
            batch = result.current.placeTrades(params, 3, onContract);
        });

        await act(async () => {
            await jest.advanceTimersByTimeAsync(500);
            expect(await batch).toBe(3);
        });

        expect(api.send.mock.calls.filter(([request]) => request.proposal)).toHaveLength(3);
        expect(api.send.mock.calls.filter(([request]) => request.buy)).toHaveLength(3);
        expect(onContract.mock.calls).toEqual([[101], [102], [103]]);
        expect(result.current.batch_progress).toEqual({ attempted: 3, requested: 3, opened: 3 });
        expect(result.current.is_placing).toBe(false);
        expect(result.current.error_message).toBeNull();
    });

    it('sends a digit barrier as text on an UNDER quote', async () => {
        const { result } = renderHook(() => useManualTrade());
        await act(async () => {
            expect(await result.current.placeTrades({ ...params, contract_type: 'DIGITUNDER', barrier: 5 }, 1)).toBe(1);
        });
        expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ contract_type: 'DIGITUNDER', barrier: '5' }));
    });

    it('does not buy a quote from a replaced connection', async () => {
        const pendingQuote = deferred<Record<string, unknown>>();
        const normalSend = api.send.getMockImplementation()!;
        api.send.mockImplementation(request => (request.proposal ? pendingQuote.promise : normalSend(request)));
        const { result } = renderHook(() => useManualTrade());
        let batch!: Promise<number>;
        await act(async () => {
            batch = result.current.placeTrades(params, 2);
            await jest.advanceTimersByTimeAsync(0);
        });

        const replacement = makeApi();
        api_base.api = replacement as unknown as typeof api_base.api;
        await act(async () => {
            pendingQuote.resolve(quote);
            expect(await batch).toBe(0);
        });

        expect(api.send.mock.calls.some(([request]) => request.buy)).toBe(false);
        expect(replacement.send).not.toHaveBeenCalled();
        expect(result.current.error_message).toContain('account or connection changed');
    });

    it('does not buy if the selected account changes while the quote is pending', async () => {
        const pendingQuote = deferred<Record<string, unknown>>();
        const normalSend = api.send.getMockImplementation()!;
        api.send.mockImplementation(request => (request.proposal ? pendingQuote.promise : normalSend(request)));
        const { result } = renderHook(() => useManualTrade());
        let batch!: Promise<number>;
        await act(async () => {
            batch = result.current.placeTrades(params, 1);
            await jest.advanceTimersByTimeAsync(0);
        });
        mockSession.selected_account_id = 'demo-2';
        await act(async () => {
            pendingQuote.resolve(quote);
            expect(await batch).toBe(0);
        });
        expect(api.send.mock.calls.some(([request]) => request.buy)).toBe(false);
    });

    it('stops promptly when the quote socket closes and does not buy a late reply', async () => {
        const pendingQuote = deferred<Record<string, unknown>>();
        const normalSend = api.send.getMockImplementation()!;
        api.send.mockImplementation(request => (request.proposal ? pendingQuote.promise : normalSend(request)));
        const { result } = renderHook(() => useManualTrade());
        let batch!: Promise<number>;
        await act(async () => {
            batch = result.current.placeTrades(params, 3);
            await jest.advanceTimersByTimeAsync(0);
        });
        await act(async () => {
            api.connection.close();
            expect(await batch).toBe(0);
            pendingQuote.resolve(quote);
        });
        expect(api.send.mock.calls.some(([request]) => request.buy)).toBe(false);
        expect(result.current.is_placing).toBe(false);
        expect(result.current.error_message).toContain('connection closed');
    });

    it('preserves purchase uncertainty after timeout and never retries the buy or continues the batch', async () => {
        const normalSend = api.send.getMockImplementation()!;
        api.send.mockImplementation(request => (request.buy ? new Promise(() => {}) : normalSend(request)));
        const { result } = renderHook(() => useManualTrade());
        let batch!: Promise<number>;
        act(() => {
            batch = result.current.placeTrades(params, 3);
        });
        await act(async () => {
            await jest.advanceTimersByTimeAsync(20000);
            expect(await batch).toBe(0);
        });
        expect(api.send.mock.calls.filter(([request]) => request.buy)).toHaveLength(1);
        expect(api.send.mock.calls.filter(([request]) => request.proposal)).toHaveLength(1);
        expect(result.current.error_message).toContain('may still have been placed');
        expect(result.current.trade_stage).toBe('No purchases confirmed');
        expect(result.current.is_placing).toBe(false);
    });

    it('treats a disconnect after buy as unconfirmed and never repeats it', async () => {
        const normalSend = api.send.getMockImplementation()!;
        api.send.mockImplementation(request => (request.buy ? new Promise(() => {}) : normalSend(request)));
        const { result } = renderHook(() => useManualTrade());
        let batch!: Promise<number>;
        await act(async () => {
            batch = result.current.placeTrades(params, 2);
            await jest.advanceTimersByTimeAsync(0);
        });
        await act(async () => {
            api.connection.close();
            expect(await batch).toBe(0);
        });
        expect(api.send.mock.calls.filter(([request]) => request.buy)).toHaveLength(1);
        expect(result.current.error_message).toContain('may still have been placed');
    });

    it('does not start a duplicate batch before the placing state renders', async () => {
        const { result } = renderHook(() => useManualTrade());
        await act(async () => {
            const first = result.current.placeTrades(params, 1);
            const duplicate = result.current.placeTrades(params, 1);
            expect(await duplicate).toBe(0);
            expect(await first).toBe(1);
        });
        expect(api.send.mock.calls.filter(([request]) => request.buy)).toHaveLength(1);

        await act(async () => {
            expect(await result.current.placeTrades(params, 1)).toBe(1);
        });
        expect(api.send.mock.calls.filter(([request]) => request.buy)).toHaveLength(2);
    });

    it('does not count an invalid buy acknowledgement as a placed contract', async () => {
        const normalSend = api.send.getMockImplementation()!;
        api.send.mockImplementation(request =>
            request.buy ? Promise.resolve({ buy: { contract_id: 'invalid' } }) : normalSend(request)
        );
        const { result } = renderHook(() => useManualTrade());
        await act(async () => {
            expect(await result.current.placeTrades(params, 2)).toBe(0);
        });
        expect(result.current.error_message).toContain('valid contract ID');
        expect(api.send.mock.calls.filter(([request]) => request.buy)).toHaveLength(1);
    });

    it('rejects a fractional trade count before sending any requests', async () => {
        const { result } = renderHook(() => useManualTrade());
        await act(async () => {
            expect(await result.current.placeTrades(params, 1.5)).toBe(0);
        });
        expect(api.send).not.toHaveBeenCalled();
    });
});
