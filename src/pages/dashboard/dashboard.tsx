import { observer } from 'mobx-react-lite';
import WelcomePanel from '@/components/welcome-panel';
import DashboardBotList from './bot-list/dashboard-bot-list';
import DashboardHero from './dashboard-hero';
import LiveDashboardSignals from './live-dashboard-signals';

const DashboardComponent = observer(() => (
    <div className='mw-dashboard-shell'>
        <DashboardHero />
        <WelcomePanel />
        <LiveDashboardSignals />
        <DashboardBotList />
    </div>
));

export default DashboardComponent;
