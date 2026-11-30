import { startTransition, useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import { useDevice } from '@deriv-com/ui';
import { localize } from '@deriv-com/translations';
import MarketInsight from './market-insight';
import './dashboard-hero.scss';

type TIcon = 'upload' | 'robot' | 'crown' | 'analysis';

const ActionIcon = ({ kind }: { kind: TIcon }) => (
    <svg viewBox='0 0 32 32' width='26' height='26' fill='none' stroke='currentColor' strokeWidth='2.2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
        {kind === 'upload' && <path d='M16 22V5m-7 7 7-7 7 7M5 22v5h22v-5' />}
        {kind === 'robot' && <><rect x='5' y='10' width='22' height='17' rx='4'/><path d='M16 10V5M13 5h6M1 15v7m30-7v7M12 23h8'/><circle cx='11' cy='17' r='1'/><circle cx='21' cy='17' r='1'/></>}
        {kind === 'crown' && <><path d='m4 9 7 7 5-11 5 11 7-7-4 15H8L4 9ZM9 28h14'/><circle cx='4' cy='8' r='1'/><circle cx='28' cy='8' r='1'/></>}
        {kind === 'analysis' && <><rect x='4' y='18' width='5' height='9' rx='1'/><rect x='13' y='11' width='5' height='16' rx='1'/><rect x='22' y='4' width='5' height='23' rx='1'/></>}
    </svg>
);

const greetingFor = (hour: number) =>
    hour >= 5 && hour < 12 ? localize('Good morning,') :
    hour >= 12 && hour < 17 ? localize('Good afternoon,') :
    hour >= 17 && hour < 21 ? localize('Good evening,') : localize('Good night,');

const DashboardHero = observer(() => {
    const { client, oauth_session, dashboard, load_modal } = useStore();
    const { isDesktop } = useDevice();
    const login_id = oauth_session.is_authenticated ? oauth_session.account_id : client.loginid;
    const [hour, setHour] = useState(() => new Date().getHours());
    useEffect(() => {
        const timer = window.setInterval(() => setHour(new Date().getHours()), 60000);
        return () => window.clearInterval(timer);
    }, []);

    const goTo = (tab: number) => startTransition(() => dashboard.setActiveTab(tab));
    const freeBots = () => {
        window.dispatchEvent(new Event('mw:show-free-bots'));
        goTo(DBOT_TABS.FREE_BOTS);
    };
    const upload = () => {
        startTransition(() => {
            dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
            // Desktop's Local tab is index 1 (Recent is index 0).
            // Mobile has no Recent tab, so Local is index 0.
            load_modal.setActiveTabIndex(isDesktop ? 1 : 0);
            if (!load_modal.is_load_modal_open) load_modal.toggleLoadModal();
        });
    };
    const actions: Array<{ accent: string; icon: TIcon; title: string; description: string; onClick: () => void }> = [
        { accent: 'blue', icon: 'upload', title: localize('Upload Bot'), description: localize('Import an XML bot from your device.'), onClick: upload },
        { accent: 'teal', icon: 'robot', title: localize('Free Bots'), description: localize('Browse ready-made trading bots.'), onClick: freeBots },
        { accent: 'gold', icon: 'crown', title: localize('Premium Bots'), description: localize('Explore advanced trading bots.'), onClick: freeBots },
        { accent: 'violet', icon: 'analysis', title: localize('Analysis Tool'), description: localize('View market analysis and trading insights.'), onClick: () => goTo(DBOT_TABS.ANALYSIS_TOOL) },
    ];

    return (
        <section className='mw-dashboard-hero' aria-label={localize('Dashboard overview')}>
            <div className='mw-dashboard-hero__panel'>
                <div className='mw-dashboard-hero__copy'>
                    <p className='mw-dashboard-hero__greeting'>{greetingFor(hour)}</p>
                    <h1>{login_id || localize('Welcome to Maziwa Trader')} <span className='mw-dashboard-hero__wave' aria-hidden='true'>👋</span></h1>
                    <p className='mw-dashboard-hero__subtitle'>{localize('Your complete trading hub for building, running, and managing trading bots.')}</p>
                    <span className='mw-dashboard-hero__accent' />
                </div>
                <MarketInsight />
            </div>
            <div className='mw-dashboard-section-heading'>
                <h2>{localize('Quick Actions')}</h2>
                <span>{localize('Get started with trading bots')}</span>
            </div>
            <div className='mw-dashboard-hero__actions'>
                {actions.map(action => (
                    <button type='button' key={action.icon} className={'mw-dashboard-hero-card mw-dashboard-hero-card--' + action.accent} onClick={action.onClick}>
                        <span className='mw-dashboard-hero-card__icon'><ActionIcon kind={action.icon} /></span>
                        <strong>{action.title}</strong>
                        <span className='mw-dashboard-hero-card__description'>{action.description}</span>
                        <span className='mw-dashboard-hero-card__arrow' aria-hidden='true'>→</span>
                    </button>
                ))}
            </div>
        </section>
    );
});

export default DashboardHero;
