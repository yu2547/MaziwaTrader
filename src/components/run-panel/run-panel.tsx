import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import Journal from '@/components/journal';
import SelfExclusion from '@/components/self-exclusion';
import Button from '@/components/shared_ui/button';
import Drawer from '@/components/shared_ui/drawer';
import Modal from '@/components/shared_ui/modal';
import Money from '@/components/shared_ui/money';
import Tabs from '@/components/shared_ui/tabs';
import Text from '@/components/shared_ui/text';
import Summary from '@/components/summary';
import Transactions from '@/components/transactions';
import { popover_zindex } from '@/constants/z-indexes';
import { useStore } from '@/hooks/useStore';
import { getActiveCurrency } from '@/utils/active-account-id';
import { StandaloneChevronUpBoldIcon } from '@deriv/quill-icons/Standalone';
import { Localize, localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import ThemedScrollbars from '../shared_ui/themed-scrollbars';

/**
 * How long a phone sheet is held on screen while it slides away. Matches the
 * mw-sheet-drop animation in run-panel.scss, with a margin: the closing class
 * lands a render after the close, so the animation starts slightly after this
 * timer does, and it holds its last frame until the sheet unmounts.
 */
const SHEET_EXIT_MS = 260;

type TStatisticsTile = {
    content: React.ElementType | string;
    contentClassName: string;
    title: string;
};

type TStatisticsSummary = {
    currency: string;
    is_mobile: boolean;
    lost_contracts: number;
    number_of_runs: number;
    total_stake: number;
    total_payout: number;
    toggleStatisticsInfoModal: () => void;
    total_profit: number;
    won_contracts: number;
};
type TDrawerHeader = {
    is_clear_stat_disabled: boolean;
    is_mobile: boolean;
    is_drawer_open: boolean;
    onClearStatClick: () => void;
    toggleDrawer: (is_open: boolean) => void;
};

type TDrawerContent = {
    active_index: number;
    is_drawer_open: boolean;
    active_tour: string;
    setActiveTabIndex: () => void;
};

type TDrawerFooter = {
    is_clear_stat_disabled: boolean;
    onClearStatClick: () => void;
};

type TStatisticsInfoModal = {
    is_mobile: boolean;
    is_statistics_info_modal_open: boolean;
    toggleStatisticsInfoModal: () => void;
};

const StatisticsTile = ({ content, contentClassName, title }: TStatisticsTile) => (
    <div className='run-panel__tile'>
        <div className='run-panel__tile-title'>{title}</div>
        <div className={classNames('run-panel__tile-content', contentClassName)}>{content}</div>
    </div>
);

export const StatisticsSummary = ({
    currency,
    is_mobile,
    lost_contracts,
    number_of_runs,
    total_stake,
    total_payout,
    toggleStatisticsInfoModal,
    total_profit,
    won_contracts,
}: TStatisticsSummary) => {
    // Publishes this block's height so the floating AI orb can park above it
    // rather than on top of the totals. Same approach the execution bar takes
    // for --mw-exec-bar-height, and for the same reason: the block is not a
    // fixed size - the tiles grow when a figure wraps, and "Total profit/loss"
    // wraps first on a narrow phone - so a hardcoded offset is a gap at one
    // width and a covered total at another.
    // A callback ref rather than useRef: this block is unmounted whenever the
    // drawer closes, so an effect keyed on [] would measure a node that is not
    // there yet and never run again once it appears.
    const [stat_element, setStatElement] = React.useState<HTMLDivElement | null>(null);

    React.useEffect(() => {
        if (!stat_element) return undefined;

        const publish = () => {
            document.documentElement.style.setProperty('--mw-run-stats-height', `${stat_element.offsetHeight}px`);
        };
        publish();

        const resize_observer = new ResizeObserver(publish);
        resize_observer.observe(stat_element);
        return () => {
            resize_observer.disconnect();
            document.documentElement.style.removeProperty('--mw-run-stats-height');
        };
    }, [stat_element]);

    return (
        <div
            ref={setStatElement}
            className={classNames('run-panel__stat', {
                'run-panel__stat--mobile': is_mobile,
            })}
        >
            <div className='run-panel__stat--info' onClick={toggleStatisticsInfoModal}>
                <div className='run-panel__stat--info-item'>
                    <Localize i18n_default_text="What's this?" />
                </div>
            </div>
            <div className='run-panel__stat--tiles'>
                <StatisticsTile
                    title={localize('Total stake')}
                    alignment='top'
                    content={<Money amount={total_stake} currency={currency} show_currency />}
                />
                <StatisticsTile
                    title={localize('Total payout')}
                    alignment='top'
                    content={<Money amount={total_payout} currency={currency} show_currency />}
                />
                <StatisticsTile title={localize('No. of runs')} alignment='top' content={number_of_runs} />
                <StatisticsTile title={localize('Contracts lost')} alignment='bottom' content={lost_contracts} />
                <StatisticsTile title={localize('Contracts won')} alignment='bottom' content={won_contracts} />
                <StatisticsTile
                    title={localize('Total profit/loss')}
                    content={<Money amount={total_profit} currency={currency} has_sign show_currency />}
                    alignment='bottom'
                    contentClassName={classNames('run-panel__stat-amount', {
                        'run-panel__stat-amount--positive': total_profit > 0,
                        'run-panel__stat-amount--negative': total_profit < 0,
                    })}
                />
            </div>
        </div>
    );
};

const DrawerHeader = ({
    is_clear_stat_disabled,
    is_mobile,
    is_drawer_open,
    onClearStatClick,
    toggleDrawer,
}: TDrawerHeader) =>
    is_mobile &&
    is_drawer_open && (
        <>
            {/* The open sheet's own collapse control, centred on its top edge
                as the reference has it. The execution bar's chevron steps
                aside while the sheet is open on a phone (execution-bar.scss),
                so this is the one on screen then - and both call the same
                toggleDrawer, so there is still a single open state. */}
            <button
                type='button'
                className='run-panel__collapse'
                onClick={() => toggleDrawer(false)}
                aria-label={localize('Hide run panel')}
            >
                <StandaloneChevronUpBoldIcon iconSize='xs' />
            </button>
            <Button
                id='db-run-panel__clear-button'
                className='run-panel__clear-button'
                disabled={is_clear_stat_disabled}
                text={localize('Reset')}
                onClick={onClearStatClick}
                secondary
            />
        </>
    );

const DrawerContent = ({ active_index, is_drawer_open, active_tour, setActiveTabIndex, ...props }: TDrawerContent) => {
    // The body used to be locked whenever this was open on a phone, which was
    // right while the panel covered the whole viewport - there was nothing
    // behind it to scroll. It is a bottom sheet now, so the workspace stays
    // visible above it, and locking the body left that workspace on screen but
    // frozen. Scroll chaining is contained by overscroll-behavior on the sheet
    // itself (run-panel.scss) rather than by freezing the page.

    return (
        <>
            <Tabs active_index={active_index} onTabItemClick={setActiveTabIndex} top>
                <div id='db-run-panel-tab__summary' label={<Localize i18n_default_text='Summary' />}>
                    <Summary is_drawer_open={is_drawer_open} />
                </div>
                <div id='db-run-panel-tab__transactions' label={<Localize i18n_default_text='Transactions' />}>
                    <Transactions is_drawer_open={is_drawer_open} />
                </div>
                <div id='db-run-panel-tab__journal' label={<Localize i18n_default_text='Journal' />}>
                    <Journal />
                </div>
            </Tabs>
            {/* The statistics belong to the run, not to a tab, so they are no
                longer withheld on the Journal. This used to read
                `active_index !== 2`, which blanked the whole block whenever
                Journal was selected - the totals for a run in progress simply
                vanished depending on where the user happened to be looking. */}
            {(is_drawer_open || active_tour) && <StatisticsSummary {...props} />}
        </>
    );
};

const DrawerFooter = ({ is_clear_stat_disabled, onClearStatClick }: TDrawerFooter) => (
    <div className='run-panel__footer'>
        <Button
            id='db-run-panel__clear-button'
            className='run-panel__footer-button'
            disabled={is_clear_stat_disabled}
            onClick={onClearStatClick}
            has_effect
            secondary
        >
            <span>
                <Localize i18n_default_text='Reset' />
            </span>
        </Button>
    </div>
);

const StatisticsInfoModal = ({
    is_mobile,
    is_statistics_info_modal_open,
    toggleStatisticsInfoModal,
}: TStatisticsInfoModal) => {
    return (
        <Modal
            className={classNames('statistics__modal', { 'statistics__modal--mobile': is_mobile })}
            title={localize("What's this?")}
            is_open={is_statistics_info_modal_open}
            toggleModal={toggleStatisticsInfoModal}
            width={'440px'}
        >
            <Modal.Body>
                <div className={classNames('statistics__modal-body', { 'statistics__modal-body--mobile': is_mobile })}>
                    <ThemedScrollbars className='statistics__modal-scrollbar'>
                        <Text as='p' weight='bold' className='statistics__modal-body--content no-margin'>
                            <Localize i18n_default_text='Total stake' />
                        </Text>
                        <Text as='p'>
                            <Localize i18n_default_text='Total stake since you last cleared your stats.' />
                        </Text>
                        <Text as='p' weight='bold' className='statistics__modal-body--content'>
                            <Localize i18n_default_text='Total payout' />
                        </Text>
                        <Text as='p'>{localize('Total payout since you last cleared your stats.')}</Text>
                        <Text as='p' weight='bold' className='statistics__modal-body--content'>
                            <Localize i18n_default_text='No. of runs' />
                        </Text>
                        <Text as='p'>
                            <Localize i18n_default_text='The number of times your bot has run since you last cleared your stats. Each run includes the execution of all the root blocks.' />
                        </Text>
                        <Text as='p' weight='bold' className='statistics__modal-body--content'>
                            <Localize i18n_default_text='Contracts lost' />
                        </Text>
                        <Text as='p'>
                            <Localize i18n_default_text='The number of contracts you have lost since you last cleared your stats.' />
                        </Text>
                        <Text as='p' weight='bold' className='statistics__modal-body--content'>
                            <Localize i18n_default_text='Contracts won' />
                        </Text>
                        <Text as='p'>
                            <Localize i18n_default_text='The number of contracts you have won since you last cleared your stats.' />
                        </Text>
                        <Text as='p' weight='bold' className='statistics__modal-body--content'>
                            <Localize i18n_default_text='Total profit/loss' />
                        </Text>
                        <Text as='p'>
                            <Localize i18n_default_text='Your total profit/loss since you last cleared your stats. It is the difference between your total payout and your total stake.' />
                        </Text>
                    </ThemedScrollbars>
                </div>
            </Modal.Body>
        </Modal>
    );
};

const RunPanelContent = observer(() => {
    const { run_panel, dashboard, transactions } = useStore();
    const { client } = useStore();
    const { isDesktop } = useDevice();
    const currency = getActiveCurrency(client);
    const {
        active_index,
        is_drawer_open,
        is_statistics_info_modal_open,
        is_clear_stat_disabled,
        onClearStatClick,
        onMount,
        onRunButtonClick,
        onUnmount,
        setActiveTabIndex,
        toggleDrawer,
        toggleStatisticsInfoModal,
    } = run_panel;
    const { statistics } = transactions;
    const { active_tour } = dashboard;
    const { total_payout, total_profit, total_stake, won_contracts, lost_contracts, number_of_runs } = statistics;

    React.useEffect(() => {
        onMount();
        return () => onUnmount();
    }, [onMount, onUnmount]);

    // Start collapsed on a phone so the Bot Builder workspace is not covered
    // before there is anything to look at - but never while a bot is running.
    //
    // This fires on mount, and mount is not once: the component returns null
    // for the bot-builder tour a few lines below, and anything that unmounts
    // and restores this subtree runs it again. Unconditionally, that closed the
    // panel out from under a live session - onRunButtonClick opens the drawer
    // as it starts the bot (run-panel-store.ts:318), and this would then shut
    // it again, leaving the bot running with Stop visible and no panel, which
    // is precisely the state being reported.
    //
    // is_running is read rather than is_drawer_open on purpose: the question is
    // not whether the panel happens to be open, it is whether there is a
    // session whose panel the user is entitled to keep.
    React.useEffect(() => {
        if (!isDesktop && !run_panel.is_running) {
            toggleDrawer(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The phone sheet slides away rather than vanishing. A closed sheet is
    // taken out with display: none (run-panel.scss) - that is what stops a
    // strip of it covering the Run button - and display cannot be animated,
    // so the sheet is held open for the length of its exit instead, carrying
    // a closing class that runs the reverse of its entrance.
    //
    // The close is detected during render, from the open state the previous
    // render saw, rather than in an effect. An effect only runs after the
    // closed sheet has been committed, so it had to render the panel twice -
    // once closed, which unmounts the statistics, and again held open, which
    // mounts them back - and that doubled the main-thread cost of every close
    // on a phone, eating the start of the very animation it was there for.
    // Setting state during render makes React redo this component before it
    // touches any child, so the children render once.
    //
    // It only animates a close from a sheet the user had open. The mount
    // effect above shuts the panel on load; `is_ready` is not set until the
    // frame after that has settled, so a page load never plays the exit of a
    // sheet nobody saw.
    const [is_sheet_closing, setIsSheetClosing] = React.useState(false);
    const [rendered_open, setRenderedOpen] = React.useState(is_drawer_open);
    const is_ready = React.useRef(false);

    if (rendered_open !== is_drawer_open) {
        setRenderedOpen(is_drawer_open);
        setIsSheetClosing(rendered_open && !is_drawer_open && is_ready.current && !isDesktop);
    }

    React.useEffect(() => {
        const frame = window.requestAnimationFrame(() => {
            is_ready.current = true;
        });
        return () => window.cancelAnimationFrame(frame);
    }, []);

    React.useEffect(() => {
        if (!is_sheet_closing) return undefined;
        const timer = window.setTimeout(() => setIsSheetClosing(false), SHEET_EXIT_MS);
        return () => window.clearTimeout(timer);
    }, [is_sheet_closing]);

    const is_sheet_shown = is_drawer_open || is_sheet_closing;
    const sheet_ref = React.useRef<HTMLDivElement>(null);
    const show_mobile_sheet = !isDesktop && is_sheet_shown && active_tour !== 'bot_builder';

    // The classic and OAuth account bars have different heights. Keep the
    // sheet aligned when the active bar resizes or is replaced during sign-in.
    React.useLayoutEffect(() => {
        const sheet = sheet_ref.current;
        const layout = sheet?.parentElement;
        if (!show_mobile_sheet || !sheet || !layout) return;

        let account_bar: HTMLElement | null | undefined;
        const measure = () => {
            layout.style.setProperty('--mw-run-header-height', `${account_bar?.offsetHeight ?? 0}px`);
        };
        const resize = new ResizeObserver(measure);
        const watchHeader = () => {
            const current = layout.querySelector<HTMLElement>(':scope > :is(.app-header, .mw-premium-nav)');
            if (current === account_bar) return;
            resize.disconnect();
            account_bar = current;
            if (account_bar) resize.observe(account_bar, { box: 'border-box' });
            measure();
        };
        watchHeader();
        const changes = new MutationObserver(watchHeader);
        changes.observe(layout, { childList: true });
        return () => {
            changes.disconnect();
            resize.disconnect();
            layout.style.removeProperty('--mw-run-header-height');
        };
    }, [show_mobile_sheet]);

    const content = (
        <DrawerContent
            active_index={active_index}
            currency={currency}
            is_drawer_open={is_sheet_shown}
            is_mobile={!isDesktop}
            lost_contracts={lost_contracts}
            number_of_runs={number_of_runs}
            setActiveTabIndex={setActiveTabIndex}
            toggleStatisticsInfoModal={toggleStatisticsInfoModal}
            total_payout={total_payout}
            total_profit={total_profit}
            total_stake={total_stake}
            won_contracts={won_contracts}
            active_tour={active_tour}
        />
    );

    const footer = <DrawerFooter is_clear_stat_disabled={is_clear_stat_disabled} onClearStatClick={onClearStatClick} />;

    const header = (
        <DrawerHeader
            is_clear_stat_disabled={is_clear_stat_disabled}
            is_mobile={!isDesktop}
            is_drawer_open={is_sheet_shown}
            onClearStatClick={onClearStatClick}
            toggleDrawer={toggleDrawer}
        />
    );

    // Previously restricted to the Bot Builder and Charts tabs, which meant
    // Summary/Transactions/Journal vanished the moment you looked at anything
    // else - including while a bot was still running and filling them. The
    // panel is the app's record of what it has traded, so it stays put; only
    // the bot-builder tour still hides it, because it owns the screen.
    if (active_tour === 'bot_builder') return null;

    return (
        <>
            <div
                ref={sheet_ref}
                className={
                    show_mobile_sheet
                        ? classNames('run-panel__container--mobile', {
                              'run-panel__container--closing': is_sheet_closing,
                          })
                        : 'run-panel'
                }
            >
                <Drawer
                    anchor='right'
                    className={classNames('run-panel', {
                        'run-panel__container': isDesktop,
                        'run-panel__container--tour-active': isDesktop && active_tour,
                    })}
                    contentClassName='run-panel__content'
                    header={header}
                    footer={isDesktop && footer}
                    is_open={is_sheet_shown}
                    toggleDrawer={toggleDrawer}
                    width={366}
                    zIndex={popover_zindex.RUN_PANEL}
                >
                    {content}
                </Drawer>
                {/* The mobile drawer footer used to carry its own copy of the
                    Run control. The shell's execution bar now provides that on
                    every screen size, so rendering it here put a second Run
                    button on the page - and its fixed, full-width row was one
                    of the two things pushing phones into horizontal scroll. */}
            </div>
            <SelfExclusion onRunButtonClick={onRunButtonClick} />
            <StatisticsInfoModal
                is_mobile={!isDesktop}
                is_statistics_info_modal_open={is_statistics_info_modal_open}
                toggleStatisticsInfoModal={toggleStatisticsInfoModal}
            />
        </>
    );
});

/**
 * StoreProvider hands its context down as null until RootStore has been
 * constructed in an effect, so anything rendered in that first pass sees no
 * store at all. The panel used to get away with destructuring it directly
 * because it only ever mounted from one lazily-loaded place, by which point
 * the store existed; it is rendered from more than one now. The gate keeps
 * every hook inside the body below, where it only runs once there is a store
 * to read.
 */
const RunPanel = observer(() => {
    const store = useStore();
    if (!store) return null;
    return <RunPanelContent />;
});

export default RunPanel;
