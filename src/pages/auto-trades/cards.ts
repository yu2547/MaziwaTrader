import { getLastDigit } from '@/utils/market-data/last-digit';

export const KINDS = {
    even_odd_digits: ['Even', 'Odd'],
    even_odd_pct: ['Even', 'Odd'],
    over_under_digits: ['Over', 'Under'],
    over_under_pct: ['Over', 'Under'],
    rise_fall: ['Rise', 'Fall'],
    matches: ['Match', 'Differ'],
} as const;

export type Kind = keyof typeof KINDS;
export type Side = (typeof KINDS)[Kind][number];
export const OPERATORS = ['≥', '>', '≤', '<', '='] as const;
export const RECHECK = {
    every_trade: 'On every trade',
    after_2: 'After 2 ticks',
    after_5: 'After 5 ticks',
    after_10: 'After 10 ticks',
};
export const MAX_RULES = 4;
export const MAX_LOOKBACK = 1000;
export const DIGITS = Array.from({ length: 10 }, (_, i) => i);

export type Rule = {
    id: string;
    lookback: number;
    pattern: Side;
    trade: Side;
    operator: (typeof OPERATORS)[number];
    percent: number;
};

export type Card = {
    id: string;
    kind: Kind;
    title: string;
    accent: string;
    icon: string;
    pinned: boolean;
    visible: boolean;
    symbol: string;
    ticks: number;
    stake: number;
    barrier: number;
    reanalyze: keyof typeof RECHECK;
    conditions: Rule[];
};

export const isPercent = (kind: Kind) => kind.endsWith('_pct');
export const hasBarrier = (kind: Kind) => kind === 'matches' || kind.startsWith('over_under');
export const isVolatility = (symbol: string) => /^(R_\d{1,3}|1HZ\d{1,3}V)$/.test(symbol);
export const marketName = (symbol: string) =>
    symbol.startsWith('R_')
        ? 'Volatility ' + symbol.slice(2) + ' Index'
        : 'Volatility ' + symbol.slice(3, -1) + ' (1s) Index';

export const DEFAULT_MARKETS = [
    'R_10', 'R_25', 'R_50', 'R_75', 'R_100',
    '1HZ10V', '1HZ15V', '1HZ25V', '1HZ30V', '1HZ50V', '1HZ75V', '1HZ90V', '1HZ100V',
];

export function newRule(kind: Kind, id: string, lookback = isPercent(kind) ? 50 : 5): Rule {
    const side = kind === 'matches' ? 'Differ' : KINDS[kind][0];
    return { id, lookback, pattern: side, trade: side, operator: '≥', percent: 60 };
}

function card(id: string, kind: Kind, title: string, icon: string, accent: string, symbol: string, pinned = false): Card {
    const lengths = kind === 'over_under_digits' ? [3, 5, 5] : [isPercent(kind) ? 50 : 5];
    return {
        id, kind, title, icon, accent, pinned, symbol, visible: true, ticks: 1, stake: 0.5,
        barrier: 5, reanalyze: 'every_trade',
        conditions: lengths.map((length, i) => newRule(kind, 'c' + (i + 1), length)),
    };
}

export const DEFAULT_CARDS = [
    card('eo-digits', 'even_odd_digits', 'Even/Odd (Digits)', 'EO', '#22c55e', 'R_100', true),
    card('eo-pct', 'even_odd_pct', 'Even/Odd (Percentages)', '%', '#22c55e', 'R_100'),
    card('ou-digits', 'over_under_digits', 'Over/Under (Digits)', 'OU', '#3b82f6', 'R_50', true),
    card('ou-pct', 'over_under_pct', 'Over/Under (Percentages)', '‰', '#3b82f6', 'R_50'),
    card('rise-fall', 'rise_fall', 'Rise / Fall', 'RF', '#8b5cf6', 'R_25'),
    card('matches', 'matches', 'Matches / Differs', 'MD', '#f97316', 'R_25'),
];

// Session budgets and stakes are compared in whole hundredths, never rounded up.
export function cents(value: number) {
    const units = Math.round(value * 100);
    return Number.isSafeInteger(units) && units > 0 && units / 100 === value ? units : 0;
}

const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
export function validateCard(c: Card): string {
    if (typeof c.symbol !== 'string' || !isVolatility(c.symbol)) return 'Choose a volatility market.';
    if (!inRange(c.ticks, 1, 10)) return 'Enter 1 to 10 whole ticks.';
    if (cents(c.stake) < 35) return 'Enter a stake of at least 0.35 with up to two decimals.';
    if (!DIGITS.includes(c.barrier)) return 'Choose a digit from 0 to 9.';
    if (!Object.prototype.hasOwnProperty.call(RECHECK, c.reanalyze)) return 'Choose a re-analysis interval.';
    const choices: readonly Side[] = KINDS[c.kind];
    if (!Array.isArray(c.conditions) || !inRange(c.conditions.length, 1, MAX_RULES)) return 'Use 1 to 4 conditions.';
    for (const rule of c.conditions) {
        if (!choices.includes(rule.pattern) || !choices.includes(rule.trade)) return 'Check the condition and trade.';
        if (!inRange(rule.lookback, 1, MAX_LOOKBACK)) return 'Use between 1 and 1,000 observations.';
        if (!OPERATORS.includes(rule.operator) || !Number.isFinite(rule.percent) || rule.percent < 0 || rule.percent > 100)
            return 'Enter a percentage between 0 and 100.';
        if ((rule.trade === 'Over' && c.barrier === 9) || (rule.trade === 'Under' && c.barrier === 0))
            return 'Choose a prediction below 9 for Over or above 0 for Under.';
    }
    return '';
}

export const serialize = (cards: Card[]) => JSON.stringify({
    type: 'maziwatrader-auto-trader', version: 1, cards: cards.map(c => ({ ...c, running: false })),
}, null, 2);

// Only copy editable fields. A file cannot supply code, labels, account IDs, budgets or an armed state.
export function parseCards(text: string): Card[] {
    const value = JSON.parse(text);
    const rows: Card[] = value?.cards;
    if (!['chalaa-auto-trader', 'maziwatrader-auto-trader'].includes(value?.type) || value?.version !== 1 ||
        !Array.isArray(rows) || rows.length !== DEFAULT_CARDS.length) {
        throw Error('Choose a version 1 file with six Auto Trader cards.');
    }
    const cards = DEFAULT_CARDS.map(base => {
        const item = rows.find(row => row?.id === base.id);
        if (!item || item.kind !== base.kind || typeof item.pinned !== 'boolean' || typeof item.visible !== 'boolean' ||
            !Array.isArray(item.conditions) || item.conditions.length > MAX_RULES) throw Error('Invalid card configuration.');
        const { symbol, pinned, visible, ticks, stake, barrier, reanalyze } = item;
        const conditions = item.conditions.map(({ lookback, pattern, trade, percent, operator }, i) => ({
            id: 'c' + (i + 1), lookback, pattern, trade, operator, percent,
        }));
        const next = { ...base, symbol, pinned, visible, ticks, stake, barrier, reanalyze, conditions };
        if (typeof reanalyze !== 'string' || validateCard(next)) throw Error('Invalid settings in ' + base.title);
        return next;
    });
    if (!cards.some(c => c.visible)) throw Error('Keep at least one card visible.');
    return cards;
}

export type Quote = { epoch: number; quote: number };
export type Reading = { quotes: Quote[]; decimals: number };
export type Tick = Reading & { symbol: string; epoch: number };
export const digitsOf = ({ quotes, decimals }: Reading, length: number) =>
    quotes.slice(-length).map(q => getLastDigit(q.quote, decimals));

function matches(side: Side, digit: number, barrier: number, current: number, previous: number) {
    switch (side) {
        case 'Even': return digit % 2 === 0;
        case 'Odd': return digit % 2 === 1;
        case 'Over': return digit > barrier;
        case 'Under': return digit < barrier;
        case 'Match': return digit === barrier;
        case 'Differ': return digit !== barrier;
        case 'Rise': return current > previous;
        case 'Fall': return current < previous;
    }
}

export function evaluate(c: Card, rule: Rule, data?: Reading) {
    const n = rule.lookback;
    if (!data || !inRange(n, 1, MAX_LOOKBACK) || data.quotes.length < n + Number(c.kind === 'rise_fall'))
        return { met: false, percent: null };
    const { quotes, decimals } = data;
    let count = 0;
    for (let i = quotes.length - n; i < quotes.length; i++) {
        const price = quotes[i].quote;
        if (matches(rule.pattern, getLastDigit(price, decimals), c.barrier, price, quotes[i - 1]?.quote)) count++;
    }
    const percent = (100 * count) / n;
    if (!isPercent(c.kind)) return { met: count === n, percent };
    const met = {
        '≥': percent >= rule.percent, '≤': percent <= rule.percent,
        '>': percent > rule.percent, '<': percent < rule.percent, '=': percent === rule.percent,
    };
    return { met: met[rule.operator], percent };
}
