import { cancelEarlySettlementCheck, isSignalSniperFastExecution, scheduleEarlySettlementCheck } from '../../utils/fast-bot-execution';
import { submitSignalSniperPurchase } from '../../utils/signal-sniper-purchase';

const initial = { buy: 'old-quote', price: 100 };
const accepted = { buy: { contract_id: 1001, transaction_id: 2001 } };
const rejection = { msg_type: 'buy', echo_req: { buy: 'old-quote' }, error: { code: 'PriceMoved' } };
const setup = overrides => {
    const calls = [];
    const params = {
        initialRequest: initial,
        send: async request => { calls.push(request); return accepted; },
        refreshQuote: async () => ({ id: 'fresh-quote', ask_price: 100 }),
        mayPurchase: () => true,
        onAttempt: () => {},
        ...overrides,
    };
    return { params, calls };
};
describe('SignalSniper purchase safety', () => {
    it('submits a confirmed buy exactly once', async () => {
        const { params, calls } = setup();
        expect(await submitSignalSniperPurchase(params)).toEqual(accepted);
        expect(calls).toEqual([initial]);
    });
    it.each(['DisconnectError', 'RateLimit', 'WrongResponse', 'CallError'])('never resends after %s', async code => {
        let count = 0;
        const { params } = setup({ send: async () => { count++; throw { error: { code } }; } });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(1);
    });
    it('does not retry when the buy acknowledgement is missing', async () => {
        let count = 0;
        const { params } = setup({ send: async () => { count++; return {}; } });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(1);
    });
    it('re-quotes once on a verified rejection of the exact proposal', async () => {
        const calls = [];
        const { params } = setup({ send: async req => {
            calls.push(req);
            if (req.buy === initial.buy) throw rejection;
            return accepted;
        } });
        expect(await submitSignalSniperPurchase(params)).toEqual(accepted);
        expect(calls).toEqual([initial, { buy: 'fresh-quote', price: 100 }]);
    });
    it('does not retry if rejection belongs to a different purchase', async () => {
        let count = 0;
        const { params } = setup({ send: async () => { count++; throw { ...rejection, echo_req: { buy: 'different' } }; } });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(1);
    });
    it.each([{ id: 'old-quote', ask_price: 100 }, { id: 'new', ask_price: 200 }, { id: 'new', ask_price: 0 }])('rejects stale or changed-stake quotes', async quote => {
        let count = 0;
        const { params } = setup({ refreshQuote: async () => quote, send: async () => { count++; throw rejection; } });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(1);
    });
    it('never sends a retry after the run stops or pauses', async () => {
        let count = 0;
        let active = true;
        const { params } = setup({
            send: async () => { count++; throw rejection; },
            refreshQuote: async () => { active = false; return { id: 'fresh-quote', ask_price: 100 }; },
            mayPurchase: () => active,
        });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(1);
    });
    it('stops after a rejected replacement without a third buy', async () => {
        let count = 0;
        const { params } = setup({ send: async () => { count++; throw rejection; } });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(2);
    });
    it('does not send if pacing disallows the first buy', async () => {
        const { params, calls } = setup({ mayPurchase: () => false });
        expect(await submitSignalSniperPurchase(params)).toBeNull();
        expect(calls).toEqual([]);
    });
    it('does not retry a direct-parameter buy', async () => {
        let count = 0;
        const { params } = setup({ refreshQuote: null, send: async () => { count++; throw rejection; } });
        await expect(submitSignalSniperPurchase(params)).rejects.toMatchObject({ code: 'ContractCreationFailure' });
        expect(count).toBe(1);
    });
});

describe('SignalSniper bounded settlement recovery', () => {
    let engine;
    let session;
    beforeEach(() => {
        jest.useFakeTimers();
        session = { is_authorized: true, is_stopping: false };
        engine = { early_settlement_delay: 1100, fast_bot_purchase_type: 'DIGITODD', contractId: '123', $scope: {},
            queryOpenContract: jest.fn(async () => {}) };
        engine.expectedContractId = id => engine.contractId === id;
    });
    afterEach(() => jest.useRealTimers());
    it('an expiry at 900 ms keeps the 1100 ms read and advances only the open-contract follow-up', async () => {
        engine.queryOpenContract = jest.fn(async () => ({ contract_id: '123', is_sold: 0 }));
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(900);
        engine.early_settlement_on_expiry();
        expect(engine.early_settlement_on_expiry).toBeNull();
        jest.advanceTimersByTime(199);
        expect(engine.queryOpenContract).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
        // A reply 380 ms later leaves 370 ms to the expiry-based deadline.
        jest.advanceTimersByTime(380);
        await Promise.resolve();
        jest.advanceTimersByTime(369);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(10000);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(2);
    });
    it('can still bring the first read forward for an early expiry', () => {
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(50);
        engine.early_settlement_on_expiry();
        jest.advanceTimersByTime(949);
        expect(engine.queryOpenContract).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(100);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
    });
    it('waits for the first open reply even when the expiry deadline has passed', async () => {
        let finish;
        engine.queryOpenContract = jest.fn(() => new Promise(resolve => { finish = resolve; }));
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(400);
        engine.early_settlement_on_expiry();
        jest.advanceTimersByTime(1100);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
        finish({ contract_id: '123', is_sold: false });
        await Promise.resolve();
        jest.advanceTimersByTime(1);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(2);
    });
    it.each([undefined, { contract_id: '456', is_sold: 0 }, { contract_id: '123' }])(
        'keeps the normal retry delay for a missing or unrelated reply %s', async reply => {
            engine.queryOpenContract = jest.fn(async () => reply);
            scheduleEarlySettlementCheck(engine, session);
            jest.advanceTimersByTime(400);
            engine.early_settlement_on_expiry();
            jest.advanceTimersByTime(700);
            await Promise.resolve();
            jest.advanceTimersByTime(649);
            expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
            jest.advanceTimersByTime(1);
            expect(engine.queryOpenContract).toHaveBeenCalledTimes(2);
        }
    );
    it('a sell or stop invalidates both deadlines and any pending open response', async () => {
        engine.queryOpenContract = jest.fn(async () => ({ contract_id: '123', is_sold: 0 }));
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(500);
        engine.early_settlement_on_expiry();
        jest.advanceTimersByTime(600);
        cancelEarlySettlementCheck(engine);
        await Promise.resolve();
        jest.advanceTimersByTime(10000);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
        expect(engine.early_settlement_on_expiry).toBeNull();
    });
    it.each([2100, 1350, 2350])('leaves the %s ms path unchanged', delay => {
        engine.early_settlement_delay = delay;
        scheduleEarlySettlementCheck(engine, session);
        expect(engine.early_settlement_on_expiry).toBeNull();
        jest.advanceTimersByTime(delay - 1);
        expect(engine.queryOpenContract).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
    });
    it('has at most two serial reads of the still-open exact contract', async () => {
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(1099);
        expect(engine.queryOpenContract).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        jest.advanceTimersByTime(650);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(10000);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(2);
    });
    it('cancels second read when settlement or sell notification wins during first lookup', async () => {
        let complete;
        engine.queryOpenContract = jest.fn(() => new Promise(resolve => { complete = resolve; }));
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(1100);
        cancelEarlySettlementCheck(engine);
        complete();
        await Promise.resolve();
        jest.advanceTimersByTime(10000);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
    });
    it('does not read again after account disconnect, stop or replacement of the contract', async () => {
        scheduleEarlySettlementCheck(engine, session);
        jest.advanceTimersByTime(1100);
        await Promise.resolve();
        engine.contractId = '456';
        jest.advanceTimersByTime(650);
        expect(engine.queryOpenContract).toHaveBeenCalledTimes(1);
    });
    it('does not classify Alpha or virtual hook as the scoped path', () => {
        expect(isSignalSniperFastExecution({ ...engine, early_settlement_delay: 1350 })).toBe(false);
        expect(isSignalSniperFastExecution({ ...engine, virtual_hook: { is_enabled: true } })).toBe(false);
    });
});
