import { observer as globalObserver } from '../../../utils/observer';
import { isSignalSniperFastExecution } from '../utils/fast-bot-execution';
import { createDetails } from '../utils/helpers';
import { markTiming } from '../utils/run-timing';

const getBotInterface = tradeEngine => {
    let cachedContract;
    let cachedDetails;
    const getDetail = i => {
        const contract = tradeEngine.data.contract;
        if (!isSignalSniperFastExecution(tradeEngine) || !contract?.is_sold) return createDetails(contract)[i];
        // The final result object is replaced on the next contract update.
        // Reuse the same formatted details through the after-purchase blocks,
        // without caching an open contract or changing any value read by XML.
        if (cachedContract !== contract) {
            cachedDetails = createDetails(contract);
            cachedContract = contract;
        }
        return cachedDetails[i];
    };

    return {
        init: (...args) => tradeEngine.init(...args),
        start: (...args) => tradeEngine.start(...args),
        stop: (...args) => tradeEngine.stop(...args),
        purchase: contract_type => tradeEngine.purchase(contract_type),
        getAskPrice: contract_type => Number(getProposal(contract_type, tradeEngine).ask_price),
        getPayout: contract_type => Number(getProposal(contract_type, tradeEngine).payout),
        getPurchaseReference: () => tradeEngine.getPurchaseReference(),
        isSellAvailable: () => tradeEngine.isSellAtMarketAvailable(),
        sellAtMarket: () => tradeEngine.sellAtMarket(),
        getSellPrice: () => getSellPrice(tradeEngine),
        isResult: result => getDetail(10) === result,
        signalSniperStopLossReached: () => {
            const reason = tradeEngine.signal_sniper_loss_guard?.reached();
            if (reason) globalObserver.emit('ui.log.error', reason);
            return Boolean(reason);
        },
        isTradeAgain: result => {
            const guard = tradeEngine.signal_sniper_loss_guard;
            if (!result && guard) {
                // A custom after-purchase block can end for other reasons.
                // Never infer a target hit from a generic stop.
                markTiming('run_stop', { reason: guard.getStopCode() || 'strategy_finished' });
            }
            return globalObserver.emit('bot.trade_again', result);
        },
        readDetails: i => getDetail(i - 1),
    };
};

const getProposal = (contract_type, tradeEngine) => {
    return tradeEngine.data.proposals.find(
        proposal =>
            proposal.contract_type === contract_type &&
            proposal.purchase_reference === tradeEngine.getPurchaseReference()
    );
};

const getSellPrice = tradeEngine => {
    return tradeEngine.getSellPrice();
};

export default getBotInterface;
