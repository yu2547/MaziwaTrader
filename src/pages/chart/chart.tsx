import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import { normalizeActiveSymbols } from '@/external/bot-skeleton/services/api/active-symbols';
import { useStore } from '@/hooks/useStore';
import {
    ActiveSymbolsRequest,
    ServerTimeRequest,
    TicksHistoryResponse,
    TicksStreamRequest,
    TradingTimesRequest,
} from '@deriv/api-types';
import { ChartTitle, SmartChart } from '@deriv/deriv-charts';
import { useDevice } from '@deriv-com/ui';
import { localize } from '@deriv-com/translations';
import ToolbarWidgets from './toolbar-widgets';
import '@deriv/deriv-charts/dist/smartcharts.css';

type TChartStream = {
    id?: string;
    api: typeof chart_api.api;
    listener?: { unsubscribe?: () => void };
};

// Hoisted to module scope: always the same empty array / no-op, so SmartChart
// gets a genuinely stable reference across every re-render of Chart instead of a
// fresh (but value-identical) one each time. Ticks themselves never flow through
// these props or through a Chart re-render at all - chart_store's only observable
// fields are symbol/granularity/chart_type/is_chart_loading/chart_subscription_id
// (confirmed by reading chart-store.ts), and requestSubscribe's callback is called
// directly by chart_api's onMessage listener, bypassing React/MobX entirely for
// the actual tick stream. This file only concerns the comparatively rare
// re-renders that already do happen - symbol/granularity/theme/drawer changes -
// and makes sure those don't also hand SmartChart new-looking props it didn't
// actually need to react to.
const EMPTY_BARRIERS: [] = [];
const noop = () => {};

const Chart = observer(({ show_digits_stats }: { show_digits_stats: boolean }) => {
    const { common, ui } = useStore();
    const { chart_store, run_panel, dashboard } = useStore();
    const [isSafari, setIsSafari] = useState(false);

    const {
        chart_type,
        getMarketsOrder,
        granularity,
        onSymbolChange,
        setChartStatus,
        symbol,
        updateChartType,
        updateGranularity,
        updateSymbol,
        setChartSubscriptionId,
    } = chart_store;
    const [is_connected, setIsConnected] = useState(chart_api.isConnected);
    const [is_connection_slow, setIsConnectionSlow] = useState(false);
    const [has_data_error, setHasDataError] = useState(false);
    const [retry_version, setRetryVersion] = useState(0);
    const stream_ref = useRef<TChartStream | null>(null);
    const request_version = useRef(0);
    const { isDesktop, isMobile } = useDevice();
    const { is_drawer_open } = run_panel;
    const { is_chart_modal_visible } = dashboard;
    // Memoized so SmartChart only sees a new settings object when one of these
    // actual values changes, not on every re-render of Chart (e.g. a drawer-open
    // toggle, which touches none of these).
    const settings = useMemo(
        () => ({
            assetInformation: false, // ui.is_chart_asset_info_visible,
            countdown: true,
            isHighestLowestMarkerEnabled: false, // TODO: Pending UI,
            language: common.current_language.toLowerCase(),
            position: ui.is_chart_layout_default ? 'bottom' : 'left',
            theme: ui.is_dark_mode_on ? 'dark' : 'light',
        }),
        [common.current_language, ui.is_chart_layout_default, ui.is_dark_mode_on]
    );

    useEffect(() => {
        // Safari browser detection
        const isSafariBrowser = () => {
            const ua = navigator.userAgent.toLowerCase();
            return ua.indexOf('safari') !== -1 && ua.indexOf('chrome') === -1 && ua.indexOf('android') === -1;
        };

        setIsSafari(isSafariBrowser());

    }, []);

    useEffect(() => {
        const unsubscribe = chart_api.onConnectionChanged(setIsConnected);
        setIsConnected(chart_api.isConnected());
        chart_api.init();
        return unsubscribe;
    }, []);

    useEffect(() => {
        if (is_connected) {
            setIsConnectionSlow(false);
            return undefined;
        }
        const timer = setTimeout(() => setIsConnectionSlow(true), 8000);
        return () => clearTimeout(timer);
    }, [is_connected, retry_version]);

    // Keeps asking until there is a symbol. active_symbols arrives on the
    // trading connection, which routinely comes up after this mounts - so the
    // single attempt this used to make could land before there was anything to
    // choose from, and the tab then stayed blank for the rest of the session.
    // Once a symbol exists the effect re-runs, returns early, and the interval
    // is cleared.
    useEffect(() => {
        if (symbol) return undefined;
        updateSymbol();
        const timer = setInterval(updateSymbol, 1000);
        return () => clearInterval(timer);
    }, [symbol, updateSymbol]);

    // The new public API rejects old account/product filters and renames
    // symbol fields. Adapt just the chart's market-list requests; leave all
    // trading API calls untouched.
    const requestAPI = useCallback(async (req: ServerTimeRequest | ActiveSymbolsRequest | TradingTimesRequest) => {
        const api = chart_api.api;
        if (!api || !chart_api.isConnected()) throw new Error('Chart market data is reconnecting');
        try {
            if ('active_symbols' in req) {
                const response = await api.send({ active_symbols: req.active_symbols });
                if (Array.isArray(response?.active_symbols)) {
                    return { ...response, active_symbols: normalizeActiveSymbols(response.active_symbols) };
                }
                return response;
            }
            return await api.send(req);
        } catch (error) {
            setHasDataError(true);
            throw error;
        }
    }, []);

    // Each mounted chart owns its own stream. Never forget every tick
    // subscription on this connection when one chart changes or closes.
    const stopStream = useCallback(() => {
        request_version.current += 1;
        const stream = stream_ref.current;
        stream_ref.current = null;
        stream?.listener?.unsubscribe?.();
        if (stream?.id && stream.api?.connection?.readyState === WebSocket.OPEN) {
            Promise.resolve(stream.api.forget(stream.id)).catch(noop);
        }
    }, []);

    const requestForgetStream = useCallback((subscription_id: string) => {
        if (stream_ref.current?.id === subscription_id) stopStream();
    }, [stopStream]);

    const requestSubscribe = useCallback(
        async (req: TicksStreamRequest, callback: (data: any) => void) => {
            stopStream();
            const version = request_version.current;
            const api = chart_api.api;
            if (!api || !chart_api.isConnected()) return;
            try {
                const history = await api.send(req);
                const id = history?.subscription?.id;
                if (version !== request_version.current || api !== chart_api.api || !chart_api.isConnected()) {
                    if (id && api.connection?.readyState === WebSocket.OPEN) {
                        Promise.resolve(api.forget(id)).catch(noop);
                    }
                    return;
                }
                if (history?.error) throw history.error;
                setHasDataError(false);
                if (id) {
                    setChartSubscriptionId(id);
                    const stream: TChartStream = { id, api };
                    stream_ref.current = stream;
                    if (req.subscribe === 1) {
                        stream.listener = api.onMessage()?.subscribe(({ data }: { data: TicksHistoryResponse }) => {
                            if (version !== request_version.current || data?.subscription?.id !== id) return;
                            callback(data);
                        });
                    }
                }
                if (history) callback(history);
            } catch (error) {
                if (version !== request_version.current) return;
                setHasDataError(true);
                const code = (error as { code?: string; error?: { code?: string } })?.error?.code ??
                    (error as { code?: string })?.code;
                if (code === 'MarketIsClosed') callback([]);
            }
        },
        [setChartSubscriptionId, stopStream]
    );

    // A new connection mounts a fresh SmartChart and requests history again,
    // rather than leaving callbacks attached to the old socket.
    useEffect(() => {
        setHasDataError(false);
        return stopStream;
    }, [is_connected, retry_version, stopStream]);

    const retryChart = () => {
        stopStream();
        setHasDataError(false);
        setIsConnectionSlow(false);
        setRetryVersion(value => value + 1);
        chart_api.init();
    };

    // Same reasoning as requestAPI/requestSubscribe above - stable references for
    // props SmartChart receives, not new behavior. setChartStatus/updateChartType/
    // updateGranularity/onSymbolChange are all MobX actions (stable for the store's
    // lifetime); isDesktop is the only real dependency that can legitimately change
    // (on viewport resize).
    const chartStatusListener = useCallback((v: boolean) => setChartStatus(!v), [setChartStatus]);
    const toolbarWidget = useCallback(
        () => (
            <ToolbarWidgets
                updateChartType={updateChartType}
                updateGranularity={updateGranularity}
                position={!isDesktop ? 'bottom' : 'top'}
                isDesktop={isDesktop}
            />
        ),
        [updateChartType, updateGranularity, isDesktop]
    );
    const topWidgets = useCallback(() => <ChartTitle onChange={onSymbolChange} />, [onSymbolChange]);

    const is_connection_opened = is_connected;
    if (!is_connection_opened || !symbol) {
        return (
            <div className='mw-chart-connection' role='status'>
                <p>{localize(is_connection_slow ? 'Chart market data is unavailable. Please retry.' : 'Connecting to live market data…')}</p>
                <button type='button' onClick={retryChart}>{localize('Retry')}</button>
            </div>
        );
    }
    return (
        <div
            className={classNames('dashboard__chart-wrapper', {
                'dashboard__chart-wrapper--expanded': is_drawer_open && isDesktop,
                'dashboard__chart-wrapper--modal': is_chart_modal_visible && isDesktop,
                'dashboard__chart-wrapper--safari': isSafari,
            })}
            dir='ltr'
        >
            {has_data_error && (
                <div className='mw-chart-connection mw-chart-connection--notice' role='status'>
                    <span>{localize('Chart data could not be loaded.')}</span>
                    <button type='button' onClick={retryChart}>{localize('Retry')}</button>
                </div>
            )}
            <SmartChart
                key={retry_version}
                id='dbot'
                barriers={EMPTY_BARRIERS}
                showLastDigitStats={show_digits_stats}
                chartControlsWidgets={null}
                enabledChartFooter={false}
                chartStatusListener={chartStatusListener}
                toolbarWidget={toolbarWidget}
                chartType={chart_type}
                isMobile={isMobile}
                enabledNavigationWidget={isDesktop}
                granularity={granularity}
                requestAPI={requestAPI}
                requestForget={noop}
                requestForgetStream={requestForgetStream}
                requestSubscribe={requestSubscribe}
                settings={settings}
                symbol={symbol}
                topWidgets={topWidgets}
                isConnectionOpened={is_connection_opened}
                getMarketsOrder={getMarketsOrder}
                isLive
                leftMargin={80}
            />
        </div>
    );
});

export default Chart;
