import { TDashboardSignal } from './dashboard-signals-model';

export const SCANNER_BOT_NAME = 'AI SIGNAL SCANNER';

type TSignalConfig = Pick<
    TDashboardSignal,
    'symbol' | 'market' | 'submarket' | 'side' | 'family' | 'barrier' | 'entryDigit'
>;

/**
 * Configure a single-contract scanner from the live dashboard card.
 *
 * Over/Under keeps its existing two-digit confirmation gate. Even/Odd and
 * Rise/Fall are already complete signal types at card time, so their loaded
 * bot purchases that selected side once when it is run.
 */
export const configureSignalScanner = (
    source: string,
    signal: TSignalConfig,
    stake: number,
    currency: string
) => {
    const allowed = ['DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'];
    const is_over_under = signal.side === 'DIGITOVER' || signal.side === 'DIGITUNDER';

    if (
        !Number.isFinite(stake) ||
        stake <= 0 ||
        !allowed.includes(signal.side) ||
        (is_over_under &&
            (!Number.isInteger(signal.entryDigit) ||
                signal.entryDigit < 0 ||
                signal.entryDigit > 9 ||
                !(
                    (signal.side === 'DIGITOVER' && signal.barrier === 4) ||
                    (signal.side === 'DIGITUNDER' && signal.barrier === 5)
                )))
    ) {
        throw new Error('Invalid signal parameters');
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Invalid scanner XML');

    const setField = (id: string, name: string, value: string | number) => {
        const node = doc.querySelector('[id="' + id + '"] > field[name="' + name + '"]');
        if (!node) throw new Error('Missing scanner field: ' + id + '/' + name);
        node.textContent = String(value);
    };

    setField('td_market', 'MARKET_LIST', signal.market);
    setField('td_market', 'SUBMARKET_LIST', signal.submarket);
    setField('td_market', 'SYMBOL_LIST', signal.symbol);

    const trade_category = signal.family === 'risefall' ? 'callput' : 'digits';
    const trade_type =
        signal.family === 'risefall'
            ? 'callput'
            : signal.family === 'evenodd'
              ? 'evenodd'
              : 'overunder';

    setField('td_tradetype', 'TRADETYPECAT_LIST', trade_category);
    setField('td_tradetype', 'TRADETYPE_LIST', trade_type);
    setField('td_contracttype', 'TYPE_LIST', signal.side);
    setField('td_tradeoptions', 'CURRENCY_LIST', currency);
    setField('td_restartonerror', 'RESTARTONERROR', 'FALSE');

    for (const [prefix, value] of [
        ['init_stake', stake],
        ['init_ip', is_over_under ? signal.barrier : 0],
        ['init_rp', is_over_under ? signal.barrier : 0],
        ['init_ed', is_over_under ? signal.entryDigit : 0],
        ['init_mt', 1],
        ['init_nw', 1],
        ['init_sl', stake],
    ] as Array<[string, number]>) {
        setField(prefix + '_shadow', 'NUM', value);
        setField(prefix + '_num', 'NUM', value);
    }

    setField('amount_shadow', 'NUM', stake);

    const trade_options = doc.querySelector('[id="td_tradeoptions"]');
    if (!trade_options) throw new Error('Missing trade options');

    if (is_over_under) {
        setField('prediction_shadow', 'NUM', signal.barrier);
    } else {
        trade_options
            .querySelector(':scope > value[name="PREDICTION"]')
            ?.remove();
        const mutation = trade_options.querySelector(':scope > mutation');
        mutation?.setAttribute('has_prediction', 'false');
    }

    // Disable recovery escalation for every dashboard launch.
    const martingale_init = Array.from(doc.querySelectorAll('block[type="variables_set"]')).find(
        node => node.querySelector(':scope > field[name="VAR"]')?.textContent === 'Use Martingale'
    );
    const bool = martingale_init?.querySelector(':scope > value[name="VALUE"] field[name="BOOL"]');
    if (!bool) throw new Error('Missing martingale initialization');
    bool.textContent = 'FALSE';

    const before = doc.querySelector('[id="before_purchase_root"] > statement');
    const after = doc.querySelector('[id="after_purchase_root"] > statement');
    const ns = doc.documentElement.namespaceURI;
    if (!before || !after || !ns) throw new Error('Invalid scanner structure');

    let gate: string;
    if (is_over_under) {
        const variables = doc.querySelector('variables');
        if (!variables) throw new Error('Missing scanner variables');

        const variable = doc.createElementNS(ns, 'variable');
        variable.setAttribute('id', 'mw_signal_digits');
        variable.textContent = 'Signal Digits';
        variables.appendChild(variable);

        const getDigit = (position: number) =>
            '<block type="lists_getIndex"><mutation statement="false" at="true"/><field name="MODE">GET</field><field name="WHERE">FROM_END</field><value name="VALUE"><block type="variables_get"><field name="VAR" id="mw_signal_digits">Signal Digits</field></block></value><value name="AT"><shadow type="math_number"><field name="NUM">' +
            position +
            '</field></shadow></value></block>';

        const comparison = (op: string, position: number, value: number) =>
            '<block type="logic_compare"><field name="OP">' +
            op +
            '</field><value name="A">' +
            getDigit(position) +
            '</value><value name="B"><shadow type="math_number"><field name="NUM">' +
            value +
            '</field></shadow></value></block>';

        gate =
            '<block type="variables_set" id="mw_read_signal_digits"><field name="VAR" id="mw_signal_digits">Signal Digits</field><value name="VALUE"><block type="lastDigitList"/></value><next><block type="controls_if" id="mw_signal_confirmation"><value name="IF0"><block type="logic_operation"><field name="OP">AND</field><value name="A">' +
            comparison('EQ', 2, signal.entryDigit) +
            '</value><value name="B">' +
            comparison(signal.side === 'DIGITOVER' ? 'GT' : 'LT', 1, signal.barrier) +
            '</value></block></value><statement name="DO0"><block type="purchase" id="mw_signal_purchase"><field name="PURCHASE_LIST">' +
            signal.side +
            '</field></block></statement></block></next></block>';
    } else {
        gate =
            '<block type="purchase" id="mw_signal_purchase"><field name="PURCHASE_LIST">' +
            signal.side +
            '</field></block>';
    }

    const parsed = parser.parseFromString('<xml xmlns="' + ns + '">' + gate + '</xml>', 'application/xml');
    if (!parsed.documentElement.firstElementChild || parsed.querySelector('parsererror')) {
        throw new Error('Invalid scanner structure');
    }
    before.replaceChildren(doc.importNode(parsed.documentElement.firstElementChild, true));

    // Explicit single-contract cap even if a contract refunds or settles flat.
    const notify = after.querySelector(':scope > block');
    if (!notify) throw new Error('Missing settlement block');
    notify.querySelector(':scope > next')?.remove();

    return new XMLSerializer().serializeToString(doc);
};
