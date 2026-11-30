import { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { addComma, getDecimalPlaces } from '@/components/shared';
import { useStore } from '@/hooks/useStore';
import { useTranslations } from '@deriv-com/translations';
import { calculateMartingale } from './calculations';
import './risk-calculator.scss';

const RiskCalculatorPage = observer(() => {
    const { client, oauth_session } = useStore() ?? {};
    const { localize } = useTranslations();
    const account_currency =
        (oauth_session?.is_authenticated ? oauth_session?.currency : client?.currency) || 'USD';
    const decimals = getDecimalPlaces(account_currency);

    // The field is deliberately blank until the user enters a hypothetical
    // capital. Never overwrite it with a changing account balance.
    const [capital, setCapital] = useState('');
    const { stake, targetProfit, fourLossTotal } = calculateMartingale(Number(capital));
    const format = (amount: number) => addComma(amount.toFixed(decimals));
    const rows = [
        { label: localize('Stake (2% of Capital):'), amount: stake },
        { label: localize('Take Profit (5x Stake):'), amount: targetProfit },
        { label: localize('Stop Loss (4 Losses Sum):'), amount: fourLossTotal },
    ];

    return (
        <div className='mw-risk-calc'>
            <section className='mw-risk-calc__card' aria-labelledby='mw-risk-calc-title'>
                <h1 id='mw-risk-calc-title'>{localize('Martingale Calculator')}</h1>
                <label className='mw-risk-calc__field'>
                    <span>
                        {localize('Initial Capital ({{currency}}):', { currency: account_currency })}
                    </span>
                    <input
                        type='number'
                        inputMode='decimal'
                        min={0}
                        step='any'
                        value={capital}
                        placeholder={localize('Enter capital')}
                        onChange={event => setCapital(event.target.value)}
                        aria-describedby='mw-risk-calc-note'
                    />
                </label>
                <div className='mw-risk-calc__results' aria-live='polite' aria-atomic='true'>
                    {rows.map(({ label, amount }) => (
                        <div className='mw-risk-calc__result' key={label}>
                            <span>{label}</span>
                            <output>{format(amount)}</output>
                        </div>
                    ))}
                </div>
                <p className='mw-risk-calc__note' id='mw-risk-calc-note'>
                    {localize(
                        'Illustration only: a 2x stake after each loss can lose 30% of capital in four trades. Profit is a target, not a guarantee. Actual stakes depend on contract limits and rounding.'
                    )}
                </p>
            </section>
        </div>
    );
});

export default RiskCalculatorPage;
