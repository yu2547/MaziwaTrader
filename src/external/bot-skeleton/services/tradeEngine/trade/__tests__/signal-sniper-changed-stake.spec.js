import { api_base } from '../../../api/api-base';
import Proposal from '../Proposal';

jest.mock('../../../api/api-base', () => ({ api_base: {} }));
jest.mock('../../utils/run-pacing', () => ({ canPurchase: () => true, isSlowExecution: () => false }));
jest.mock('../../utils/run-timing', () => ({ markTiming: () => {} }));
jest.mock('../../utils/helpers', () => ({ getUUID: () => String(Math.random()) }));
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
    engine.prepareChangedStakeQuotes();
    await Promise.resolve();
    expect(calls.map(x => [x.proposal, x.amount, x.buy])).toEqual([[1, 200, undefined]]);
    expect(engine.data.proposals).toEqual([]);
    finish();
    expect(engine.useChangedStakeQuote()).toBe(true);
    expect(engine.selectProposal('DIGITEVEN')).toEqual({ id: 'q200', askPrice: 200 });
    expect(engine.useChangedStakeQuote()).toBe(false);
});

test('can reset to the original amount after a larger stake', async () => {
    const { engine, finish, template } = setup();
    engine.sniperInitialStake = 100;
    template.amount = 200;
    engine.prepareChangedStakeQuotes();
    await Promise.resolve();
    finish(100);
    expect(engine.useChangedStakeQuote()).toBe(true);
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
        engine.prepareChangedStakeQuotes();
        await Promise.resolve();
        finish();
        change(engine);
        expect(engine.useChangedStakeQuote()).toBe(false);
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
        engine.prepareChangedStakeQuotes();
        await Promise.resolve();
        finish();
        expect(engine.useChangedStakeQuote()).toBe(false);
    }
    const { engine, finish } = setup();
    engine.prepareChangedStakeQuotes();
    finish();
    expect(engine.useChangedStakeQuote()).toBe(false);
    await Promise.resolve();
    expect(engine.data.proposals).toEqual([]);
});

test('other bots and virtual hook do not prefetch', () => {
    const { engine, calls } = setup();
    engine.early_settlement_delay = 1350;
    engine.prepareChangedStakeQuotes();
    engine.early_settlement_delay = 1100;
    engine.virtual_hook = { is_enabled: true };
    engine.prepareChangedStakeQuotes();
    expect(calls).toEqual([]);
});

test('a failed price does not disable prefetch on the next purchase or reuse a transport id', async () => {
    let fail = true;
    const { engine, calls, template, finish } = setup(reply => fail ? { error: { code: 'Unavailable' } } : reply);
    template.req_id = 77;
    engine.prepareChangedStakeQuotes();
    await Promise.resolve();
    fail = false;
    engine.contractId = 43;
    engine.prepareChangedStakeQuotes();
    await Promise.resolve();
    expect(calls.length).toBe(2);
    expect(calls[1].req_id).toBe(undefined);
    finish();
    engine.data.contract.contract_id = 43;
    expect(engine.useChangedStakeQuote()).toBe(true);
});

test('rate limits suspend speculative requests', async () => {
    const { engine, calls } = setup(() => ({ error: { code: 'RateLimit' } }));
    engine.prepareChangedStakeQuotes();
    await Promise.resolve();
    engine.prepareChangedStakeQuotes();
    expect(calls.length).toBe(1);
});
