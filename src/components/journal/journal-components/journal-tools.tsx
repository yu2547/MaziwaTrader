import React from 'react';
import { CSSTransition } from 'react-transition-group';
import Download from '@/components/download';
import Button from '@/components/shared_ui/button';
import {
    getSignalSniperTimingCsv,
    getSignalSniperTimingSnapshot,
    subscribeSignalSniperTiming,
} from '@/external/bot-skeleton/services/tradeEngine/utils/run-timing';
import Text from '@/components/shared_ui/text';
import { LabelPairedBarsFilterCaptionFillIcon } from '@deriv/quill-icons/LabelPaired';
import { Localize } from '@deriv-com/translations';
import { TJournalToolsProps } from '../journal.types';
import FilterDialog from './filter-dialog';

const JournalTools = ({
    checked_filters,
    filters,
    filterMessage,
    is_filter_dialog_visible,
    toggleFilterDialog,
}: TJournalToolsProps) => {
    const toggle_ref = React.useRef<HTMLDivElement>(null);
    const timing = React.useSyncExternalStore(subscribeSignalSniperTiming, getSignalSniperTimingSnapshot);
    const downloadTiming = () => {
        const url = URL.createObjectURL(new Blob([getSignalSniperTimingCsv()], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'SignalSniper-timing-' + new Date().toISOString().replace(/[:.]/g, '-') + '.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    return (
        <>
            <div className='journal-tools__container'>
                <Download tab='journal' />
                {(timing.recording || timing.rows > 0) && (
                    <Button
                        id='signal-sniper-timing-download'
                        className='download__button'
                        disabled={timing.recording || timing.rows === 0}
                        onClick={downloadTiming}
                        secondary
                    >
                        {timing.recording ? 'Recording timing' : 'Timing CSV'}
                    </Button>
                )}
                <div ref={toggle_ref} className='journal-tools__container-filter' onClick={toggleFilterDialog}>
                    <Text size='xs' className='journal-tools__container-filter--label'>
                        <Localize i18n_default_text='Filters' />
                    </Text>
                    <LabelPairedBarsFilterCaptionFillIcon height='16px' width='16px' fill='var(--text-general)' />
                </div>
            </div>
            <CSSTransition
                in={is_filter_dialog_visible}
                classNames={{
                    enter: 'filter-dialog--enter',
                    enterDone: 'filter-dialog--enter-done',
                    exit: 'filter-dialog--exit',
                }}
                timeout={150}
                unmountOnExit
            >
                <FilterDialog
                    toggle_ref={toggle_ref}
                    checked_filters={checked_filters}
                    filters={filters}
                    filterMessage={filterMessage}
                    is_filter_dialog_visible={is_filter_dialog_visible}
                    toggleFilterDialog={toggleFilterDialog}
                />
            </CSSTransition>
        </>
    );
};

export default JournalTools;
