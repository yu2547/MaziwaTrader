import SubscriptionManager, { TSubscriptionRequest, TSubscriptionResult } from '../subscription-manager';

jest.mock('../ws-logger', () => ({ wsLog: jest.fn() }));

type TReply = TSubscriptionResult & { msg_type?: string; req_id?: number };
type TApi = { send: (request: TSubscriptionRequest) => Promise<TReply> };

// Exercise the published SDK's request mutation and response routing, not a
// mock of send(). The socket below never connects to a network or buys a trade.
const DerivAPIBasic: new (options: {
    connection: FakeWebSocket;
}) => TApi = require('@deriv/deriv-api/dist/DerivAPIBasic');

class FakeWebSocket extends EventTarget {
    readyState: number = WebSocket.CONNECTING;
    sent: TSubscriptionRequest[] = [];
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;

    open() {
        this.readyState = WebSocket.OPEN;
        const event = new Event('open');
        this.onopen?.(event);
        this.dispatchEvent(event);
    }

    send(raw: string) {
        this.sent.push(JSON.parse(raw));
    }

    receive(request: TSubscriptionRequest, payload: TReply) {
        const event = new MessageEvent('message', {
            data: JSON.stringify({ echo_req: request, req_id: request.req_id, ...payload }),
        });
        this.onmessage?.(event);
        this.dispatchEvent(event);
    }
}

const connect = () => {
    const socket = new FakeWebSocket();
    const api = new DerivAPIBasic({ connection: socket });
    socket.open();
    return { socket, api };
};

const lastSent = async (socket: FakeWebSocket) => {
    // The SDK waits for its connected promise before writing to the socket.
    await Promise.resolve();
    return socket.sent[socket.sent.length - 1];
};

const balanceReply = {
    msg_type: 'balance',
    balance: { balance: 100, currency: 'USD' },
    subscription: { id: 'balance-stream' },
};

describe('SubscriptionManager with DerivAPIBasic request IDs', () => {
    it('keeps the caller request and saved template free of SDK mutations', async () => {
        const { api, socket } = connect();
        const manager = new SubscriptionManager(request => api.send(request));
        const request = { balance: 1, subscribe: 1 };

        const subscription = manager.subscribe('balance', request);
        const sent = await lastSent(socket);
        socket.receive(sent, balanceReply);
        const entry = await subscription;

        expect(sent.req_id).toBe(1);
        expect(request).toEqual({ balance: 1, subscribe: 1 });
        expect(entry?.request).toEqual({ balance: 1, subscribe: 1 });
    });

    it('does not let a restored balance stream resolve a later price request', async () => {
        const first = connect();
        let api = first.api;
        const manager = new SubscriptionManager(request => api.send(request));

        // Initial startup requests symbols before subscriptions, assigning the
        // balance stream ID 2. A replacement SDK starts its counter at zero.
        const symbols = api.send({ active_symbols: 'brief' });
        first.socket.receive(await lastSent(first.socket), { msg_type: 'active_symbols', active_symbols: [] });
        await symbols;
        const subscription = manager.subscribe('balance', { balance: 1, subscribe: 1 });
        first.socket.receive(await lastSent(first.socket), balanceReply);
        await subscription;

        const replacement = connect();
        api = replacement.api;
        manager.markAllInactive();
        const restoring = manager.restoreAll(api);
        const restoredRequest = await lastSent(replacement.socket);
        replacement.socket.receive(restoredRequest, balanceReply);
        await restoring;

        // Match Bulk Trader's read-only account check before asking for a quote.
        const preflight = api.send({ balance: 1 });
        replacement.socket.receive(await lastSent(replacement.socket), {
            msg_type: 'balance',
            balance: { balance: 100, currency: 'USD' },
        });
        await preflight;

        const quote = api.send({
            proposal: 1,
            amount: 0.5,
            basis: 'stake',
            contract_type: 'DIGITEVEN',
            currency: 'USD',
            duration: 1,
            duration_unit: 't',
            underlying_symbol: 'R_100',
        });
        const quoteRequest = await lastSent(replacement.socket);

        // A balance update can arrive while the quote is in flight. Reusing a
        // subscription's old req_id lets that update steal the quote resolver.
        replacement.socket.receive(restoredRequest, balanceReply);
        replacement.socket.receive(quoteRequest, {
            msg_type: 'proposal',
            proposal: { id: 'confirmed-price', ask_price: 0.5 },
        });

        await expect(quote).resolves.toMatchObject({
            msg_type: 'proposal',
            proposal: { id: 'confirmed-price', ask_price: 0.5 },
        });
        const requestIds = replacement.socket.sent.map(request => request.req_id);
        expect(new Set(requestIds).size).toBe(requestIds.length);
    });

    it('discards a supplied stale req_id without changing the caller request', async () => {
        const { api, socket } = connect();
        const manager = new SubscriptionManager(request => api.send(request));
        const request = { balance: 1, subscribe: 1, req_id: 91 };

        const subscription = manager.subscribe('balance', request);
        const sent = await lastSent(socket);
        socket.receive(sent, balanceReply);
        const entry = await subscription;

        expect(sent.req_id).toBe(1);
        expect(entry?.request).toEqual({ balance: 1, subscribe: 1 });
        expect(request).toEqual({ balance: 1, subscribe: 1, req_id: 91 });
    });
});
