import React from 'react';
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

const MOBILE_WORKSPACE_QUERY = '(max-width: 768px)';
const MOBILE_WORKSPACE_MIN_SCALE = 0.42;
const MOBILE_WORKSPACE_MAX_SCALE = 0.5;
const MOBILE_IMPORT_SETTLE_MS = 140;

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
    const mobile_fit_timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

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
        if (
            is_workspace_route &&
            active_tab === DBOT_TABS.BOT_BUILDER &&
            isDesktop &&
            !is_preview_on_popup &&
            !active_tour
        ) {
            toggleDrawer(true);
        }
    }, [active_tab, active_tour, isDesktop, is_preview_on_popup, is_workspace_route, toggleDrawer]);

    React.useEffect(() => {
        if (!is_workspace_route || active_tab !== DBOT_TABS.BOT_BUILDER || !isDesktop || is_preview_on_popup)
            return undefined;

        const workspace_element = el_ref.current;
        const content = workspace_element?.closest<HTMLElement>('.main-body');
        const layout = workspace_element?.closest<HTMLElement>('.layout');
        if (!workspace_element || !content || !layout) return undefined;

        const resizeWorkspace = () => {
            layout.style.setProperty('--mw-builder-content-top', `${content.getBoundingClientRect().top}px`);
            if (window.Blockly?.derivWorkspace) blockly_store.setContainerSize();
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

    /**
     * Imported bots used to reopen on phones at the previous large workspace
     * scale, which hid the shell navigation and showed only one oversized block
     * column. Settle the finished Blockly layout first, then use a compact but
     * still readable scale and return the view to the beginning of the bot.
     * Desktop zoom and user interaction are untouched.
     */
    const fitMobileWorkspace = React.useCallback(() => {
        if (
            isDesktop ||
            !is_workspace_route ||
            active_tab !== DBOT_TABS.BOT_BUILDER ||
            is_preview_on_popup ||
            !window.matchMedia(MOBILE_WORKSPACE_QUERY).matches
        ) {
            return;
        }

        const workspace = window.Blockly?.derivWorkspace as any;
        if (!workspace) return;

        if (mobile_fit_timer.current) clearTimeout(mobile_fit_timer.current);
        mobile_fit_timer.current = setTimeout(() => {
            requestAnimationFrame(() => {
                window.Blockly?.svgResize?.(workspace);

                // Let Blockly inspect the newly loaded bot, then clamp the
                // result so a large strategy is not made unreadably tiny.
                workspace.zoomToFit?.();
                const fitted_scale = Number(workspace.scale) || MOBILE_WORKSPACE_MAX_SCALE;
                const target_scale = Math.min(
                    MOBILE_WORKSPACE_MAX_SCALE,
                    Math.max(MOBILE_WORKSPACE_MIN_SCALE, fitted_scale)
                );

                if (typeof workspace.setScale === 'function') {
                    workspace.setScale(target_scale);
                } else if (typeof workspace.zoomCenter === 'function') {
                    let attempts = 0;
                    while (Number(workspace.scale) > target_scale + 0.015 && attempts < 8) {
                        workspace.zoomCenter(-1);
                        attempts += 1;
                    }
                }

                window.Blockly?.svgResize?.(workspace);
                blockly_store.setContainerSize();

                // cleanUp() lays imported root blocks from the workspace
                // origin. Returning there matches the compact first-column
                // view in the approved phone reference while retaining normal
                // horizontal and vertical panning.
                requestAnimationFrame(() => workspace.scrollbar?.set(0, 0));
            });
        }, 70);
    }, [active_tab, blockly_store, isDesktop, is_preview_on_popup, is_workspace_route]);

    React.useEffect(() => {
        if (
            isDesktop ||
            is_loading ||
            !is_workspace_route ||
            active_tab !== DBOT_TABS.BOT_BUILDER ||
            is_preview_on_popup
        ) {
            return undefined;
        }

        const workspace = window.Blockly?.derivWorkspace;
        if (!workspace) return undefined;

        // Also runs when returning to Bot Builder with an already loaded bot.
        fitMobileWorkspace();

        let created_blocks = 0;
        let create_burst_timer: ReturnType<typeof setTimeout> | null = null;
        const handleWorkspaceLoad = (event: any) => {
            const type = String(event?.type ?? '');

            if (type === 'finished_loading') {
                fitMobileWorkspace();
                return;
            }

            // Some Blockly import paths emit a burst of create events instead
            // of FINISHED_LOADING. A normal single block addition must never
            // reset the user's zoom, so only a multi-block import triggers it.
            if (type === 'create') {
                created_blocks += Array.isArray(event?.ids) ? event.ids.length : 1;
                if (create_burst_timer) clearTimeout(create_burst_timer);
                create_burst_timer = setTimeout(() => {
                    if (created_blocks >= 3) fitMobileWorkspace();
                    created_blocks = 0;
                }, MOBILE_IMPORT_SETTLE_MS);
            }
        };

        workspace.addChangeListener(handleWorkspaceLoad);
        return () => {
            workspace.removeChangeListener(handleWorkspaceLoad);
            if (create_burst_timer) clearTimeout(create_burst_timer);
            if (mobile_fit_timer.current) clearTimeout(mobile_fit_timer.current);
        };
    }, [
        active_tab,
        fitMobileWorkspace,
        isDesktop,
        is_loading,
        is_preview_on_popup,
        is_workspace_route,
    ]);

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
