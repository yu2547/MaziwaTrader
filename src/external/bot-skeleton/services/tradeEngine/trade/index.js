import { applyMiddleware, createStore } from 'redux';
import { thunk } from 'redux-thunk';
import { localize } from '@deriv-com/translations';
import { config } from '../../../constants/config';
import { MessageTypes } from '../../../constants/messages';
import { createError } from '../../../utils/error';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { checkBlocksForProposalRequest, doUntilDone, readVirtualHookFromWorkspace } from '../utils/helpers';
import { expectInitArg } from '../utils/sanitize';
import {
    cancelEarlySettlementCheck,
    getAlphaSettlementDelay,
    getFastBotPurchaseType,
    getSignalSniperSettlementDelay,
    isSignalSniperFastExecution,
    takeFastReadyWatch,
} from '../utils/fast-bot-execution';
import { canPurchase, isSlowExecution } from '../utils/run-pacing';
import VirtualHookRunner from '../utils/virtual-hook-runner';
import { proposalsReady, start } from './state/actions';
import * as constants from './state/constants';
import rootReducer from './state/reducers';
import Balance from './Balance';
import OpenContract from './OpenContract';
import Proposal from './Proposal';
import Purchase from './Purchase';
import Sell from './Sell';
import Ticks from './Ticks';
import Total from './Total';

const watchBefore = store =>
    watchScope({
        store,
        stopScope: constants.DURING_PURCHASE,
        passScope: constants.BEFORE_PURCHASE,
        passFlag: 'proposalsReady',
    });

const watchDuring = store =>
    watchScope({
        store,
        stopScope: constants.STOP,
        passScope: constants.DURING_PURCHASE,
        passFlag: 'openContract',
    });

/**
 * Resolves true when the generated code should run its loop body again, false
 * when the scope has moved on and the loop should end. Both `watch('before')`
 * and `watch('during')` are loop conditions, so "true" has to mean "there is
 * something new to act on" - repeating it on every store notification would
 * spin the strategy's before/during block with no tick in between.
 *
 * The tick baseline is per call. It used to be a single module-level
 * `prevTick` shared by every watcher in the app, and since two TradeEngine
 * instances watching the same symbol see identical epochs, whichever
 * subscriber ran first recorded the epoch and the other then saw its own tick
 * as "not new" and ignored it.
 *
 * The pass condition is evaluated on a transition rather than only on a tick.
 * A condition already satisfied when the watch starts is not news - the body
 * has just run for that state, so the next run waits for a tick, exactly as
 * before. A condition that becomes satisfied while watching is news and
 * resolves immediately. That is the OPEN_CONTRACT case: the reducer sets
 * `openContract: true` without touching `newTick`, so the notification carrying
 * a real, matched open contract was discarded, and a bot holding that contract
 * stayed parked here until the next tick - forever, if its tick monitor had
 * meanwhile been taken over by another engine.
 *
 * Leaving the scope ends the loop and is never gated on a tick: an exit cannot
 * spin, and delaying it only delays the next stage.
 */
export const watchScope = ({ store, stopScope, passScope, passFlag }) => {
    // in case watch is called after stop is fired
    if (store.getState().scope === stopScope) {
        return Promise.resolve(false);
    }

    const passes = state => state.scope === passScope && Boolean(state[passFlag]);

    let previous_tick = store.getState().newTick;
    let was_passing = passes(store.getState());

    return new Promise(resolve => {
        const unsubscribe = store.subscribe(() => {
            const newState = store.getState();

            if (newState.scope === stopScope) {
                unsubscribe();
                resolve(false);
                return;
            }

            const is_passing = passes(newState);
            const has_new_tick = newState.newTick !== previous_tick;
            previous_tick = newState.newTick;

            if (is_passing && (!was_passing || has_new_tick)) {
                unsubscribe();
                resolve(true);
                return;
            }

            was_passing = is_passing;
        });
    });
};

export default class TradeEngine extends Balance(Purchase(Sell(OpenContract(Proposal(Ticks(Total(class {}))))))) {
    constructor($scope) {
        super();
        this.observer = $scope.observer;
        this.$scope = $scope;
        this.observe();
        this.data = {
            contract: {},
            proposals: [],
        };
        this.subscription_id_for_accumulators = null;
        this.is_proposal_requested_for_accumulators = false;
        // Constructed disabled; start() configures it from the workspace.
        this.virtual_hook = new VirtualHookRunner();
        this.store = createStore(rootReducer, applyMiddleware(thunk));

        // observeBalance/observeProposals/observeOpenContract (called by observe()
        // above) each bind their own api_base.api.onMessage() listener once, at
        // construction time, to whichever socket is live *right now*. If api_base
        // later replaces that socket (a forced reconnect), those listeners are left
        // listening to a dead socket's message stream forever - balance/proposal/
        // contract updates would silently stop reaching a running bot until a full
        // page reload. api_base.onReconnected is a single-slot callback (not an
        // accumulating event registration - see api-base.ts for why that matters
        // given a new TradeEngine is constructed on every bot run) that fires once
        // subscriptions are confirmed restored after a reconnect; re-running
        // observe() rebinds all three listeners against the current api_base.api,
        // and ticksService needs the same treatment for its own tick/candle
        // subscriptions.
        api_base.onReconnected(() => {
            this.observe();
            this.$scope.ticksService?.restoreSubscriptions?.();

            // The new socket's all-contracts subscription reports only contracts
            // that are still open. One that settled while the socket was being
            // replaced - a one-tick contract easily does - is never reported on
            // it at all, so it is read back directly rather than waited for.
            if (this.sniperSettlement) this.sniperSettlement.reconnect();
            else if (this.contractId) this.queryOpenContract(this.contractId);

            // Prices are subscriptions too, and they died with the old socket.
            // Nothing re-requested them, so a run between trades sat on "Bot is
            // starting" until the proposal watchdog reported it. Only for a run
            // that has actually asked for prices.
            if (this.is_proposal_subscription_required && this.proposal_templates) {
                this.renewProposalsOnPurchase();
            }
        });
    }

    init(...args) {
        const [token, options] = expectInitArg(args);
        const { symbol } = options;

        this.initArgs = args;
        this.options = options;
        this.startPromise = this.loginAndGetBalance(token);

        if (!this.checkTicksPromiseExists()) this.watchTicks(symbol);
    }

    start(tradeOptions) {
        if (!this.options) {
            throw createError('NotInitialized', localize('Bot.init is not called'));
        }

        globalObserver.emit('bot.running');

        const validated_trade_options = this.validateTradeOptions(tradeOptions);

        // The currency arrives baked into the generated code, fixed at the
        // moment the workspace generated it - which is routinely before the
        // trading connection is up, since loading a strategy does not wait for
        // one. Whatever it was resolved to then, the run has to price in the
        // account it is actually connected to now, so it is rebound here
        // rather than trusted. Nothing else about the trade options is touched:
        // stake, duration, barriers and contract types are the strategy's.
        const account_currency = api_base.account_info?.currency;

        this.tradeOptions = {
            ...validated_trade_options,
            ...(account_currency ? { currency: account_currency } : {}),
            symbol: this.options.symbol,
        };
        this.store.dispatch(start());
        this.checkLimits(validated_trade_options);

        // Read once per run, from the block the user actually ticked. Disabled
        // is the default and costs nothing, so a bot without the hook behaves
        // exactly as it did before this existed.
        this.virtual_hook.configure(readVirtualHookFromWorkspace());
        if (this.virtual_hook.is_enabled) {
            globalObserver.emit('ui.log.notify', {
                message: localize(
                    'Virtual Hook on: watching for {{steps}} virtual loss(es) before trading real money.',
                    { steps: this.virtual_hook.settings.max_virtual_loss_steps }
                ),
                message_type: MessageTypes.NOTIFY,
                className: 'journal__text',
                sound: config().lists.NOTIFICATION_SOUND[0][1],
            });
        }

        // These exact catalogue bots have no tick-conditioned entry. Allow
        // their first before-purchase watch to consume an already-ready price
        // rather than waiting for a redundant next tick after settlement.
        const workspace = typeof window !== 'undefined' ? window.Blockly?.derivWorkspace : undefined;
        this.fast_bot_purchase_type = getFastBotPurchaseType(workspace, this.options, this.tradeOptions);
        this.early_settlement_delay = getSignalSniperSettlementDelay(
            workspace,
            this.options,
            this.fast_bot_purchase_type
        ) ?? getAlphaSettlementDelay(workspace, this.options, this.tradeOptions);
        this.fast_first_before_watch = Boolean(this.fast_bot_purchase_type && !this.virtual_hook.is_enabled);
        this.makeDirectPurchaseDecision();
    }

    loginAndGetBalance(token) {
        if (this.token === token) {
            return Promise.resolve();
        }
        // for strategies using total runs, GetTotalRuns function is trying to get loginid and it gets called before Proposals calls.
        // the below required loginid to be set in Proposal calls where loginAndGetBalance gets resolved.
        // Earlier this used to happen as soon as we get ticks_history response and by the time GetTotalRuns gets called we have required info.
        this.accountInfo = api_base.account_info;
        this.token = api_base.token;
        return new Promise(resolve => {
            // Try to recover from a situation where API doesn't give us a correct response on
            // "proposal_open_contract" which would make the bot run forever. When there's a "sell"
            // event, wait a couple seconds for the API to give us the correct "proposal_open_contract"
            // response, if there's none after x seconds. Send an explicit request, which _should_
            // solve the issue. This is a backup!
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                // The FAST watcher receives sells in observeOpenContract(),
                // including on a replacement socket. Never start a second read.
                if (!this.sniperSettlement && data.msg_type === 'transaction' && data.transaction?.action === 'sell') {
                    // The sell transaction is evidence that Deriv has settled
                    // this exact contract, not permission to assume its result.
                    // Only the targeted bots get the shorter direct lookup.
                    if (this.fast_bot_purchase_type || this.early_settlement_delay) {
                        const contract_id = data.transaction.contract_id;
                        if (!this.expectedContractId(contract_id) || this.$scope?.stopped || api_base.is_stopping) return;
                        // A sell event already provides a faster recovery trigger.
                        // Do not leave the earlier one-shot settlement read queued.
                        cancelEarlySettlementCheck(this);
                        clearTimeout(this.transaction_recovery_timeout);
                        // Allow a prompt sold stream update to cancel this read. Only
                        // SignalSniper FAST shortens the grace period. The lookup
                        // still has to return a confirmed result before restarting.
                        const recoveryDelay = isSignalSniperFastExecution(this) && !isSlowExecution() ? 0 : 250;
                        this.transaction_recovery_timeout = setTimeout(() => {
                            if (this.expectedContractId(contract_id) && !this.$scope?.stopped && !api_base.is_stopping) {
                                this.queryOpenContract(contract_id);
                            }
                        }, recoveryDelay);
                        return;
                    }
                    this.transaction_recovery_timeout = setTimeout(() => {
                        const { contract } = this.data;
                        const is_same_contract = contract.contract_id === data.transaction.contract_id;
                        const is_open_contract = contract.status === 'open';
                        if (is_same_contract && is_open_contract) {
                            doUntilDone(() => {
                                api_base.api.send({ proposal_open_contract: 1, contract_id: contract.contract_id });
                            }, ['PriceMoved']);
                        }
                    }, 1500);
                }
                resolve();
            });
            api_base.pushSubscription(subscription);
        });
    }

    observe() {
        this.observeOpenContract();
        this.observeBalance();
        this.observeProposals();
    }

    watch(watchName) {
        if (watchName === 'before') {
            if (takeFastReadyWatch(this, constants.BEFORE_PURCHASE, !api_base.is_stopping && api_base.is_authorized && canPurchase())) {
                return Promise.resolve(true);
            }
            return watchBefore(this.store);
        }
        return watchDuring(this.store);
    }

    makeDirectPurchaseDecision() {
        const { has_payout_block, is_basis_payout } = checkBlocksForProposalRequest();
        // The OTP transport always goes through a proposal, whatever the
        // strategy looks like. The direct path buys from a `parameters`
        // object built locally, and the Options API rejects that object -
        // "Input validation failed: parameters" - where it accepts the
        // proposal request this app has already exercised against it live.
        // Buying by proposal id sends `{buy: <id>, price}` and no parameters
        // at all, so there is nothing left for it to disagree with.
        this.is_proposal_subscription_required = has_payout_block || is_basis_payout || api_base.is_otp_transport;

        if (this.is_proposal_subscription_required) {
            this.makeProposals({ ...this.options, ...this.tradeOptions });
            this.checkProposalReady();
        } else {
            this.store.dispatch(proposalsReady());
        }
    }
}
