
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

import { Localize } from '@deriv-com/translations';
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
    kind: 'home' | 'settings' | 'search' | 'auto' | 'tradingview';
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

        {kind === 'auto' && (
            <>
                <path d='M3 9a9.5 9.5 0 0 1 16-4l2 2m0-4v4h-4M21 15a9.5 9.5 0 0 1-16 4l-2-2m0 4v-4h4' />
                <path d='m13 6-5 7h4l-1 5 5-7h-4z' />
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
        icon: <NavigationIcon kind='auto' />,
        label: <Localize i18n_default_text='Auto Trades' />,
        path: '/auto-trades',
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

const ShellNav = observer(() => {
    const { dashboard } = useStore() ?? {};
    const navigate = useNavigate();
    const { pathname } = useLocation();

    const is_index_route = pathname === '/';
    const autoTab = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (pathname !== '/auto-trades') return;
        const showTab = () => autoTab.current?.scrollIntoView?.({
            block: 'nearest',
            inline: window.innerWidth <= 768 ? 'center' : 'nearest',
        });
        showTab();
        window.addEventListener('resize', showTab);
        return () => window.removeEventListener('resize', showTab);
    }, [pathname]);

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
        <nav className='shell-nav' aria-label='Main navigation'>
            <div className='shell-nav__scroller'>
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
                            ref={destination.kind === 'route' && destination.path === '/auto-trades' ? autoTab : undefined}
                            type='button'
                            className={`shell-nav__item${
                                is_active ? ' shell-nav__item--active' : ''
                            }`}
                            aria-current={is_active ? 'page' : undefined}
                            onClick={handleClick}
                        >
                            {destination.icon}
                            <span className='shell-nav__label'>
                                {destination.label}
                            </span>
                        </button>
                    );
                })}
            </div>
        </nav>
    );
});

export default ShellNav;
