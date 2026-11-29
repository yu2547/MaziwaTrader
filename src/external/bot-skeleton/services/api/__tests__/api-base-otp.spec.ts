import type { TOtpConnectionResult } from '../otp-connection';

jest.mock('@/utils/auth/deriv-oauth', () => ({
    getStoredAccessToken: jest.fn(),
    getStoredSelectedAccountId: jest.fn(),
}));
jest.mock('@/utils/auth-utils', () => ({ clearAuthData: jest.fn() }));
jest.mock('../../../utils/observer', () => ({ observer: { emit: jest.fn(), getState: jest.fn() } }));
jest.mock('../../tradeEngine/utils/helpers', () => ({
    doUntilDone: jest.fn(work => work()),
    socket_state: {},
}));
jest.mock('../observables/connection-status-stream', () => ({
    CONNECTION_STATUS: {},
    setAccountList: jest.fn(),
    setAuthData: jest.fn(),
    setConnectionStatus: jest.fn(),
    setIsAuthorized: jest.fn(),
    setIsAuthorizing: jest.fn(),
}));
jest.mock('../api-helpers', () => ({ __esModule: true, default: { disposeInstance: jest.fn() } }));
jest.mock('../appId', () => ({
    generateDerivApiInstance: jest.fn(),
    V2GetActiveClientId: jest.fn(),
    V2GetActiveToken: jest.fn(),
}));
jest.mock('../chart-api', () => ({ __esModule: true, default: { init: jest.fn() } }));
jest.mock('../connection-manager', () => ({
    __esModule: true,
    CONNECTION_STATE: {
        AUTHORIZED: 'AUTHORIZED',
        READY: 'READY',
    },
    default: class {
        api: { disconnect: () => void } | null = null;
        attach = jest.fn((api: { disconnect: () => void }) => {
            this.api?.disconnect();
            this.api = api;
        });
        setState = jest.fn();
    },
}));
jest.mock('../otp-connection', () => ({ createOtpConnection: jest.fn() }));
jest.mock('../ws-logger', () => ({ wsLog: jest.fn() }));

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
};

const connection = (account_id: string): TOtpConnectionResult => ({
    transport: 'otp',
    account: { account_id, account_type: 'demo', balance: 1000, currency: 'USD', group: 'demo', status: 'active' },
    api: {
        connection: { readyState: 1 },
        disconnect: jest.fn(),
        send: jest.fn(),
    },
});

describe('OTP connection initialization', () => {
    let apiBase: typeof import('../api-base').api_base;
    let createOtpConnection: jest.Mock;
    let subscriptions: jest.SpyInstance;
    let onReconnected: jest.Mock;

    beforeEach(() => {
        jest.resetModules();
        apiBase = require('../api-base').api_base;
        createOtpConnection = require('../otp-connection').createOtpConnection;
        apiBase.has_active_symbols = true;
        jest.spyOn(apiBase, 'toggleRunButton').mockImplementation(() => undefined);
        subscriptions = jest.spyOn(apiBase, 'subscribe').mockResolvedValue(undefined);
        onReconnected = jest.fn();
        apiBase.onReconnected(onReconnected);
    });

    it('shares the pending connection for concurrent callers choosing the same account', async () => {
        const opening = deferred<TOtpConnectionResult>();
        const result = connection('demo-A');
        createOtpConnection.mockReturnValue(opening.promise);

        const first = apiBase.initOtpConnection('demo-A');
        const second = apiBase.initOtpConnection('demo-A');

        expect(second).toBe(first);
        expect(createOtpConnection).toHaveBeenCalledTimes(1);
        opening.resolve(result);
        await expect(first).resolves.toBe(true);
        expect(apiBase.api).toBe(result.api);
        expect(onReconnected).toHaveBeenCalledTimes(1);
    });

    it('keeps the latest account when an older OTP request finishes afterwards and closes its unused socket', async () => {
        const openingA = deferred<TOtpConnectionResult>();
        const openingB = deferred<TOtpConnectionResult>();
        const resultA = connection('demo-A');
        const resultB = connection('demo-B');
        createOtpConnection.mockReturnValueOnce(openingA.promise).mockReturnValueOnce(openingB.promise);

        const first = apiBase.initOtpConnection('demo-A');
        const latest = apiBase.initOtpConnection('demo-B');
        openingB.resolve(resultB);
        await expect(latest).resolves.toBe(true);
        openingA.resolve(resultA);
        await expect(first).resolves.toBe(false);

        expect(resultA.api.disconnect).toHaveBeenCalledTimes(1);
        expect(apiBase.connection_manager.attach).toHaveBeenCalledTimes(1);
        expect(apiBase.api).toBe(resultB.api);
        expect(apiBase.account_id).toBe('demo-B');
        expect(apiBase.account_info).toMatchObject({ loginid: 'demo-B', currency: 'USD' });
        expect(apiBase.is_authorized).toBe(true);
        expect(apiBase.is_otp_transport).toBe(true);
        expect(apiBase.otp_account).toBe(resultB.account);
        expect(apiBase.otp_error).toBeNull();
        expect(onReconnected).toHaveBeenCalledTimes(1);
    });

    it('does not let a superseded failure clear the new account authorization', async () => {
        const openingA = deferred<TOtpConnectionResult>();
        const resultB = connection('demo-B');
        createOtpConnection.mockReturnValueOnce(openingA.promise).mockResolvedValueOnce(resultB);

        const first = apiBase.initOtpConnection('demo-A');
        await expect(apiBase.initOtpConnection('demo-B')).resolves.toBe(true);
        openingA.reject(new Error('Old account OTP request failed'));
        await expect(first).resolves.toBe(false);

        expect(apiBase.api).toBe(resultB.api);
        expect(apiBase.account_id).toBe('demo-B');
        expect(apiBase.is_authorized).toBe(true);
        expect(apiBase.is_otp_transport).toBe(true);
        expect(apiBase.otp_account).toBe(resultB.account);
        expect(apiBase.otp_error).toBeNull();
        expect(onReconnected).toHaveBeenCalledTimes(1);
    });

    it('does not publish READY from an old account whose subscriptions finish after a newer connection', async () => {
        const restoringA = deferred<void>();
        const resultA = connection('demo-A');
        const resultB = connection('demo-B');
        createOtpConnection.mockResolvedValueOnce(resultA).mockResolvedValueOnce(resultB);
        subscriptions.mockReturnValueOnce(restoringA.promise);

        const first = apiBase.initOtpConnection('demo-A');
        await Promise.resolve();
        expect(apiBase.api).toBe(resultA.api);

        await expect(apiBase.initOtpConnection('demo-B')).resolves.toBe(true);
        restoringA.resolve();
        await expect(first).resolves.toBe(false);

        expect(apiBase.api).toBe(resultB.api);
        expect(resultA.api.disconnect).toHaveBeenCalledTimes(1);
        const states = (apiBase.connection_manager.setState as jest.Mock).mock.calls.map(([state]) => state);
        expect(states.filter(state => state === 'READY')).toHaveLength(1);
        expect(onReconnected).toHaveBeenCalledTimes(1);
    });

    it('permits an explicit reconnect to the same account after an initialization finishes', async () => {
        const resultA = connection('demo-A');
        const reconnectedA = connection('demo-A');
        createOtpConnection.mockResolvedValueOnce(resultA).mockResolvedValueOnce(reconnectedA);

        await expect(apiBase.initOtpConnection('demo-A')).resolves.toBe(true);
        await expect(apiBase.initOtpConnection('demo-A')).resolves.toBe(true);

        expect(createOtpConnection).toHaveBeenCalledTimes(2);
        expect(apiBase.api).toBe(reconnectedA.api);
        expect(resultA.api.disconnect).toHaveBeenCalledTimes(1);
    });

    it('clears completed failed work so the current account can reconnect', async () => {
        createOtpConnection
            .mockRejectedValueOnce(new Error('OTP unavailable'))
            .mockResolvedValueOnce(connection('demo-A'));

        await expect(apiBase.initOtpConnection('demo-A')).resolves.toBe(false);
        expect(apiBase.otp_error).toBe('OTP unavailable');
        expect(apiBase.is_authorized).toBe(false);
        await expect(apiBase.initOtpConnection('demo-A')).resolves.toBe(true);
        expect(apiBase.otp_error).toBeNull();
        expect(createOtpConnection).toHaveBeenCalledTimes(2);
    });
});

describe('subscription sends across retries', () => {
    let apiBase: typeof import('../api-base').api_base;

    beforeEach(() => {
        jest.resetModules();
        apiBase = require('../api-base').api_base;
        const doUntilDone = require('../../tradeEngine/utils/helpers').doUntilDone as jest.Mock;
        doUntilDone.mockImplementation(async (work: () => Promise<unknown>) => {
            try {
                return await work();
            } catch {
                return work();
            }
        });
    });

    it('allocates a new SDK request object and ID for every retry', async () => {
        const api = connection('demo-A').api;
        apiBase.api = api;
        const idsBeforeSend: unknown[] = [];
        const requests: Record<string, unknown>[] = [];
        api.send.mockImplementation((request: Record<string, unknown>) => {
            idsBeforeSend.push(request.req_id);
            requests.push(request);
            request.req_id = requests.length;
            if (requests.length === 1) return Promise.reject({ error: { code: 'RateLimit' } });
            return Promise.resolve({ subscription: { id: 'balance-A' } });
        });

        await apiBase.subscription_manager.subscribe('balance', { balance: 1, subscribe: 1 });

        expect(idsBeforeSend).toEqual([undefined, undefined]);
        expect(requests[0]).not.toBe(requests[1]);
        expect(apiBase.subscription_manager.getActiveSubscriptionIds()).toEqual(['balance-A']);
    });

    it('stops a subscription retry instead of sending it on a replacement account', async () => {
        const apiA = connection('demo-A').api;
        const apiB = connection('demo-B').api;
        apiBase.api = apiA;
        apiA.send.mockImplementation(() => {
            apiBase.api = apiB;
            return Promise.reject({ error: { code: 'RateLimit' } });
        });

        await apiBase.subscription_manager.subscribe('balance', { balance: 1, subscribe: 1 });

        expect(apiA.send).toHaveBeenCalledTimes(1);
        expect(apiB.send).not.toHaveBeenCalled();
        expect(apiBase.subscription_manager.getActiveSubscriptionIds()).toEqual([]);
    });
});
