import { type ReactNode, useEffect, useId, useRef } from 'react';

const paths = {
    pin: 'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0ZM14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
    settings: 'm10 2-.6 2.4-2 .9-2.2-1.1-2.3 3.9 1.8 1.7v4.4l-1.8 1.7 2.3 3.9L7.4 18.7l2 .9L10 22h4l.6-2.4 2-.9 2.2 1.1 2.3-3.9-1.8-1.7V9.8l1.8-1.7-2.3-3.9-2.2 1.1-2-.9L14 2z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
    download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    upload: 'M12 15V3M7 8l5-5 5 5M4 15v5h16v-5',
    cross: 'M6 6l12 12M18 6 6 18',
    plus: 'M5 12h14M12 5v14',
    start: 'M6 4v16l13-8z',
    stop: 'M5 5h14v14H5z',
};

export const Icon = ({ name }: { name: keyof typeof paths }) => (
    <svg viewBox='0 0 24 24' width='15' height='15' stroke='currentColor' strokeWidth='1.7'
        fill={name === 'start' || name === 'stop' ? 'currentColor' : 'none'}
        strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
        <path d={paths[name]} />
    </svg>
);

export function NumberBox({ label, min, max, step = 1, value, change, disabled }: {
    label: string; min: number; max?: number; step?: number; value: number;
    change: (value: number) => void; disabled?: boolean;
}) {
    return (
        <input type='number' aria-label={label} inputMode={step === 1 ? 'numeric' : 'decimal'}
            value={Number.isFinite(value) ? value : ''} required disabled={disabled}
            min={min} max={max} step={step} onChange={e => change(e.target.valueAsNumber)} />
    );
}

export function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const id = useId();
    useEffect(() => {
        const node = dialog.current;
        node?.showModal();
        return () => node?.close();
    }, []);
    return (
        <dialog className='at-dialog' ref={dialog} aria-labelledby={id}
            onCancel={e => { e.preventDefault(); close(); }}>
            <div className='at-dialog-head'>
                <h2 id={id}>{title}</h2>
                <button type='button' className='at-icon' aria-label='Close' onClick={close}><Icon name='cross' /></button>
            </div>
            {children}
        </dialog>
    );
}
