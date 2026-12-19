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
    <svg viewBox='0 0 32 32' fill='none' stroke='currentColor' strokeWidth='2.8'
        strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
        {kind === 'upload' && <path d='M16 21V4m-6 6 6-6 6 6M4 21v5q0 2 2 2h20q2 0 2-2v-5' />}
        {kind === 'robot' && (
            <>
                <rect x='4.5' y='10' width='23' height='17' rx='4' />
                <path d='M16 10V5M1.5 17v4m29-4v4M12 18v1m8-1v1' />
                <circle cx='16' cy='4' r='1.3' />
            </>
        )}
        {kind === 'crown' && (
            <>
                <path d='m3 9 7 6 6-10 6 10 7-6-4 18H7Z' />
                <circle cx='3' cy='9' r='1.4' /><circle cx='16' cy='5' r='1.4' /><circle cx='29' cy='9' r='1.4' />
            </>
        )}
        {kind === 'analysis' && <path strokeWidth='5.5' d='M6 26v-6m10 6V12m10 14V5' />}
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
                    <h1>
                        {login_id || localize('Welcome to Maziwa Trader')}{' '}
                        <span className='mw-dashboard-hero__wave' aria-hidden='true' />
                    </h1>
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
                        <svg className='mw-dashboard-hero-card__arrow' aria-hidden='true' viewBox='0 0 32 22'
                            fill='none' stroke='currentColor' strokeLinecap='round' strokeLinejoin='round' strokeWidth='2.8'>
                            <path d='M2 11h26m-8-8 8 8-8 8' />
                        </svg>
                    </button>
                ))}
            </div>
        </section>
    );
});

export default DashboardHero;
