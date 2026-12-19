
import { startTransition, useEffect, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation, useNavigate } from 'react-router-dom';
import { DBOT_TABS, TAB_IDS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';

import {
    LabelPairedChartCandlestickCaptionRegularIcon,
    LabelPairedChartLineCaptionRegularIcon,
    LabelPairedCopyCaptionRegularIcon,
    LabelPairedGrid2CaptionRegularIcon,
    LabelPairedObjectsColumnCaptionRegularIcon,
    LabelPairedShieldCheckCaptionRegularIcon,
} from '@deriv/quill-icons/LabelPaired';

import { Localize, localize } from '@deriv-com/translations';
import './shell-nav.scss';

// Preserve the existing navigation behavior.
// Tabs change the active dashboard tab.
// Routes navigate to a separate page.

type TNavDestination = {
    icon: React.ReactElement;
    label: React.ReactNode;
} & (
    | { kind: 'tab'; tab_index: number }
    | { kind: 'route'; path: string }
);

const ICON_PROPS = {
    height: '22px',
    width: '22px',
    fill: '#16B8F4',
} as const;

// Crisp outline icons without additional dependencies.

const NavigationIcon = ({
    kind,
}: {
    kind: 'home' | 'settings' | 'search' | 'tradingview';
}) => (
    <svg
        width='22'
        height='22'
        viewBox='0 0 24 24'
        fill='none'
        stroke='#16B8F4'
        strokeWidth='1.9'
        strokeLinecap='round'
        strokeLinejoin='round'
        aria-hidden='true'
        style={{ fill: 'none' }}
    >
        {kind === 'home' && (
            <>
                <path d='M3 10.5 12 3l9 7.5V21h-6v-7H9v7H3z' />
            </>
        )}

        {kind === 'settings' && (
            <>
                <circle cx='12' cy='12' r='4' />
                <circle cx='12' cy='12' r='8.5' strokeDasharray='3 2' />
                <path d='M12 1v3M12 20v3M1 12h3M20 12h3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M19.8 4.2l-2.1 2.1M6.3 17.7l-2.1 2.1' />
            </>
        )}

        {kind === 'search' && (
            <>
                <circle cx='10.7' cy='10.7' r='7' />
                <path d='m16 16 5 5' />
            </>
        )}

        {kind === 'tradingview' && (
            <>
                <path d='M3.5 3.5v17h17' />
                <path d='M9.5 6v4m0 5.5V18M16.5 3v3m0 7.5V16' />
                <rect x='7.5' y='10' width='4' height='5.5' rx='0.5' />
                <rect x='14.5' y='6' width='4' height='7.5' rx='0.5' />
            </>
        )}
    </svg>
);

// Navigation in the exact requested order.
// Existing tab IDs and routes remain unchanged.

const NAV_DESTINATIONS: TNavDestination[] = [
    {
        kind: 'tab',
        icon: <NavigationIcon kind='home' />,
        label: <Localize i18n_default_text='Dashboard' />,
        tab_index: DBOT_TABS.DASHBOARD,
    },
    {
        kind: 'tab',
        icon: <NavigationIcon kind='settings' />,
        label: <Localize i18n_default_text='Bot Builder' />,
        tab_index: DBOT_TABS.BOT_BUILDER,
    },
    {
        kind: 'tab',
       
icon: (
    <svg width='22' height='22' viewBox='0 0 24 24'
        fill='none' stroke='#16b8f4'
        strokeWidth='1.8' strokeLinecap='round'
        strokeLinejoin='round'>
        <path d='M12 3v4M9 3h6' />
        <rect x='5' y='7' width='14' height='12'
            rx='2' style={{ fill: 'none' }} />
        <path d='M2.5 11v4H5M19 11h2.5v4H19M9 19v2M15 19v2' />
        <path d='M9 12h1M14 12h1M10 16h4' />
    </svg>
),

        label: <Localize i18n_default_text='Trading Bots' />,
        tab_index: DBOT_TABS.FREE_BOTS,
    },
    {
        kind: 'route',
        icon: <LabelPairedChartLineCaptionRegularIcon {...ICON_PROPS} />,
        label: <Localize i18n_default_text='Bulk Trader' />,
        path: '/bulk-trader',
    },
    {
        kind: 'route',
        icon: <LabelPairedGrid2CaptionRegularIcon {...ICON_PROPS} />,
        label: <Localize i18n_default_text='Manual' />,
        path: '/manual',
    },
    {
        kind: 'tab',
        icon: <NavigationIcon kind='search' />,
        label: <Localize i18n_default_text='Analysis Tool' />,
        tab_index: DBOT_TABS.ANALYSIS_TOOL,
    },
    {
        kind: 'route',
       
icon: (
    <svg width='22' height='22' viewBox='0 0 24 24'
        fill='none' stroke='#16b8f4'
        strokeWidth='1.8' strokeLinecap='round'
        strokeLinejoin='round'>
        <path d='M8 7V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V7' />
        <rect x='3' y='7' width='18' height='14'
            rx='2' style={{ fill: 'none' }} />
        <path d='M8 7v14M16 7v14' />
    </svg>
),


        label: <Localize i18n_default_text='Copy Trading' />,
        path: '/copy-trading',
    },
    {
        kind: 'tab',
        icon: <LabelPairedChartLineCaptionRegularIcon {...ICON_PROPS} />,
        label: <Localize i18n_default_text='Charts' />,
        tab_index: DBOT_TABS.CHART,
    },
    {
        kind: 'route',
        
icon: (
    <svg width='22' height='22' viewBox='0 0 24 24'
        fill='none' stroke='#16b8f4'
        strokeWidth='1.8' strokeLinecap='round'
        strokeLinejoin='round'>
        <rect x='5' y='2' width='14' height='20'
            rx='2' style={{ fill: 'none' }} />
        <rect x='8' y='5' width='8' height='4'
            rx='0.5' style={{ fill: 'none' }} />
        <path
            d='M9 12h.1M12 12h.1M15 12h.1M9 15h.1M12 15h.1M15 15h.1M9 18h.1M12 18h.1M15 18h.1'
            strokeWidth='2.4'
        />
    </svg>
),

        label: <Localize i18n_default_text='Risk Calculator' />,
        path: '/risk-calculator',
    },
    
    {
        kind: 'route',
        
icon: (
    <svg
        width='22'
        height='22'
        viewBox='0 0 24 24'
        fill='none'
        stroke='#16b8f4'
        strokeWidth='1.8'
        strokeLinecap='round'
        strokeLinejoin='round'
    >
        <rect
            x='3'
            y='6'
            width='18'
            height='13'
            rx='2'
            style={{ fill: 'none' }}
        />
        <path
            d='M8 3l4 3 4-3M9 22h6'
            style={{ fill: 'none' }}
        />
    </svg>
),

        label: <Localize i18n_default_text='Manual Trader' />,
        path: '/dtrader',
    },
    {
        kind: 'route',
        icon: <NavigationIcon kind='tradingview' />,
        label: <Localize i18n_default_text='TradingView' />,
        path: '/tradingview',
    },

];

// Key these by destination so the existing labels, routes and tab actions
// stay paired with their icons even if the menu order changes.
const dashboardIcons: Record<string, React.ReactNode> = {
    [`tab-${DBOT_TABS.DASHBOARD}`]: <path d='M2 11 12 2l10 9M4.5 9v12h15V9' />,
    [`tab-${DBOT_TABS.BOT_BUILDER}`]: (
        <>
            <path d='m10 2-.6 2.6-2.1 1.2-2.5-.7-2 3.6 2 1.9v2.8l-2 1.9 2 3.6 2.5-.7 2.1 1.2L10 22h4l.6-2.6 2.1-1.2 2.5.7 2-3.6-2-1.9v-2.8l2-1.9-2-3.6-2.5.7-2.1-1.2L14 2Z' />
            <circle cx='12' cy='12' r='3.1' />
        </>
    ),
    [`tab-${DBOT_TABS.FREE_BOTS}`]: (
        <>
            <rect x='3' y='8' width='18' height='13' rx='3' />
            <path d='M12 8V4M1 13v3m22-3v3M9 14v1m6-1v1' />
            <circle cx='12' cy='3' r='1.2' />
        </>
    ),
    'route-/bulk-trader': <path d='M2 7h19m-4-4 4 4-4 4M22 17H3m4-4-4 4 4 4' />,
    'route-/manual': <path d='m3 2 17 10-8 1-4 8Z M12 13l6 8' />,
    [`tab-${DBOT_TABS.ANALYSIS_TOOL}`]: <path strokeWidth='3' d='M4 20v-6m8 6V8m8 12V3' />,
    'route-/copy-trading': (
        <>
            <rect x='2.5' y='6.5' width='15' height='15' rx='2' />
            <path d='M7 6V4a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2' />
        </>
    ),
    [`tab-${DBOT_TABS.CHART}`]: <path d='M2 3v18h20M5 15l5-6 4 4 7-8' />,
};

const ShellNav = observer(() => {
    const { dashboard } = useStore() ?? {};
    const navigate = useNavigate();
    const { pathname } = useLocation();

    const is_index_route = pathname === '/';
    const isDashboard = is_index_route && dashboard?.active_tab === DBOT_TABS.DASHBOARD;
    const scroller = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (isDashboard && scroller.current) scroller.current.scrollLeft = 0;
    }, [isDashboard]);

    const goToTab = (tab_index: number) => {
        // Keep React's safe transition behavior for lazy-loaded tabs.
        startTransition(() => {
            dashboard?.setActiveTab(tab_index);
        });

        if (!is_index_route) {
            navigate('/');
            return;
        }

        const el_tab = document.getElementById(TAB_IDS[tab_index]);

        setTimeout(() => {
            el_tab?.scrollIntoView({
                behavior: 'smooth',
                block: 'center',
                inline: 'center',
            });
        }, 10);
    };

    return (
        <nav className={isDashboard ? 'shell-nav shell-nav--dashboard' : 'shell-nav'} aria-label='Main navigation'>
            <div className='shell-nav__scroller' ref={scroller}>
                {NAV_DESTINATIONS.map(destination => {
                    const is_tab = destination.kind === 'tab';

                    const is_active = is_tab
                        ? is_index_route &&
                          dashboard?.active_tab === destination.tab_index
                        : pathname === destination.path;

                    const key = is_tab
                        ? `tab-${destination.tab_index}`
                        : `route-${destination.path}`;

                    const handleClick = () => {
                        if (destination.kind === 'tab') {
                            goToTab(destination.tab_index);
                        } else {
                            navigate(destination.path);
                        }
                    };

                    return (
                        <button
                            key={key}
                            type='button'
                            className={`shell-nav__item${
                                is_active ? ' shell-nav__item--active' : ''
                            }`}
                            aria-current={is_active ? 'page' : undefined}
                            onClick={handleClick}
                        >
                            {isDashboard && dashboardIcons[key] ? (
                                <svg viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2.2'
                                    strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
                                    {dashboardIcons[key]}
                                </svg>
                            ) : destination.icon}
                            <span className='shell-nav__label'>
                                {destination.label}
                            </span>
                        </button>
                    );
                })}
            </div>
            {isDashboard && [-1, 1].map(direction => (
                <button
                    key={direction}
                    type='button'
                    className={'shell-nav__scroll shell-nav__scroll--' + (direction < 0 ? 'left' : 'right')}
                    aria-label={direction < 0 ? localize('Scroll navigation left') : localize('Scroll navigation right')}
                    onClick={() => {
                        const menu = scroller.current;
                        if (menu) menu.scrollBy({ left: direction * menu.clientWidth * 0.75 });
                    }}
                >
                    {direction < 0 ? '‹' : '›'}
                </button>
            ))}
        </nav>
    );
});

export default ShellNav;
