import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TActiveSymbol } from '@/utils/market-data/public-market-feed';
import { useTranslations } from '@deriv-com/translations';
import { ChevronDownIcon, CloseIcon, TrendIcon } from './icons';
import { CategoryIcon, ChevronIcon, SearchIcon, StarIcon, SymbolIcon } from './market-icon';

const MARKET_NAMES: Record<string, string> = {
    basket_index: 'Baskets',
    commodities: 'Commodities',
    cryptocurrency: 'Cryptocurrencies',
    forex: 'Forex',
    indices: 'Stock Indices',
    synthetic_index: 'Derived',
};

const SUBMARKET_NAMES: Record<string, string> = {
    americas_OTC: 'Americas',
    asia_oceania_OTC: 'Asia/Oceania',
    commodity_basket: 'Commodity Basket',
    crash_index: 'Crash/Boom Indices',
    energy: 'Energy',
    europe_OTC: 'Europe',
    forex_basket: 'Forex Basket',
    jump_index: 'Jump Indices',
    major_pairs: 'Major Pairs',
    metals: 'Metals',
    minor_pairs: 'Minor Pairs',
    non_stable_coin: 'Cryptocurrencies',
    random_daily: 'Daily Reset Indices',
    random_index: 'Continuous Indices',
    range_index: 'Range Break Indices',
    step_index: 'Step Indices',
};

const VOLATILITY_ORDER = [
    '1HZ10V',
    '1HZ15V',
    '1HZ25V',
    '1HZ30V',
    '1HZ50V',
    '1HZ75V',
    '1HZ90V',
    '1HZ100V',
    'R_10',
    'R_25',
    'R_50',
    'R_75',
    'R_100',
] as const;

const VOLATILITY_RANK = new Map<string, number>(VOLATILITY_ORDER.map((symbol, index) => [symbol, index]));
const VOLATILITY = '__volatility';
const FAVOURITES = '__favourites';
const FAVOURITES_KEY = 'mw_dtrader_favourites';
const NARROW = '(max-width: 1099px)';

const titleCase = (code: string) =>
    code
        .split('_')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');

export const marketName = (code: string) => MARKET_NAMES[code] ?? titleCase(code);
const submarketName = (code: string) => SUBMARKET_NAMES[code] ?? titleCase(code);
const isVolatility = (item: TActiveSymbol) => /^(?:1HZ\d+V|R_\d+)$/.test(item.underlying_symbol);

const sortSymbols = (items: TActiveSymbol[]) =>
    [...items].sort((a, b) => {
        const a_rank = VOLATILITY_RANK.get(a.underlying_symbol);
        const b_rank = VOLATILITY_RANK.get(b.underlying_symbol);
        if (a_rank !== undefined || b_rank !== undefined) {
            if (a_rank === undefined) return 1;
            if (b_rank === undefined) return -1;
            return a_rank - b_rank;
        }
        return a.underlying_symbol_name.localeCompare(b.underlying_symbol_name);
    });

const readFavourites = (): string[] => {
    try {
        const parsed = JSON.parse(localStorage.getItem(FAVOURITES_KEY) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const useIsNarrow = () => {
    const [is_narrow, setIsNarrow] = useState(() =>
        typeof window !== 'undefined' && window.matchMedia(NARROW).matches
    );

    useEffect(() => {
        const media = window.matchMedia(NARROW);
        const update = (event: MediaQueryListEvent) => setIsNarrow(event.matches);
        setIsNarrow(media.matches);
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);

    return is_narrow;
};

type TMarketSelectProps = {
    change: number | null;
    decimals: number;
    onChange: (symbol: string) => void;
    price: number | null;
    symbol: string;
    symbols: TActiveSymbol[];
};

type TGroup = [string, TActiveSymbol[]];

const MarketSelect = ({ change, decimals, onChange, price, symbol, symbols }: TMarketSelectProps) => {
    const { localize } = useTranslations();
    const is_narrow = useIsNarrow();
    const root = useRef<HTMLDivElement>(null);
    const [is_open, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState(VOLATILITY);
    const [open_groups, setOpenGroups] = useState<string[]>([FAVOURITES, VOLATILITY]);
    const [favourites, setFavourites] = useState<string[]>(readFavourites);

    const active = symbols.find(item => item.underlying_symbol === symbol);
    const volatility = useMemo(() => sortSymbols(symbols.filter(isVolatility)), [symbols]);
    const markets = useMemo(
        () =>
            [...new Set(symbols.map(item => item.market))].sort((a, b) =>
                marketName(a).localeCompare(marketName(b))
            ),
        [symbols]
    );

    useEffect(() => {
        if (!active) return;
        setCategory(isVolatility(active) ? VOLATILITY : active.market);
        setOpenGroups(current => {
            const wanted = isVolatility(active) ? VOLATILITY : active.market;
            return current.includes(wanted) ? current : [...current, wanted];
        });
    }, [active]);

    useEffect(() => {
        if (!is_open) return undefined;
        const close = (event: MouseEvent) => {
            if (!is_narrow && !root.current?.contains(event.target as Node)) setIsOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', escape);
        };
    }, [is_narrow, is_open]);

    const query = search.trim().toLowerCase();

    const groupItems = (items: TActiveSymbol[], volatility_only = false): TGroup[] => {
        if (volatility_only) {
            const fast = sortSymbols(items.filter(item => item.underlying_symbol.startsWith('1HZ')));
            const standard = sortSymbols(items.filter(item => item.underlying_symbol.startsWith('R_')));
            return [
                ['Volatility (1s) Indices', fast],
                ['Volatility Indices', standard],
            ].filter((entry): entry is TGroup => entry[1].length > 0);
        }

        const grouped = new Map<string, TActiveSymbol[]>();
        sortSymbols(items).forEach(item => {
            const label = submarketName(item.submarket);
            grouped.set(label, [...(grouped.get(label) || []), item]);
        });
        return [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    };

    const filtered = useMemo(() => {
        if (query) {
            return sortSymbols(
                symbols.filter(item =>
                    `${item.underlying_symbol_name} ${item.underlying_symbol}`.toLowerCase().includes(query)
                )
            );
        }
        if (category === FAVOURITES) {
            return sortSymbols(symbols.filter(item => favourites.includes(item.underlying_symbol)));
        }
        if (category === VOLATILITY) return volatility;
        return sortSymbols(symbols.filter(item => item.market === category));
    }, [category, favourites, query, symbols, volatility]);

    const shown = useMemo(
        () => groupItems(filtered, !query && category === VOLATILITY),
        [category, filtered, query]
    );

    const toggleFavourite = (underlying_symbol: string) => {
        setFavourites(current => {
            const next = current.includes(underlying_symbol)
                ? current.filter(item => item !== underlying_symbol)
                : [...current, underlying_symbol];
            try {
                localStorage.setItem(FAVOURITES_KEY, JSON.stringify(next));
            } catch {
                // Storage is optional; the current session still keeps the change.
            }
            return next;
        });
    };

    const pick = (underlying_symbol: string) => {
        onChange(underlying_symbol);
        setIsOpen(false);
        setSearch('');
    };

    const row = (item: TActiveSymbol) => (
        <div
            key={item.underlying_symbol}
            className={`mw-dt__markets-row${item.underlying_symbol === symbol ? ' mw-dt__markets-row--on' : ''}`}
        >
            <button type='button' className='mw-dt__markets-pick' onClick={() => pick(item.underlying_symbol)}>
                <SymbolIcon symbol={item.underlying_symbol} />
                <span className='mw-dt__markets-name'>{item.underlying_symbol_name}</span>
                {item.exchange_is_open === 0 && (
                    <span className='mw-dt__markets-closed'>{localize('Closed')}</span>
                )}
            </button>
            <button
                type='button'
                className='mw-dt__markets-star'
                aria-label={localize('Favourite')}
                aria-pressed={favourites.includes(item.underlying_symbol)}
                onClick={() => toggleFavourite(item.underlying_symbol)}
            >
                <StarIcon is_on={favourites.includes(item.underlying_symbol)} />
            </button>
        </div>
    );

    const searchBox = (
        <div className='mw-dt__markets-searchbox'>
            <SearchIcon />
            <input
                type='search'
                className='mw-dt__markets-search'
                placeholder={localize('Search markets...')}
                value={search}
                onChange={event => setSearch(event.target.value)}
            />
        </div>
    );

    const groups = (entries: TGroup[]) => (
        <>
            {entries.length === 0 && <p className='mw-dt__markets-empty'>{localize('No markets.')}</p>}
            {entries.map(([label, items]) => (
                <section key={label}>
                    <h4>{label}</h4>
                    {items.map(row)}
                </section>
            ))}
        </>
    );

    const toggleGroup = (code: string) =>
        setOpenGroups(current =>
            current.includes(code) ? current.filter(item => item !== code) : [...current, code]
        );

    const heading = (code: string, label: string, icon_code: string) => (
        <button
            type='button'
            className='mw-dt__markets-group'
            aria-expanded={open_groups.includes(code)}
            onClick={() => toggleGroup(code)}
        >
            <CategoryIcon code={icon_code} />
            <span className='mw-dt__markets-group-label'>{label}</span>
            <ChevronIcon is_open={open_groups.includes(code)} />
        </button>
    );

    const chip = (
        <button
            type='button'
            className={`mw-dt__market-chip${is_open ? ' mw-dt__market-chip--open' : ''}`}
            aria-expanded={is_open}
            onClick={() => setIsOpen(open => !open)}
        >
            <span className='mw-dt__market-badge' aria-hidden='true'>
                <SymbolIcon symbol={symbol} />
            </span>
            <span className='mw-dt__market-text'>
                <b>{active?.underlying_symbol_name || symbol}</b>
                <i>
                    {price === null ? '--' : price.toFixed(decimals)}
                    {change !== null && price !== null && (
                        <em>
                            {` ${change >= 0 ? '+' : '-'}${Math.abs(change).toFixed(decimals)}`}
                            {` (${Math.abs((change / (price - change || price)) * 100).toFixed(2)}%)`}
                            <TrendIcon
                                className={`mw-dt__trend ${change >= 0 ? 'mw-dt__up' : 'mw-dt__down'}`}
                                is_up={change >= 0}
                            />
                        </em>
                    )}
                </i>
            </span>
            <ChevronDownIcon className={`mw-dt__market-caret${is_open ? ' mw-dt__market-caret--up' : ''}`} />
        </button>
    );

    const phoneSection = (code: string, label: string, icon_code: string, items: TActiveSymbol[]) => (
        <section key={code}>
            {heading(code, label, icon_code)}
            {open_groups.includes(code) && groups(groupItems(items, code === VOLATILITY))}
        </section>
    );

    const sheet = (
        <div className='mw-dt__sheet'>
            <button
                type='button'
                className='mw-dt__sheet-scrim'
                aria-label={localize('Close')}
                onClick={() => setIsOpen(false)}
                tabIndex={-1}
            />
            <div className='mw-dt__markets-sheet' role='dialog' aria-modal='true' aria-label={localize('Markets')}>
                <header className='mw-dt__markets-head'>
                    <h2>{localize('Markets')}</h2>
                    <button
                        type='button'
                        className='mw-dt__markets-close'
                        aria-label={localize('Close')}
                        onClick={() => setIsOpen(false)}
                    >
                        <CloseIcon className='mw-dt__close-icon' />
                    </button>
                </header>
                <div className='mw-dt__markets-list'>
                    {searchBox}
                    <div className='mw-dt__markets-scroll'>
                        {query ? (
                            groups(groupItems(filtered))
                        ) : (
                            <>
                                {phoneSection(
                                    FAVOURITES,
                                    localize('Favorites'),
                                    FAVOURITES,
                                    symbols.filter(item => favourites.includes(item.underlying_symbol))
                                )}
                                {phoneSection(
                                    VOLATILITY,
                                    localize('Volatility Indices'),
                                    'synthetic_index',
                                    volatility
                                )}
                                {markets.map(code =>
                                    phoneSection(
                                        code,
                                        marketName(code),
                                        code,
                                        symbols.filter(item => item.market === code)
                                    )
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );

    const dropdown = (
        <div className='mw-dt__markets' role='dialog' aria-label={localize('Markets')}>
            <div className='mw-dt__markets-side'>
                <h3>{localize('Markets')}</h3>
                <button
                    type='button'
                    className={`mw-dt__markets-cat${category === FAVOURITES ? ' mw-dt__markets-cat--on' : ''}`}
                    onClick={() => setCategory(FAVOURITES)}
                >
                    <CategoryIcon code={FAVOURITES} />
                    {localize('Favorites')}
                </button>
                <button
                    type='button'
                    className={`mw-dt__markets-cat${category === VOLATILITY ? ' mw-dt__markets-cat--on' : ''}`}
                    onClick={() => setCategory(VOLATILITY)}
                >
                    <CategoryIcon code='synthetic_index' />
                    {localize('Volatility Indices')}
                </button>
                {markets.map(code => (
                    <button
                        key={code}
                        type='button'
                        className={`mw-dt__markets-cat${category === code ? ' mw-dt__markets-cat--on' : ''}`}
                        onClick={() => setCategory(code)}
                    >
                        <CategoryIcon code={code} />
                        {marketName(code)}
                    </button>
                ))}
            </div>
            <div className='mw-dt__markets-list'>
                {searchBox}
                <div className='mw-dt__markets-scroll'>{groups(shown)}</div>
            </div>
        </div>
    );

    return (
        <div className='mw-dt__market' ref={root}>
            {chip}
            {is_open && (is_narrow ? createPortal(sheet, document.body) : dropdown)}
        </div>
    );
};

export default MarketSelect;
