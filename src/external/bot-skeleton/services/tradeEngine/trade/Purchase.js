import { localize } from '@deriv-com/translations';
import { config } from '../../../constants/config';
import { LogTypes, MessageTypes } from '../../../constants/messages';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { contractStatus, info, log } from '../utils/broadcast';
import { isSignalSniperFastExecution } from '../utils/fast-bot-execution';
import { noteSniperCall } from '../utils/signal-sniper-traffic';
import { submitSignalSniperPurchase } from '../utils/signal-sniper-purchase';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { canPurchase, markPurchased } from '../utils/run-pacing';
import { markTiming } from '../utils/run-timing';
import { canEvaluateVirtually } from '../utils/virtual-hook-runner';
import { purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';

export default Engine =>
    class Purchase extends Engine {
        // Both were module-level, so every TradeEngine in the page shared one
        // copy. purchase_reference is the token Proposal.js matches a returned
        // price against (`proposal.purchase_reference === getPurchaseReference()`),
        // so a second engine regenerating it invalidated the first engine's
        // prices mid-run; delay_index is the retry backoff position for this
        // run only. Both belong to the engine that is trading.
        delay_index = 0;
        purchase_reference = undefined;

        purchase(contract_type) {
            // Prevent calling purchase twice
            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }

            // Paused, or held back by SLOW execution. Returning here leaves the
            // run exactly where it was - still in the before-purchase scope,
            // still watching ticks - so the bot is asked again on the next one
            // and goes straight through the moment it is released. Nothing is
            // cancelled, nothing is queued, and a run that is never released
            // simply never buys again until it is stopped.
            if (!canPurchase() || (this.fast_bot_purchase_type && (this.$scope?.stopped || api_base.is_stopping || !api_base.is_authorized))) {
                return Promise.resolve();
            }

            if (isSignalSniperFastExecution(this) && this.signal_sniper_buy_pending) return Promise.resolve();

            // Virtual Hook: while it is watching, this contract is scored on
            // paper and no `buy` is sent. Returning to the before-purchase
            // scope afterwards puts the bot back here for the next tick,
            // without a contract ever existing - so nothing reaches
            // Transactions, Summary or the balance.
            if (this.virtual_hook?.isWatching()) {
                const { duration, duration_unit, prediction } = this.tradeOptions ?? {};
                if (canEvaluateVirtually(contract_type, duration_unit)) {
                    return this.runVirtualContract(contract_type, Number(duration) || 1, prediction);
                }
                this.virtual_hook.standDown(contract_type);
            }

            const onSuccess = response => {
                markTiming('buy_accepted');
                // Starts SLOW's clock from the purchase Deriv actually took,
                // not from the attempt: a refused buy must not hold the next
                // one back as though it had gone through.
                markPurchased();
                // Don't unnecessarily send a forget request for a purchased contract.
                const { buy } = response;

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.contractId = buy.contract_id;
                this.store.dispatch(purchaseSuccessful());
                // From here the run waits on this contract's result - which
                // must arrive whatever happens to the stream carrying it.
                this.startContractWatchdog();

                if (this.is_proposal_subscription_required) {
                    this.renewProposalsOnPurchase(this.sniperSettlement ? buy : undefined);
                }

                this.delay_index = 0;
                log(LogTypes.PURCHASE, { longcode: buy.longcode, transaction_id: buy.transaction_id });
                info({
                    accountID: this.accountInfo.loginid,
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                });
            };

            if (this.is_proposal_subscription_required) {
                const { id, askPrice } = this.selectProposal(contract_type);
                const limitError = this.signal_sniper_loss_guard?.beforeBuy(askPrice, this.tradeOptions.basis, this.tradeOptions.currency);
                if (limitError) return Promise.reject(Object.assign(new Error(limitError), { code: 'ContractCreationFailure' }));

                const action = () => {
                    markTiming('buy_sent');
                    return api_base.api.send({ buy: id, price: askPrice });
                };

                this.isSold = false;

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (isSignalSniperFastExecution(this)) {
                    return this.purchaseSignalSniper({ buy: id, price: askPrice }, contract_type, onSuccess, true);
                }
                if (!this.options.timeMachineEnabled) {
                    return doUntilDone(action).then(onSuccess);
                }

                return recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        // if disconnected no need to resubscription (handled by live-api)
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    this.delay_index++
                ).then(onSuccess);
            }
            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions, api_base.is_otp_transport);
            const limitError = this.signal_sniper_loss_guard?.beforeBuy(trade_option.price, this.tradeOptions.basis, this.tradeOptions.currency);
            if (limitError) return Promise.reject(Object.assign(new Error(limitError), { code: 'ContractCreationFailure' }));
            const action = () => api_base.api.send(trade_option);

            this.isSold = false;

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (isSignalSniperFastExecution(this)) {
                return this.purchaseSignalSniper(trade_option, contract_type, onSuccess, false);
            }
            if (!this.options.timeMachineEnabled) {
                return doUntilDone(action).then(onSuccess);
            }

            return recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                this.delay_index++
            ).then(onSuccess);
        }
        purchaseSignalSniper(initialRequest, contract_type, onSuccess, hasQuote) {
            const api = api_base.api;
            const options = this.tradeOptions;
            const templates = this.proposal_templates;
            const template = hasQuote && templates?.find(item => item.contract_type === contract_type);
            const reference = this.getPurchaseReference();
            const mayPurchase = () => api && api === api_base.api && api_base.is_authorized &&
                !api_base.is_stopping && !this.$scope?.stopped && !this.contractId && canPurchase() &&
                this.store.getState().scope === BEFORE_PURCHASE &&
                isSignalSniperFastExecution(this) && this.fast_bot_purchase_type === contract_type &&
                this.tradeOptions === options &&
                (!hasQuote || this.getPurchaseReference() === reference);
            const refreshQuote = template ? async () => {
                noteSniperCall(api);
                const reply = await api.send(template);
                const echo = reply?.echo_req;
                // Only a correlated quote for the same exact market, side,
                // stake and duration is eligible for the single replacement buy.
                if (reply?.error || !echo || echo.contract_type !== template.contract_type ||
                    Number(echo.amount) !== Number(template.amount) || echo.basis !== template.basis ||
                    echo.currency !== template.currency ||
                    Number(echo.duration) !== Number(template.duration) || echo.duration_unit !== template.duration_unit ||
                    (echo.underlying_symbol ?? echo.symbol) !== (template.underlying_symbol ?? template.symbol)) {
                    throw new Error('Mismatched replacement quote');
                }
                return reply.proposal;
            } : null;
            this.signal_sniper_buy_pending = true;
            return submitSignalSniperPurchase({
                initialRequest,
                send: request => api.send(request),
                refreshQuote,
                mayPurchase,
                onAttempt: () => markTiming('buy_sent', { requests: noteSniperCall(api) }),
            }).then(response => {
                if (response) onSuccess(response);
            }).finally(() => {
                this.signal_sniper_buy_pending = false;
            });
        }

        /**
         * Scores one paper contract off the live tick stream, then hands the
         * bot back to the before-purchase scope so the next tick is
         * considered. No request is sent and no contract is created.
         */
        async runVirtualContract(contract_type, duration, prediction) {
            const pip_size = this.getPipSize();

            // Raw, because the epoch is what marks "the tick we started from".
            // Seeding the baseline from the entry tick is the whole point: with
            // no baseline the first poll returns the tick that is already
            // there - the entry tick itself - and a one-tick contract would be
            // scored against its own entry. For rise/fall that is `X > X`,
            // false every time, so the hook would count losses that never
            // happened and commit real money early.
            const entry = await this.getLastTick(true).catch(() => null);
            if (!entry) return this.finishVirtualContract(null, contract_type);
            let last_epoch = entry.epoch;

            // Held per contract rather than on this.data, so two runs can never
            // inherit each other's position in the tick stream.
            const nextTick = () =>
                new Promise(resolve => {
                    let timer;
                    const poll = setInterval(async () => {
                        const tick = await this.getLastTick(true).catch(() => null);
                        if (!tick || tick.epoch === last_epoch) return;
                        clearInterval(poll);
                        clearTimeout(timer);
                        last_epoch = tick.epoch;
                        resolve(tick.quote);
                    }, 300);
                    // A stalled feed must not hold the bot here forever.
                    timer = setTimeout(() => {
                        clearInterval(poll);
                        resolve(null);
                    }, 60000);
                });

            const entry_tick = entry.quote;

            const is_win = await this.virtual_hook.score({
                contract_type,
                prediction,
                duration,
                pip_size,
                entry_tick,
                nextTick,
            });

            return this.finishVirtualContract(is_win, contract_type);
        }

        /**
         * Reports one virtual result and hands the bot back to the
         * before-purchase scope. Shared so every exit from a virtual contract -
         * scored, unscoreable, or no entry tick at all - returns control the
         * same way. An exit that forgot to REVERT would leave the bot sitting
         * in before-purchase with nothing driving it, which looks exactly like
         * the silent stall this engine has already been debugged for once.
         */
        finishVirtualContract(is_win, contract_type) {
            if (is_win === null) {
                // Could not be scored - stand down rather than invent a result.
                this.virtual_hook.standDown(contract_type);
            } else {
                // Its own journal line rather than a contract log type - this
                // is not a trade, and it must not read like one.
                globalObserver.emit('ui.log.notify', {
                    message: this.virtual_hook.isWatching()
                        ? localize('Virtual trade {{result}} - no money at risk.', {
                              result: is_win ? localize('won') : localize('lost'),
                          })
                        : localize('Virtual trade lost. Trading for real from the next entry.'),
                    message_type: MessageTypes.NOTIFY,
                    className: 'journal__text',
                    sound: config().lists.NOTIFICATION_SOUND[0][1],
                });
            }

            this.observer.emit('REVERT', 'before');
            return Promise.resolve();
        }

        getPurchaseReference = () => this.purchase_reference;
        regeneratePurchaseReference = () => {
            this.purchase_reference = getUUID();
        };
    };
