import { api_base } from '../../../api/api-base';
import Proposal from '../Proposal';
import { noteSniperCall } from '../../utils/signal-sniper-traffic';

jest.mock('../../../api/api-base', () => ({ api_base: {} }));
jest.mock('../../utils/run-pacing', () => ({ canPurchase: () => true, isSlowExecution: () => false }));
jest.mock('../../utils/run-timing', () => ({ markTiming: () => {}, recordSignalSniperSettlement: () => {} }));
jest.mock('../../utils/helpers', () => ({ getUUID: () => String(Math.random()), doUntilDone: fn => Promise.resolve(fn()) }));
jest.mock('../state/actions', () => ({ clearProposals: () => ({ type: 'CLEAR' }) }));
jest.mock('../../../../utils/observer', () => ({}));
jest.mock('@deriv-com/translations', () => ({}));

const setup = (alter = reply => reply) => {
    const engine = new (Proposal(class {}))();
    const calls = [];
    const api = {
        send: async request => {
            calls.push(request);
            return alter({ echo_req: request, proposal: { id: 'q' + request.amount, ask_price: request.amount } });
        },
    };
    Object.assign(api_base, { api, account_info: { loginid: 'demo' }, is_authorized: true, is_stopping: false });
    const template = {
        proposal: 1, contract_type: 'DIGITEVEN', amount: 100, currency: 'USD', underlying_symbol: '1HZ25V',
        duration: 1, duration_unit: 't', basis: 'stake', passthrough: { contract_type: 'DIGITEVEN', purchase_reference: 'a' },
    };
    Object.assign(engine, {
        early_settlement_delay: 1100, fast_bot_purchase_type: 'DIGITEVEN', contractId: 42,
        data: { proposals: [], contract: {} }, proposal_templates: [template], store: { dispatch: () => {} },
        getPurchaseReference: () => 'b',
    });
    const finish = (amount = 200) => {
        engine.contractId = '';
        engine.data.contract = { contract_id: 42, is_sold: 1 };
        engine.proposal_templates = [{ ...template, amount, passthrough: { ...template.passthrough, purchase_reference: 'b' } }];
    };
    return { engine, calls, finish, template };
};

test('advance quote stays isolated and is consumed once for the matching changed stake', async () => {
    const { engine, calls, finish } = setup();
    engine.prepareNextStakeQuotes();
    await Promise.resolve();
    expect(calls.map(x => [x.proposal, x.amount, x.buy])).toEqual([[1, 100, undefined], [1, 200, undefined]]);
    expect(engine.data.proposals).toEqual([]);
    finish();
    expect(engine.useNextStakeQuote()).toBe(true);
    expect(engine.selectProposal('DIGITEVEN')).toEqual({ id: 'q200', askPrice: 200 });
    expect(engine.useNextStakeQuote()).toBe(false);
});

test('can reset to the original amount after a larger stake', async () => {
    const { engine, finish, template } = setup();
    engine.sniperInitialStake = 100;
    template.amount = 200;
    engine.prepareNextStakeQuotes();
    await Promise.resolve();
    finish(100);
    expect(engine.useNextStakeQuote()).toBe(true);
    expect(engine.selectProposal('DIGITEVEN').askPrice).toBe(100);
});

test('rejects wrong stake, open or unrelated contract, changed market, side, currency, socket, account and stale prices', async () => {
    for (const change of [
        e => { e.proposal_templates[0].amount = 300; },
        e => { e.data.contract.is_sold = 0; },
        e => { e.data.contract.contract_id = 43; },
        e => { e.proposal_templates[0].underlying_symbol = '1HZ50V'; },
        e => { e.proposal_templates[0].contract_type = 'DIGITODD'; },
        e => { e.proposal_templates[0].currency = 'EUR'; },
        () => { api_base.api = {}; },
        () => { api_base.account_info.loginid = 'other'; },
        e => { e.sniperQuotes.prices.forEach(price => { price.requested -= 5000; }); },
        e => { e.$scope = { stopped: true }; },
    ]) {
        const { engine, finish } = setup();
        engine.prepareNextStakeQuotes();
        await Promise.resolve();
        finish();
        change(engine);
        expect(engine.useNextStakeQuote()).toBe(false);
    }
});

test('bad or late speculative responses cannot become active', async () => {
    for (const alter of [
        () => { throw new Error('unavailable'); },
        reply => ({ ...reply, proposal: { id: 'bad', ask_price: 1 } }),
        reply => ({ ...reply, echo_req: { ...reply.echo_req, passthrough: {} } }),
        () => ({ error: { code: 'RateLimit' } }),
    ]) {
        const { engine, finish } = setup(alter);
        engine.prepareNextStakeQuotes();
        await Promise.resolve();
        finish();
        expect(engine.useNextStakeQuote()).toBe(false);
    }
    const { engine, finish } = setup();
    engine.prepareNextStakeQuotes();
    finish();
    expect(engine.useNextStakeQuote()).toBe(false);
    await Promise.resolve();
    expect(engine.data.proposals).toEqual([]);
});

test('other bots and virtual hook do not prefetch', () => {
    const { engine, calls } = setup();
    engine.early_settlement_delay = 1350;
    engine.prepareNextStakeQuotes();
    engine.early_settlement_delay = 1100;
    engine.virtual_hook = { is_enabled: true };
    engine.prepareNextStakeQuotes();
    expect(calls).toEqual([]);
});

test('a failed price does not disable prefetch on the next purchase or reuse a transport id', async () => {
    let fail = true;
    const { engine, calls, template, finish } = setup(reply => fail ? { error: { code: 'Unavailable' } } : reply);
    template.req_id = 77;
    engine.prepareNextStakeQuotes();
    await Promise.resolve();
    fail = false;
    engine.contractId = 43;
    engine.prepareNextStakeQuotes();
    await Promise.resolve();
    expect(calls.length).toBe(4);
    expect(calls.every(request => request.req_id === undefined)).toBe(true);
    finish();
    engine.data.contract.contract_id = 43;
    expect(engine.useNextStakeQuote()).toBe(true);
});

test('rate limits suspend speculative requests', async () => {
    const { engine, calls } = setup(() => ({ error: { code: 'RateLimit' } }));
    engine.prepareNextStakeQuotes();
    await Promise.resolve();
    engine.prepareNextStakeQuotes();
    expect(calls.length).toBe(2);
});

test('after raising the stake only reset and doubled prices are prepared, without a live proposal', async () => {
    const { engine, calls, finish, template } = setup();
    engine.sniperInitialStake = 100;
    template.amount = 200;
    engine.trade_option = { amount: 200 };
    engine.renewProposalsOnPurchase();
    await Promise.resolve();
    expect(calls.map(req => req.amount)).toEqual([100, 400]);
    expect(engine.data.proposals).toEqual([]);
    expect(engine.isNewTradeOption({ amount: 200 })).toBe(true);
    finish(400);
    expect(engine.useNextStakeQuote()).toBe(true);
    expect(engine.selectProposal('DIGITEVEN').askPrice).toBe(400);
});

test('a rejected alternate quote cannot interrupt an open contract or block a same-stake win', async () => {
    const { engine, calls, finish } = setup(reply => {
        if (reply.echo_req.amount === 200) throw new Error('Unavailable');
        return reply;
    });
    engine.renewProposalsOnPurchase();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls.length).toBe(2);
    expect(engine.data.proposals).toEqual([]);
    finish(100);
    expect(engine.useNextStakeQuote()).toBe(true);
    expect(engine.selectProposal('DIGITEVEN').askPrice).toBe(100);
});

test('expired or missing same-stake quotes require fresh pricing after settlement', async () => {
    const { engine, finish } = setup(() => ({ error: { code: 'Unavailable' } }));
    engine.trade_option = { amount: 100 };
    engine.renewProposalsOnPurchase();
    await Promise.resolve();
    finish(100);
    expect(engine.isNewTradeOption({ amount: 100 })).toBe(true);
    expect(engine.useNextStakeQuote()).toBe(false);
    expect(engine.data.proposals).toEqual([]);
});

const prepare = (side = 'DIGITEVEN') => {
    const context = setup();
    const { engine, template } = context;
    engine.fast_bot_purchase_type = side;
    template.contract_type = side;
    template.passthrough.contract_type = side;
    engine.sniperSettlement = {};
    engine.expectedContractId = id => String(id) === String(engine.contractId);
    engine.getPipSize = () => 2;
    engine.renewProposalsOnPurchase();
    return context;
};
const expired = { contract_id: 42, is_expired: 1, is_sold: 0, exit_spot: '12.30' };
const expiryOnly = { ...expired, exit_spot: null, date_expiry: 17, underlying_symbol: '1HZ25V' };
const marketTick = { symbol: '1HZ25V', epoch: 17, quote: 12.3, pip_size: 2 };

test('one fresh post-purchase tick can price the next stake but cannot start another contract', async () => {
    for (const [symbol, start] of [['1HZ25V', 16], ['R_75', 15], ['JD10', 16], ['JD100', 15]]) {
        for (const side of ['DIGITEVEN', 'DIGITODD']) {
            const { engine, calls, template, finish } = prepare(side);
            template.underlying_symbol = symbol;
            engine.early_settlement_delay = symbol.startsWith('1HZ') ? 1100 : 2100;
            engine.renewProposalsOnPurchase({ contract_id: '42', start_time: String(start) });
            engine.observeSniperQuoteTick({ ...marketTick, symbol, epoch: start });
            engine.observeSniperQuoteTick({ ...marketTick, symbol: 'R_10' });
            expect(calls.length).toBe(0);
            engine.observeSniperQuoteTick({ ...marketTick, symbol });
            const amount = side === 'DIGITEVEN' ? 100 : 200;
            expect(calls.map(r => [r.proposal, r.buy, r.amount, r.duration, r.duration_unit, r.underlying_symbol, r.contract_type]))
                .toEqual([[1, undefined, amount, 1, 't', symbol, side]]);
            engine.observeSniperQuoteTick({ ...marketTick, symbol });
            engine.prepareExpiredQuote(expired);
            await Promise.resolve();
            expect(calls.length).toBe(1);
            expect(engine.contractId).toBe(42);
            expect(engine.data.proposals).toEqual([]);
            finish(amount);
            expect(engine.useNextStakeQuote()).toBe(true);
            expect(engine.useNextStakeQuote()).toBe(false);
        }
    }
});

test('an unverified start, a missed first tick or a changed contract leaves expiry pricing available', () => {
    for (const buy of [
        { contract_id: 43, start_time: 16 }, { contract_id: 42, start_time: 15 },
        { contract_id: 42, start_time: 'invalid' }, { contract_id: 42, start_time: 18 },
    ]) {
        const { engine, calls } = prepare();
        engine.renewProposalsOnPurchase(buy);
        engine.observeSniperQuoteTick(marketTick);
        expect(calls.length).toBe(0);
        engine.prepareExpiredQuote(expired);
        expect(calls.length).toBe(1);
    }
});

test('first-tick pricing respects the shared request budget and can fall back to expiry', () => {
    jest.useFakeTimers();
    try {
        const { engine, calls } = prepare();
        for (let i = 0; i < 74; i++) noteSniperCall(api_base.api);
        jest.advanceTimersByTime(59900);
        engine.renewProposalsOnPurchase({ contract_id: 42, start_time: 16 });
        engine.observeSniperQuoteTick(marketTick);
        expect(calls.length).toBe(0);
        jest.advanceTimersByTime(100);
        engine.prepareExpiredQuote(expired);
        expect(calls.map(r => r.amount)).toEqual([100]);
    } finally {
        jest.useRealTimers();
    }
});

test('an incorrect first-tick hint cannot override the settled strategy amount', async () => {
    const { engine, calls, finish } = prepare();
    engine.renewProposalsOnPurchase({ contract_id: 42, purchase_time: 16 });
    engine.observeSniperQuoteTick(marketTick);
    await Promise.resolve();
    expect(calls.map(r => r.amount)).toEqual([100]);
    finish(200);
    expect(engine.useNextStakeQuote()).toBe(false);
    expect(engine.data.proposals).toEqual([]);
});

test('the exact market tick can arrive before or after expiry and prepares at most one price', async () => {
    for (const tickFirst of [true, false]) {
        for (const side of ['DIGITEVEN', 'DIGITODD']) {
            const { engine, calls, finish } = prepare(side);
            engine.getPipSize = () => 0;
            if (tickFirst) engine.observeSniperQuoteTick(marketTick);
            else engine.prepareExpiredQuote(expiryOnly);
            expect(calls.length).toBe(0);
            if (tickFirst) engine.prepareExpiredQuote(expiryOnly);
            else engine.observeSniperQuoteTick(marketTick);
            engine.observeSniperQuoteTick(marketTick);
            engine.prepareExpiredQuote(expiryOnly);
            await Promise.resolve();
            const amount = side === 'DIGITEVEN' ? 100 : 200;
            expect(calls.map(r => [r.proposal, r.amount, r.buy])).toEqual([[1, amount, undefined]]);
            expect(engine.data.proposals).toEqual([]);
            expect(engine.contractId).toBe(42);
            finish(amount);
            expect(engine.useNextStakeQuote()).toBe(true);
        }
    }
});

test('can recover precision from a later matching tick if market metadata is still loading', () => {
    const { engine, calls } = prepare();
    engine.getPipSize = () => { throw new Error('Tick service not ready'); };
    engine.prepareExpiredQuote({ ...expiryOnly, entry_spot_time: 17, entry_spot: 12.3 });
    expect(calls.length).toBe(0);
    engine.observeSniperQuoteTick({ ...marketTick, pip_size: 3 });
    expect(calls.map(r => r.amount)).toEqual([100]);
});

test('uses the legacy symbol and exit tick time on a plain volatility index', () => {
    const { engine, calls, template } = prepare('DIGITODD');
    engine.early_settlement_delay = 2100;
    delete template.underlying_symbol;
    template.symbol = 'R_100';
    engine.observeSniperQuoteTick({ ...marketTick, symbol: 'R_100', quote: 12.313, pip_size: 3 });
    engine.prepareExpiredQuote({ ...expired, exit_spot: null, exit_tick_time: 17, underlying: 'R_100' });
    expect(calls.map(r => [r.symbol, r.contract_type, r.amount])).toEqual([['R_100', 'DIGITODD', 100]]);
});

test('uses existing history only at expiry with precision from matching symbol metadata', () => {
    for (const info of [{ symbol: '1HZ25V', pip: '0.01' }, { underlying_symbol: '1HZ25V', pip_size: 0.01 }]) {
        const { engine, calls } = prepare();
        const ticks = new Map([['1HZ25V', [{ epoch: 17, quote: 12.31 }, { epoch: 18, quote: 12.32 }]]]);
        engine.$scope = { ticksService: { ticks } };
        engine.getPipSize = () => undefined;
        api_base.active_symbols = [info];
        try {
            engine.prepareExpiredQuote(expiryOnly);
            expect(calls.map(r => r.amount)).toEqual([200]);
        } finally {
            delete api_base.active_symbols;
        }
    }
});

test('ignores unrelated ticks, missing precision, conflicting prices and inactive runs', () => {
    for (const delta of [
        { epoch: 16 }, { epoch: 18 }, { symbol: '1HZ50V' }, { quote: 'NaN' },
        { pip_size: undefined }, { pip_size: -1 }, { pip_size: 0.015 },
    ]) {
        const { engine, calls } = prepare();
        engine.getPipSize = () => undefined;
        engine.prepareExpiredQuote(expiryOnly);
        engine.observeSniperQuoteTick({ ...marketTick, ...delta });
        expect(calls.length).toBe(0);
    }
    for (const change of [
        e => { e.$scope = { stopped: true }; }, e => { e.contractId = 43; },
        () => { api_base.api = {}; }, () => { api_base.account_info.loginid = 'new'; },
    ]) {
        const { engine, calls } = prepare();
        engine.prepareExpiredQuote(expiryOnly);
        change(engine);
        engine.observeSniperQuoteTick(marketTick);
        expect(calls.length).toBe(0);
    }
    const { engine, calls } = prepare();
    engine.observeSniperQuoteTick(marketTick);
    engine.prepareExpiredQuote({ ...expiryOnly, exit_spot: '12.31' });
    engine.prepareExpiredQuote({ ...expiryOnly, exit_spot_time: 18 });
    engine.prepareExpiredQuote({ ...expiryOnly, contract_type: 'DIGITODD' });
    expect(calls.length).toBe(0);
});

test('the FAST watcher requests one isolated quote per expiry and preserves trailing zeroes on both sides', async () => {
    for (const [side, spot, next] of [
        ['DIGITEVEN', 12.3, 100], ['DIGITEVEN', '12.31', 200],
        ['DIGITODD', '12.30', 200], ['DIGITODD', 12.31, 100],
    ]) {
        const { engine, calls, finish } = prepare(side);
        expect(calls.length).toBe(0);
        engine.prepareExpiredQuote({ ...expired, exit_spot: spot });
        engine.prepareExpiredQuote({ ...expired, exit_spot: spot });
        await Promise.resolve();
        expect(calls.map(r => [r.proposal, r.amount, r.buy])).toEqual([[1, next, undefined]]);
        expect(engine.data.proposals).toEqual([]);
        expect(engine.contractId).toBe(42);
        finish(next);
        expect(engine.useNextStakeQuote()).toBe(true);
        expect(engine.selectProposal(side).askPrice).toBe(next);
        expect(engine.useNextStakeQuote()).toBe(false);
    }
});

test('a different stake from the strategy always overrides the price hint', async () => {
    const { engine, calls, finish } = prepare();
    engine.prepareExpiredQuote(expired);
    await Promise.resolve();
    expect(calls[0].amount).toBe(100);
    finish(200);
    expect(engine.useNextStakeQuote()).toBe(false);
    expect(engine.data.proposals).toEqual([]);
});

test('one-tick entry is a price hint only with a matching expiry epoch', async () => {
    const { engine, calls } = prepare();
    const contract = { ...expired, exit_spot: undefined, entry_spot: '11.27', entry_spot_time: 17 };
    engine.prepareExpiredQuote({ ...contract, date_expiry: 18 });
    expect(calls.length).toBe(0);
    engine.prepareExpiredQuote({ ...contract, date_expiry: 17 });
    expect(calls.map(r => r.amount)).toEqual([200]);
});

test('rejects premature, mismatched, insufficient and stale hints without any purchase or pricing burst', () => {
    for (const delta of [
        { contract_id: 43 }, { is_expired: '0' }, { is_sold: 1 }, { exit_spot: null },
        { exit_spot: '12.345' }, { exit_spot: 'NaN' }, { exit_spot: -4 }, { pip_size: -1 },
        { underlying_symbol: 'R_25' }, { contract_type: 'DIGITODD' },
    ]) {
        const { engine, calls } = prepare();
        engine.prepareExpiredQuote({ ...expired, ...delta });
        expect(calls.length).toBe(0);
    }
    const { engine, calls } = prepare();
    engine.getPipSize = () => undefined;
    engine.prepareExpiredQuote(expired);
    expect(calls.length).toBe(0);
    api_base.account_info.loginid = 'another';
    engine.prepareExpiredQuote({ ...expired, pip_size: 2 });
    expect(calls.length).toBe(0);
});

test('high trading traffic leaves room for normal prices and buys by suppressing optional quotes', () => {
    const { engine, calls, finish } = prepare();
    for (let i = 0; i < 74; i++) noteSniperCall(api_base.api);
    engine.prepareExpiredQuote(expired);
    expect(calls.length).toBe(0);
    finish(100);
    expect(engine.useNextStakeQuote()).toBe(false);
});

test('a deferred request only sends a fresh quote if the same run, socket, account and template remain active', async () => {
    jest.useFakeTimers();
    try {
        for (const change of ['stop', 'socket', 'account', 'template', 'cleanup', 'none']) {
            const { engine, calls, finish } = prepare();
            let cleanup;
            api_base.pushSubscription = handler => { cleanup = handler; };
            finish(100);
            for (let i = 0; i < 76; i++) noteSniperCall(api_base.api);
            engine.requestProposals();
            expect(calls.length).toBe(0);
            if (change === 'stop') engine.$scope = { stopped: true };
            if (change === 'socket') api_base.api = {};
            if (change === 'account') api_base.account_info.loginid = 'another';
            if (change === 'template') engine.proposal_templates = [{ ...engine.proposal_templates[0] }];
            if (change === 'cleanup') cleanup.unsubscribe();
            jest.advanceTimersByTime(59999);
            expect(calls.length).toBe(0);
            jest.advanceTimersByTime(1);
            await Promise.resolve();
            expect(calls.length).toBe(change === 'none' ? 1 : 0);
            if (change === 'none') {
                expect(calls[0].proposal).toBe(1);
                expect(calls[0].buy).toBe(undefined);
            }
            cleanup.unsubscribe();
        }
    } finally {
        jest.useRealTimers();
    }
});

test('an already prepared price is discarded when fresh demand would exceed the budget', async () => {
    const { engine, finish } = prepare();
    engine.prepareExpiredQuote(expired);
    await Promise.resolve();
    finish(100);
    for (let i = 0; i < 76; i++) noteSniperCall(api_base.api);
    expect(engine.useNextStakeQuote()).toBe(false);
    expect(engine.data.proposals).toEqual([]);
});
