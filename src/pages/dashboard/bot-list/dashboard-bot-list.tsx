import React from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import Text from '@/components/shared_ui/text';
import { DBOT_TABS } from '@/constants/bot-contents';
import { getSavedWorkspaces } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { Localize, localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import DeleteDialog from './delete-dialog';
import RecentWorkspace from './recent-workspace';
import { useRecentBots } from './use-recent-bots';
import './index.scss';

type THeader = {
    label: string;
    className: string;
};

const HEADERS: THeader[] = [
    {
        label: localize('Bot name'),
        className: 'bot-list__header__label',
    },
    {
        label: localize('Clears in'),
        className: 'bot-list__header__time-stamp',
    },
    {
        label: localize('Status'),
        className: 'bot-list__header__load-type',
    },
];

const DashboardBotList = observer(() => {
    const { load_modal, dashboard, run_panel } = useStore();
    const { setDashboardStrategies, dashboard_strategies } = load_modal;
    const { setStrategySaveType, strategy_save_type } = dashboard;
    const { isDesktop } = useDevice();
    const { pathname } = useLocation();
    const on_dashboard = pathname === '/' && dashboard.active_tab === DBOT_TABS.DASHBOARD;
    const workspace = window.Blockly?.derivWorkspace as { current_strategy_id?: string } | undefined;
    const active_id = run_panel.is_stop_button_visible ? workspace?.current_strategy_id : undefined;
    const recent_bots = useRecentBots(dashboard_strategies, active_id, on_dashboard);

    React.useEffect(() => {
        if (strategy_save_type) {
            setStrategySaveType('');
            return;
        }
        let cancelled = false;
        getSavedWorkspaces().then(strategies => {
            if (!cancelled) setDashboardStrategies(strategies);
        });
        return () => {
            cancelled = true;
        };
    }, [strategy_save_type, setStrategySaveType, setDashboardStrategies]);

    return (
        <div className='bot-list__container'>
            <div className='bot-list__wrapper'>
                <div className='mw-dashboard-section-heading'>
                    <h2><Localize i18n_default_text='Your Bots' /></h2>
                    <span><Localize i18n_default_text='Inactive bots leave this list after 3 minutes' /></span>
                </div>
                <div className='bot-list__header'>
                    {HEADERS.map(({ label, className }) => {
                        return (
                            <div className={className} key={label}>
                                <Text size={isDesktop ? 'xs' : 'xxs'} weight='bold'>
                                    {label}
                                </Text>
                            </div>
                        );
                    })}
                </div>
                <div className='bot-list__table'>
                    {!recent_bots.length && (
                        <p className='mw-dashboard-bots-empty'>
                            <Localize i18n_default_text='No recently used bots.' />
                        </p>
                    )}
                    {recent_bots.map(({ bot, index, secondsLeft }) => (
                        <RecentWorkspace
                            key={bot.id}
                            workspace={bot}
                            index={index}
                            visibleCount={recent_bots.length}
                            secondsLeft={secondsLeft}
                        />
                    ))}
                </div>
            </div>
            <DeleteDialog />
        </div>
    );
});

export default DashboardBotList;
