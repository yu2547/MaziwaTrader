import { localize } from '@deriv-com/translations';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { isSignalSniperFastExecution } from '../utils/fast-bot-execution';
import { canPurchase, isSlowExecution } from '../utils/run-pacing';
import { doUntilDone, getUUID, tradeOptionToProposal } from '../utils/helpers';
import { markTiming, recordSignalSniperSettlement } from '../utils/run-timing';
import { sniperQuoteHint } from '../utils/signal-sniper-quote';
import { coolSniperRequests, noteSniperCall, sniperReadWait } from '../utils/signal-sniper-traffic';
import { clearProposals, proposalsReady } from './state/actions';

// A bot cannot buy until every proposal it asked for has come back and been
// matched to its template. Nothing in that path has a timeout, so if a price
// never arrives - or arrives in a shape the matcher does not recognise - the
// run simply sits at "before purchase" forever: no contract, no error, no
// indication anything is wrong. This is how long to wait before saying so.
const PROPOSAL_READY_TIMEOUT_MS = 15000;

// These independent one-shot prices cannot signal readiness on the active
// proposal stream. Only the next strategy-selected template can claim one.
const warmPrefix = 'ss-warm-';
const warmEligible = engine => isSignalSniperFastExecution(engine) && !isSlowExecution() && canPurchase() &&
    !engine.$scope?.stopped && !api_base.is_stopping && api_base.is_authorized &&
    engine.proposal_templates?.length === 1 && engine.proposal_templates[0].basis === 'stake';
const priceKey = template => JSON.stringify({
    ...template, amount: Number(template.amount), passthrough: undefined, req_id: undefined,
});
const accountKey = () => api_base.account_info?.loginid ?? api_base.account_info?.account_id;

export default Engine =>
    class Proposal extends Engine {
        makeProposals(trade_option) {
            const requested_types = this.fast_bot_purchase_type ? [this.fast_bot_purchase_type] : trade_option.contractTypes;
            const types_key = requested_types.join('|');
            if (!this.isNewTradeOption(trade_option) && (!this.fast_bot_purchase_type || this.fast_proposal_types_key === types_key)) {
                // If an edited bot falls back to standard execution, restore
                // its full set of proposals rather than retaining a subset.
                if (!this.fast_proposal_types_key || this.fast_proposal_types_key === types_key) return;
            }
            this.fast_proposal_types_key = types_key;

            // Generate a purchase reference when trade options are different from previous trade options.
            // This will ensure the bot doesn't mistakenly purchase the wrong proposal.
            this.regeneratePurchaseReference();
            this.trade_option = trade_option;
            this.proposal_templates = tradeOptionToProposal(
                trade_option,
                this.getPurchaseReference(),
                api_base.is_otp_transport
            );
            // Dollar Printer advertises both sides but its sole purchase
            // block always buys OVER. For these verified unconditional bots,
            // do not wait on an unused opposite-side quote. No trade option
            // or actual buy parameter is changed.
            if (this.fast_bot_purchase_type) {
                this.proposal_templates = this.proposal_templates.filter(
                    template => template.contract_type === this.fast_bot_purchase_type
                );
            }
            if (!this.useNextStakeQuote()) this.renewProposalsOnPurchase();
        }

        selectProposal(contract_type) {
            const { proposals } = this.data;

            if (proposals.length === 0) {
                throw Error(localize('Proposals are not ready'));
            }

            const to_buy = proposals.find(proposal => {
                if (
                    proposal.contract_type === contract_type &&
                    proposal.purchase_reference === this.getPurchaseReference()
                ) {
                    // Below happens when a user has had one of the proposals return
                    // with a ContractBuyValidationError. We allow the logic to continue
                    // to here cause the opposite proposal may still be valid. Only once
                    // they attempt to purchase the errored proposal we will intervene.
                    if (proposal.error) {
                        throw proposal.error;
                    }

                    return proposal;
                }

                return false;
            });

            if (!to_buy) {
                throw new Error(localize('Selected proposal does not exist'));
            }

            return {
                id: to_buy.id,
                askPrice: to_buy.ask_price,
            };
        }

        observeSniperQuoteTick(tick) {
            const pending = this.sniperPendingQuote;
            const template = this.proposal_templates?.[0];
            if (!pending || !template || !tick?.symbol || tick.symbol !== (template.underlying_symbol ?? template.symbol) ||
                pending.api !== api_base.api || pending.account !== accountKey() || !this.expectedContractId(pending.contract)) return;
            // Keep a bounded buffer on this order only. The shared feed may
            // already have delivered the tick by the time expiry arrives.
            const epoch = Number(tick.epoch);
            if (!Number.isSafeInteger(epoch) || epoch <= 0) return;
            pending.ticks.unshift({ symbol: tick.symbol, epoch, quote: tick.quote, pip_size: tick.pip_size });
            if (pending.ticks.length > 4) pending.ticks.pop();
            if (pending.expired) {
                if (epoch === pending.expiry) this.prepareExpiredQuote(pending.expired);
                return;
            }
            // The live feed can beat the contract update. Use at most the
            // first new tick after the broker's start to prepare a price.
            // A missing or late tick leaves the normal expiry path in place.
            if (!pending.start || epoch <= pending.start) return;
            const gap = epoch - pending.start;
            pending.start = null;
            if (gap > (tick.symbol.startsWith('1HZ') ? 1 : 2) || !warmEligible(this) ||
                sniperReadWait(pending.api)) return;
            const hint = sniperQuoteHint(this, null, template, api_base);
            if (!hint.plan) return;
            recordSignalSniperSettlement('quote_hint', pending.contract, { source: 'first_tick' });
            this.sniperPendingQuote = null;
            this.prepareNextStakeQuotes(hint.plan);
        }

        prepareExpiredQuote(contract) {
            const pending = this.sniperPendingQuote;
            if (!pending || pending.contract !== String(contract.contract_id) || contract.is_sold ||
                !this.expectedContractId(contract.contract_id) || ![1, true, '1'].includes(contract.is_expired)) return;
            if (pending.api !== api_base.api || pending.account !== accountKey() || !warmEligible(this)) return;
            const hint = sniperQuoteHint(this, contract, this.proposal_templates[0], api_base);
            recordSignalSniperSettlement('quote_hint', pending.contract, { source: hint.source });
            if (!hint.plan) {
                // A later status or the exact expiry tick can fill in the
                // missing data. Never wait for either once the trade settles.
                pending.expired = contract;
                pending.expiry = Number(contract.date_expiry ?? contract.exit_spot_time ?? contract.exit_tick_time);
                recordSignalSniperSettlement('quote_skipped', pending.contract, { reason: 'no_price_hint' });
                return;
            }
            this.sniperPendingQuote = null;
            this.prepareNextStakeQuotes(hint.plan);
        }

        prepareNextStakeQuotes(hint = null) {
            this.sniperQuotes = null;
            if (!this.contractId || !warmEligible(this) || !accountKey() || !api_base.api) return;
            if (performance.now() < (this.sniperResumeAt ?? 0)) {
                recordSignalSniperSettlement('quote_skipped', this.contractId, { reason: 'price_cooldown' });
                return;
            }
            const [template] = this.proposal_templates;
            const stake = Number(template.amount);
            if (!Number.isFinite(stake) || stake <= 0) return;
            // Predictions are only price requests. The XML alone sets the next
            // amount. An edited reset or multiplier can always use normal pricing.
            this.sniperInitialStake ??= stake;
            const workspace = typeof window !== 'undefined' ? window.Blockly?.derivWorkspace : null;
            const reset = workspace?.getBlockById?.('ss_set_trade_amount_2')?.getInputTargetBlock?.('VALUE');
            const configured = reset?.type === 'math_number' ? Number(reset.getFieldValue('NUM')) : NaN;
            const resetStake = Number.isFinite(configured) && configured > 0 ? configured : this.sniperInitialStake;
            const api = api_base.api;
            const batch = { api, account: accountKey(), contract: String(this.contractId), stake, prices: new Map() };
            this.sniperQuotes = batch;
            const candidates = hint === 'reset' ? [resetStake] : hint === 'double' ? [stake * 2] : [resetStake, stake * 2];
            for (const amount of new Set(candidates)) {
                if (sniperReadWait(api)) {
                    batch.failure = 'request_budget';
                    recordSignalSniperSettlement('quote_skipped', batch.contract, { reason: batch.failure });
                    break;
                }
                if (!Number.isFinite(amount)) continue;
                const reference = warmPrefix + getUUID();
                const request = { ...template, amount, passthrough: { ...template.passthrough, purchase_reference: reference } };
                // Never inherit a transport-assigned id from the ordinary request.
                delete request.req_id;
                const key = priceKey(request);
                const requested = performance.now();
                const failed = error => {
                    if (this.sniperQuotes !== batch) return;
                    const code = error?.error?.code ?? error?.code;
                    batch.failure = code === 'RateLimit' ? 'rate_limit' : 'invalid_or_failed';
                    // A rejected alternate price must not disable all later cycles.
                    // Back off speculative traffic on throttling or repeated failures.
                    if (code === 'RateLimit') coolSniperRequests(api, 2500);
                    if (code === 'RateLimit' || this.sniperFailedBatches >= 2) {
                        this.sniperResumeAt = performance.now() + 30000;
                    }
                    if (!batch.counted) {
                        batch.counted = true;
                        this.sniperFailedBatches = (this.sniperFailedBatches ?? 0) + 1;
                    }
                };
                try {
                    const requests = noteSniperCall(api);
                    recordSignalSniperSettlement('next_price', batch.contract, { plan: hint ?? 'both', requests });
                    Promise.resolve(api.send(request)).then(reply => {
                        if (batch !== this.sniperQuotes || api !== api_base.api || !warmEligible(this)) return;
                        const echo = reply?.echo_req;
                        const quote = reply?.proposal;
                        const identity = reply?.passthrough ?? echo?.passthrough;
                        if (reply?.error || !quote?.id || !echo || identity?.purchase_reference !== reference ||
                            echo.contract_type !== template.contract_type || echo.currency !== template.currency ||
                            echo.basis !== template.basis || echo.duration_unit !== template.duration_unit ||
                            Number(echo.duration) !== Number(template.duration) ||
                            (echo.underlying_symbol ?? echo.symbol) !== (template.underlying_symbol ?? template.symbol) ||
                            Number(echo.amount) !== amount || Number(quote.ask_price) !== amount) {
                            failed(reply);
                            return;
                        }
                        if (!batch.counted) this.sniperFailedBatches = 0;
                        batch.prices.set(key, { id: quote.id, ask_price: quote.ask_price, requested, ready: performance.now() });
                    }).catch(failed);
                } catch (error) { failed(error); break; }
            }
        }

        useNextStakeQuote() {
            this.sniperPendingQuote = null;
            const batch = this.sniperQuotes;
            this.sniperQuotes = null;
            if (!batch || this.contractId || !warmEligible(this) || batch.api !== api_base.api ||
                batch.account !== accountKey() || !this.data.contract?.is_sold ||
                String(this.data.contract.contract_id) !== batch.contract) return false;
            // Never hold a priced order during a cooldown. Let ordinary
            // pricing request a new one after the budget reopens.
            if (sniperReadWait(batch.api, true)) {
                markTiming('advance_miss', { reason: 'request_budget' });
                return false;
            }
            const [template] = this.proposal_templates;
            const price = batch.prices.get(priceKey(template));
            // Never wait for a speculative reply or carry it across cycles.
            if (!price || performance.now() - price.requested > 4000) {
                markTiming('advance_miss', { reason: price ? 'stale' : batch.failure ?? (batch.prices.size ? 'different_template' : 'missing_or_pending') });
                return false;
            }
            this.clearProposalWatchdog();
            this.store.dispatch(clearProposals());
            this.data.proposals = [{ id: price.id, ask_price: price.ask_price, ...template.passthrough }];
            markTiming('advance_quote', {
                requested: price.requested, ready: price.ready, changedStake: Number(template.amount) !== batch.stake,
            });
            // makeDirectPurchaseDecision calls checkProposalReady immediately
            // after makeProposals. All ordinary purchase and loss gates still run.
            return true;
        }

        renewProposalsOnPurchase(buy) {
            this.data.proposals = [];
            this.store.dispatch(clearProposals());
            if (this.contractId && isSignalSniperFastExecution(this) && !isSlowExecution()) {
                // While an order is open, every next price is speculative. The
                // normal request path retries or emits engine errors even if
                // the strategy never chooses that price. Isolate prefetches.
                // Invalidate the template cache so even a same-stake restart
                // gets a new reference and a fresh request on any cache miss.
                this.trade_option = null;
                this.clearProposalWatchdog();
                this.sniperQuotes = null;
                this.sniperPendingQuote = null;
                try {
                    if (this.sniperSettlement && warmEligible(this)) {
                        this.sniperInitialStake ??= Number(this.proposal_templates[0].amount);
                        const start = Number(buy?.start_time ?? buy?.purchase_time);
                        this.sniperPendingQuote = {
                            contract: String(this.contractId), api: api_base.api, account: accountKey(), ticks: [],
                            start: Number.isSafeInteger(start) && start > 0 && this.expectedContractId(buy?.contract_id)
                                ? start : null,
                        };
                    } else {
                        this.prepareNextStakeQuotes();
                    }
                } catch { this.sniperQuotes = null; }
                return;
            }
            this.requestProposals();
        }

        // Reports where the handshake stalled instead of letting the run hang
        // silently. The three cases are genuinely different problems and the
        // journal line has to say which one it is, or the next step is another
        // round of guesswork.
        startProposalWatchdog() {
            this.clearProposalWatchdog();
            this.proposals_matched = false;
            this.proposal_watchdog = setTimeout(() => {
                // Stopping the bot inside the window is not a stall, and a run
                // that has moved past this point does not need telling either.
                if (this.$scope?.stopped || api_base.is_stopping) return;

                const expected = this.proposal_templates?.length ?? 0;
                const received = this.data.proposals.length;

                if (this.proposals_matched) {
                    // Matched, but proposalsReady() is dispatched behind
                    // startPromise - which only resolves once some message has
                    // arrived on the socket since the engine started.
                    globalObserver.emit(
                        'ui.log.error',
                        localize(
                            'Prices arrived but the run never started. The bot is still waiting on the account to report in.'
                        )
                    );
                    return;
                }

                if (received === 0) {
                    globalObserver.emit(
                        'ui.log.error',
                        localize(
                            'No prices came back for this contract after {{seconds}}s, so there was nothing to buy. Check the market and trade type are open for trading.',
                            { seconds: Math.round(PROPOSAL_READY_TIMEOUT_MS / 1000) }
                        )
                    );
                    return;
                }

                // Prices came back but did not match what was asked for -
                // the response is missing the fields the matcher keys on.
                globalObserver.emit(
                    'ui.log.error',
                    localize(
                        '{{received}} of {{expected}} prices came back but could not be matched to this trade, so the bot did not buy.',
                        { received, expected }
                    )
                );
            }, PROPOSAL_READY_TIMEOUT_MS);
        }

        clearProposalWatchdog() {
            if (this.sniperPriceTimer != null) {
                clearTimeout(this.sniperPriceTimer);
                this.sniperPriceTimer = null;
            }
            if (this.proposal_watchdog) {
                clearTimeout(this.proposal_watchdog);
                this.proposal_watchdog = null;
            }
        }

        requestProposals(deferred = false) {
            if (!deferred) markTiming('proposals_requested');
            const api = api_base.api;
            const account = accountKey();
            const templates = this.proposal_templates;
            const sniper = api && api_base.is_authorized && isSignalSniperFastExecution(this) &&
                !isSlowExecution() && templates?.length === 1;
            const current = () => api_base.api === api && accountKey() === account &&
                templates === this.proposal_templates && !this.contractId && !this.$scope?.stopped &&
                !this.is_contract_watchdog_cancelled && !api_base.is_stopping && api_base.is_authorized;
            const wait = sniper ? sniperReadWait(api, true) : 0;
            if (wait) {
                // Only delay a fresh price request, never an order or a
                // cached price. Recheck socket, account, run and budget.
                this.clearProposalWatchdog();
                if (!this.sniperPriceCleanup) {
                    this.sniperPriceCleanup = true;
                    api_base.pushSubscription({ unsubscribe: () => this.clearProposalWatchdog() });
                }
                markTiming('price_wait', { wait });
                this.sniperPriceTimer = setTimeout(() => {
                    this.sniperPriceTimer = null;
                    if (current()) this.requestProposals(true);
                }, wait);
                return;
            }
            this.startProposalWatchdog();
            // Since there are two proposals (in most cases), an error may be logged twice, to avoid this
            // flip this boolean on error.
            let has_informed_error = false;

            Promise.all(
                this.proposal_templates.map(proposal => {
                    doUntilDone(() => {
                        if (sniper) {
                            if (!current()) return null;
                            if (sniperReadWait(api, true)) {
                                this.requestProposals(true);
                                return null;
                            }
                            noteSniperCall(api);
                            markTiming('price_attempt');
                        }
                        return api_base.api.send(proposal);
                    }).catch(error => {
                        // We intercept ContractBuyValidationError as user may have specified
                        // e.g. a DIGITUNDER 0 or DIGITOVER 9, while one proposal may be invalid
                        // the other is valid. We will error on Purchase rather than here.

                        if (error?.error?.code === 'ContractBuyValidationError') {
                            this.data.proposals.push({
                                ...error.error.echo_req,
                                ...error.echo_req.passthrough,
                                error,
                            });

                            return null;
                        }
                        if (!has_informed_error) {
                            has_informed_error = true;
                            this.$scope.observer.emit('Error', error.error);
                        }
                        return null;
                    });
                })
            );
        }

        observeProposals() {
            if (!api_base.api) return;
            const subscription = api_base.api.onMessage().subscribe(response => {
                if (response.data.msg_type === 'proposal') {
                    const { echo_req, passthrough, proposal } = response.data;

                    /**
                     * The two fields checkProposalReady() matches on -
                     * contract_type and purchase_reference - reach a proposal
                     * only through its passthrough, and the Options API does
                     * not send one back. Checked against the live endpoint: a
                     * proposal response there carries ask_price, id, payout,
                     * spot and validation_params, with no contract_type and no
                     * top-level passthrough, so nothing in it says which of the
                     * requested contracts it prices. The request is echoed
                     * under echo_req, which is where the passthrough survives -
                     * and is already how the ContractBuyValidationError branch
                     * above recovers the same two fields.
                     *
                     * Without this, a run on that transport priced both
                     * contracts and then matched neither, reporting "2 of 2
                     * prices came back but could not be matched to this trade"
                     * and never buying. Classic responses carry passthrough and
                     * take the first branch, unchanged.
                     */
                    const identity = passthrough ?? echo_req?.passthrough;
                    if (String(identity?.purchase_reference ?? '').startsWith(warmPrefix)) return;

                    if (proposal && this.data.proposals.findIndex(p => p.id === proposal.id) === -1) {
                        // Add proposals based on the ID returned by the API.
                        this.data.proposals.push({ ...proposal, ...identity });
                        this.checkProposalReady();
                    }
                }
            });
            api_base.pushSubscription(subscription);
        }

        checkProposalReady() {
            // Proposals are considered ready when the proposals in our memory match the ones
            // we've requested from the API, we determine this by checking the passthrough of the response.
            const { proposals } = this.data;

            if (proposals.length > 0 && this.proposal_templates) {
                const has_equal_proposals = this.proposal_templates.every(template => {
                    return (
                        proposals.findIndex(proposal => {
                            return (
                                proposal.purchase_reference === template.passthrough.purchase_reference &&
                                proposal.contract_type === template.contract_type
                            );
                        }) !== -1
                    );
                });

                if (has_equal_proposals) {
                    markTiming('proposals_ready');
                    this.proposals_matched = true;
                    // Everything past this point waits on startPromise, which
                    // only settles once a message has arrived on the socket
                    // since the engine started. The watchdog above reports it
                    // if that never happens.
                    this.startPromise.then(() => {
                        this.clearProposalWatchdog();
                        this.store.dispatch(proposalsReady());
                    });
                }
            }
        }

        isNewTradeOption(trade_option) {
            if (!this.trade_option) {
                this.trade_option = trade_option;
                return true;
            }

            // Compare incoming "trade_option" argument with "this.trade_option", if any
            // of the values is different, this is a new tradeOption and new proposals
            // should be generated.
            return [
                'amount',
                'barrierOffset',
                'basis',
                'duration',
                'duration_unit',
                'prediction',
                'secondBarrierOffset',
                'symbol',
            ].some(value => this.trade_option[value] !== trade_option[value]);
        }
    };
