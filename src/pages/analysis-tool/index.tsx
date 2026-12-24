import { lazy, Suspense, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import ChunkLoader from '@/components/loader/chunk-loader';
import { useTranslations } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import useEntrySound from './strategy-tester/use-entry-sound';
import './analysis-tool.scss';

/**
 * One view renders at a time, so only one is loaded.
 *
 * These five were plain imports, which put every one of them - roughly 160KB
 * of source, the scan-sound engine included - into a single chunk that had to
 * arrive and be parsed before the tab could show anything, even though the
 * page opens on Dcircles alone. That is what made this tab slow to open.
 * Splitting them means opening the tab fetches the view being opened.
 */
const Dcircles = lazy(() => import('./dcircles'));
const StrategyTester = lazy(() => import('./strategy-tester'));
const DualEdge = lazy(() => import('./dual-edge'));
const ProAi = lazy(() => import('./pro-ai'));
const Signals = lazy(() => import('./signals'));
const TickAnalyser = lazy(() => import('./tick-analyser'));
const DpTools = lazy(() => import('./dp-tools'));

type TAnalysisView =
    | 'dcircles'
    | 'strategy_tester'
    | 'signals'
    | 'dp_tools'
    | 'sl_tools'
    | 'pro_ai'
    | 'tick_analyser'
    | 'dual_edge'
    | 'nexus_ai';

const VIEWS: { id: TAnalysisView; label: string }[] = [
    { id: 'dcircles', label: 'Dcircles' },
    { id: 'strategy_tester', label: 'Strategy Tester' },
    { id: 'signals', label: 'Signals' },
    { id: 'dp_tools', label: 'DP Tools' },
    { id: 'sl_tools', label: 'SL Tools' },
    { id: 'pro_ai', label: 'Pro AI' },
    { id: 'tick_analyser', label: 'Tick Analyser' },
    { id: 'dual_edge', label: 'Dual Edge' },
    { id: 'nexus_ai', label: 'Nexus AI' },
];

/**
 * Dcircles, Signals, DP Tools, Tick Analyser and Pro AI read the app's live
 * tick feed. DP Tools took the slot the embedded hosted tool used to hold. SL Tools has
 * no data source in this build, so it says so instead of rendering numbers
 * nobody measured.
 */
const NotConnected = ({ title }: { title: string }) => {
    const { localize } = useTranslations();
    return (
        <div className='analysis-tool__empty'>
            <h2>{title}</h2>
            <p>
                {localize(
                    'This view has no data source connected in this build. It is deliberately empty rather than filled with generated figures - once a feed or service exists for it, this is where it renders.'
                )}
            </p>
        </div>
    );
};

const AnalysisTool = observer(() => {
    const { isDesktop } = useDevice();
    const [selection, setView] = useState<TAnalysisView>('dcircles');
    // A resize must also unmount the tester and release its tick streams.
    const view = selection === 'strategy_tester' && !isDesktop ? 'dcircles' : selection;
    const entrySound = useEntrySound(view === 'strategy_tester');
    const views = isDesktop ? VIEWS : VIEWS.filter(item => item.id !== 'strategy_tester');
    const { localize } = useTranslations();

    return (
        <div className='analysis-tool'>
            {/* Scrolls horizontally rather than wrapping, so it stays one row
                at every width and the content below never shifts down. */}
            <nav className='analysis-tool__nav' aria-label={localize('Analysis views')}>
                {views.map(item => (
                    <button
                        key={item.id}
                        type='button'
                        className={classNames('analysis-tool__nav-item', {
                            'analysis-tool__nav-item--primary':
                                item.id === (view === 'strategy_tester' ? 'strategy_tester' : 'dcircles'),
                            'analysis-tool__nav-item--active': view === item.id,
                        })}
                        aria-current={view === item.id}
                        onClick={() => {
                            if (item.id === 'strategy_tester' && view !== item.id) entrySound.open();
                            setView(item.id);
                        }}
                    >
                        {item.id === 'strategy_tester' && (
                            <svg
                                aria-hidden='true'
                                width='16'
                                height='16'
                                viewBox='0 0 24 24'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='2'
                                strokeLinecap='round'
                                style={{ verticalAlign: 'middle', marginRight: '0.6rem' }}
                            >
                                <path d='M9 3h6M10 3v6L4 19q-1 2 2 2h12q3 0 2-2L14 9V3M7 14h10' />
                            </svg>
                        )}
                        {localize(item.label)}
                    </button>
                ))}
            </nav>

            <div className='analysis-tool__view'>
                <Suspense fallback={<ChunkLoader message={localize('Loading...')} />}>
                    {view === 'dcircles' && <Dcircles />}
                    {view === 'strategy_tester' && <StrategyTester sound={entrySound} />}
                    {view === 'signals' && <Signals />}
                    {view === 'dp_tools' && <DpTools />}
                    {view === 'sl_tools' && <NotConnected title={localize('SL Tools')} />}
                    {view === 'pro_ai' && <ProAi />}
                    {view === 'tick_analyser' && <TickAnalyser />}
                    {/* One page, two rule sets. Each tab opens it on its own set,
                    and the pills at the top switch between them from either. */}
                    {view === 'dual_edge' && <DualEdge key='dual_edge' initial_mode='recovery' />}
                    {view === 'nexus_ai' && <DualEdge key='nexus_ai' initial_mode='nexus' />}
                </Suspense>
            </div>
        </div>
    );
});

export default AnalysisTool;
