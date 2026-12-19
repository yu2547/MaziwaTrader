import React from 'react';
import type { BlockSvg, WorkspaceSvg } from 'blockly';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { notification_message } from '@/components/bot-notification/bot-notification-utils';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import { TBlocklyEvents } from 'Types';
import LoadModal from '../../components/load-modal';
import SaveModal from '../dashboard/bot-list/save-modal';
import BotBuilderTourHandler from '../tutorials/dbot-tours/bot-builder-tour';
import QuickStrategy1 from './quick-strategy';
import WorkspaceWrapper from './workspace-wrapper';

const BotBuilder = observer(() => {
    const { dashboard, app, run_panel, toolbar, quick_strategy, blockly_store } = useStore();
    const { active_tab, active_tour, is_preview_on_popup } = dashboard;
    const { is_open } = quick_strategy;
    const { is_running, toggleDrawer } = run_panel;
    const { is_loading } = blockly_store;
    const is_blockly_listener_registered = React.useRef(false);
    const is_blockly_delete_listener_registered = React.useRef(false);
    const { isDesktop } = useDevice();
    const is_workspace_route = useLocation().pathname === '/';
    const { onMount, onUnmount } = app;
    const el_ref = React.useRef<HTMLDivElement | null>(null);
    const framed_trade = React.useRef<BlockSvg | null>(null);

    // TODO: fix
    // const isMounted = useIsMounted();
    // const { data: remote_config_data } = useRemoteConfig(isMounted());
    let deleted_block_id: null | string = null;

    React.useEffect(() => {
        onMount();
        return () => onUnmount();
    }, [onMount, onUnmount]);

    // Show the desktop results column when entering the editor. The drawer
    // state is not a dependency, so it can still be collapsed by the user.
    React.useEffect(() => {
        if (is_workspace_route && active_tab === DBOT_TABS.BOT_BUILDER && isDesktop && !is_preview_on_popup && !active_tour) {
            toggleDrawer(true);
        }
    }, [active_tab, active_tour, isDesktop, is_preview_on_popup, is_workspace_route, toggleDrawer]);

    React.useLayoutEffect(() => {
        if (!is_workspace_route || active_tab !== DBOT_TABS.BOT_BUILDER || is_preview_on_popup)
            return undefined;

        const workspace_element = el_ref.current;
        const content = workspace_element?.closest<HTMLElement>('.main-body');
        const layout = workspace_element?.closest<HTMLElement>('.layout');
        if (!workspace_element || !content || !layout) return undefined;

        const phone = window.matchMedia('(max-width: 768px)');
        if (!isDesktop && phone.matches && !is_loading) {
            const navigation = layout.querySelector<HTMLElement>('.shell-nav__scroller');
            if (navigation) navigation.scrollLeft = 0;
        }

        const resizeWorkspace = () => {
            if (isDesktop) {
                layout.style.setProperty('--mw-builder-content-top', `${content.getBoundingClientRect().top}px`);
            } else if (!phone.matches || is_loading) {
                return;
            }

            const workspace: WorkspaceSvg | undefined = window.Blockly?.derivWorkspace;
            if (!workspace) return;
            blockly_store.setContainerSize();
            if (isDesktop) return;

            // Imports replace the block even when the same XML is opened twice.
            // Subsequent resizes and tab switches must preserve manual zoom and pan.
            const trade = workspace.getTopBlocks(false).find(block => block.type === 'trade_definition');
            if (!trade || trade === framed_trade.current) return;
            const { viewWidth, viewHeight } = workspace.getMetrics();
            const { width } = trade.getHeightWidth();
            if (!viewWidth || !viewHeight || !width) return;

            // Show the first column with a glimpse of the next. Limit zoom-out
            // for strategies containing very wide expressions.
            workspace.setScale(Math.max(0.45, Math.min(0.6, (viewWidth * 0.8) / width)));
            const { x, y } = trade.getRelativeToSurfaceXY();
            const start = workspace.RTL ? viewWidth - 8 : 8;
            workspace.scroll(start - x * workspace.scale, 6 - y * workspace.scale);
            framed_trade.current = trade;
        };
        const resize_observer = new ResizeObserver(resizeWorkspace);
        resize_observer.observe(content);
        resize_observer.observe(workspace_element);
        resizeWorkspace();

        return () => {
            resize_observer.disconnect();
            layout.style.removeProperty('--mw-builder-content-top');
        };
    }, [active_tab, blockly_store, isDesktop, is_loading, is_preview_on_popup, is_workspace_route]);

    React.useEffect(() => {
        const workspace = window.Blockly?.derivWorkspace;
        if (workspace && is_running && !is_blockly_listener_registered.current) {
            is_blockly_listener_registered.current = true;
            workspace.addChangeListener(handleBlockChangeOnBotRun);
        } else {
            removeBlockChangeListener();
        }

        return () => {
            if (workspace && is_blockly_listener_registered.current) {
                removeBlockChangeListener();
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_running]);

    const handleBlockChangeOnBotRun = (e: Event) => {
        const { is_reset_button_clicked } = toolbar;
        if (e.type !== 'selected' && !is_reset_button_clicked) {
            botNotification(notification_message().workspace_change);
            removeBlockChangeListener();
        } else if (is_reset_button_clicked) {
            removeBlockChangeListener();
        }
    };

    const removeBlockChangeListener = () => {
        is_blockly_listener_registered.current = false;
        window.Blockly?.derivWorkspace?.removeChangeListener(handleBlockChangeOnBotRun);
    };
    React.useEffect(() => {
        const workspace = window.Blockly?.derivWorkspace;
        if (workspace && !is_blockly_delete_listener_registered.current) {
            is_blockly_delete_listener_registered.current = true;
            workspace.addChangeListener(handleBlockDelete);
        }

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_loading]);

    const handleBlockDelete = (e: TBlocklyEvents) => {
        const { is_reset_button_clicked, setResetButtonState } = toolbar;
        if (e.type === 'undo') {
            deleted_block_id = null;
            return;
        }
        if (e.type === 'delete' && !is_reset_button_clicked) {
            deleted_block_id = e.blockId;
        }
        if (e.type === 'selected' && deleted_block_id === e.oldElementId) {
            handleBlockDeleteNotification();
            deleted_block_id = null;
        }
        if (
            e.type === 'change' &&
            e.name === 'AMOUNT_LIMITS' &&
            e.newValue === '(min: 0.35 - max: 50000)' &&
            is_reset_button_clicked
        ) {
            setResetButtonState(false);
        }
    };

    const handleBlockDeleteNotification = () => {
        botNotification(notification_message().block_delete, {
            label: localize('Undo'),
            onClick: closeToast => {
                window.Blockly.derivWorkspace.undo();
                closeToast?.();
            },
        });
    };

    return (
        <>
            <div
                className={classNames('bot-builder', {
                    'bot-builder--active': is_workspace_route && active_tab === 1 && !is_preview_on_popup,
                    'bot-builder--inactive': is_preview_on_popup,
                    'bot-builder--tour-active': active_tour,
                })}
            >
                <div id='scratch_div' ref={el_ref}>
                    <WorkspaceWrapper />
                </div>
            </div>
            {is_workspace_route && active_tab === 1 && <BotBuilderTourHandler is_mobile={!isDesktop} />}
            {/* removed this outside from toolbar becuase it needs to loaded seperately without dependency */}
            <LoadModal />
            <SaveModal />
            {is_open && <QuickStrategy1 />}
        </>
    );
});

export default BotBuilder;
