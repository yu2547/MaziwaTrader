// Volatility prices require decimal precision even when a JSON number has
// lost trailing zeroes. Ticks use a decimal count, symbol metadata can use
// a price increment (e.g. 0.001). Never guess from the length of a quote.
const decimals = value => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const n = Number(value);
    if (Number.isInteger(n) && n > 0 && n <= 10) return n;
    const places = Math.round(-Math.log10(n));
    return places > 0 && places <= 10 && Number('1e-' + places) === n ? places : null;
};

const positive = value => (typeof value === 'string' || typeof value === 'number') &&
    Number.isFinite(Number(value)) && Number(value) > 0;

const marketPrecision = (engine, api, symbol) => {
    const info = api.active_symbols?.find(item => (item.underlying_symbol ?? item.symbol) === symbol);
    const known = decimals(info?.pip_size) ?? decimals(info?.pip) ?? decimals(api.pip_sizes?.[symbol]) ??
        decimals(engine.$scope?.ticksService?.pipSizes?.[symbol]);
    if (known != null || (engine.symbol && engine.symbol !== symbol)) return known;
    // The tick service can still be initializing when the first expiry arrives.
    try { return decimals(engine.getPipSize?.()); }
    catch { return null; }
};

// A tick is only a hint for one isolated proposal. It cannot release an
// order, choose the real next stake, or supply a settlement result.
export const sniperQuoteHint = (engine, status, template, api) => {
    const contract = status ?? {};
    const symbol = template.underlying_symbol ?? template.symbol;
    const market = contract.underlying_symbol ?? contract.underlying;
    if (!symbol || (market && market !== symbol) || Number(template.duration) !== 1 ||
        template.duration_unit !== 't' || !['DIGITEVEN', 'DIGITODD'].includes(template.contract_type) ||
        (contract.contract_type && contract.contract_type !== template.contract_type)) {
        return { source: 'contract_mismatch' };
    }
    const entry = Number(contract.entry_spot_time ?? contract.entry_tick_time);
    const exit = Number(contract.exit_spot_time ?? contract.exit_tick_time);
    // In the absence of an expiry status only the just-observed live tick
    // is eligible. History must never substitute for the first live tick.
    const firstTick = status === null ? engine.sniperPendingQuote.ticks[0] : null;
    const expiry = Number(contract.date_expiry ?? firstTick?.epoch ?? exit);
    if (exit > 0 && exit !== expiry) return { source: 'time_mismatch' };
    const timed = Number.isSafeInteger(expiry) && expiry > 0;
    // An expiry and its tick can arrive in either order. Never take the
    // latest price from a different second, even on the same symbol.
    const match = tick => Number(tick.epoch) === expiry && positive(tick.quote);
    const live = timed && engine.sniperPendingQuote.ticks.find(item => item.symbol === symbol && match(item));
    if (status === null && (!live || live !== firstTick)) return { source: 'missing_first_tick' };
    const cached = timed && !live && engine.$scope?.ticksService?.ticks?.get(symbol)?.slice(-4).find(match);
    const tick = live || cached;
    const spot = contract.exit_spot ?? contract.exit_tick ??
        (timed && entry === expiry ? contract.entry_spot ?? contract.entry_tick : null) ??
        (timed && Number(contract.current_spot_time) === expiry ? contract.current_spot : null);
    if (!positive(spot) && !tick) return { source: timed ? 'missing_expiry_tick' : 'missing_expiry' };
    if (tick && positive(spot) && Number(spot) !== Number(tick.quote)) return { source: 'price_mismatch' };
    const price = Number(tick ? tick.quote : spot);
    const precision = decimals(live?.pip_size) ?? (contract.pip_size == null || Number(contract.pip_size) === 0
        ? marketPrecision(engine, api, symbol) : decimals(contract.pip_size));
    if (precision == null) return { source: 'missing_precision' };
    const formatted = price.toFixed(precision);
    if (Number(formatted) !== price || !/^\d+\.\d+$/.test(formatted)) return { source: 'precision_mismatch' };
    const even = Number(formatted.slice(-1)) % 2 === 0;
    return {
        source: live ? 'live_tick' : cached ? 'cached_tick' : 'contract',
        plan: even === (template.contract_type === 'DIGITEVEN') ? 'reset' : 'double',
    };
};
