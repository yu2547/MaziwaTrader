import { useEffect, useRef, useState } from 'react';
import { useTranslations } from '@deriv-com/translations';
import {
    AiAnalysisIcon,
    BulkTraderIcon,
    LiveChartsIcon,
    ReportsIcon,
    RiskCalculatorIcon,
    TradingBotsIcon,
} from './feature-icons';
import './features-section.scss';

// The existing feature cards form a single gently moving, seamless rail.
// Native horizontal scrolling remains available when the motion is paused.
const FeaturesSection = () => {
    const { localize } = useTranslations();
    const rail_ref = useRef<HTMLDivElement>(null);
    const group_ref = useRef<HTMLDivElement>(null);
    const [is_paused, setIsPaused] = useState(false);

    useEffect(() => {
        const rail = rail_ref.current;
        const group = group_ref.current;
        if (!rail || !group || is_paused) return undefined;

        const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
        const can_hover = window.matchMedia('(hover: hover)');
        let frame = 0;
        let last_time = 0;
        let remainder = 0;
        let pointer_down = false;
        let interaction_until = 0;
        let loop_width = group.offsetWidth;

        const measure = () => { loop_width = group.offsetWidth; };
        const onPointerDown = () => { pointer_down = true; };
        const onPointerUp = () => {
            if (!pointer_down) return;
            pointer_down = false;
            interaction_until = performance.now() + 1800;
        };
        const onWheel = () => { interaction_until = performance.now() + 1800; };
        const step = (now: number) => {
            const dt = last_time ? Math.min(now - last_time, 64) : 0;
            last_time = now;
            const interacting = pointer_down || now < interaction_until ||
                (can_hover.matches && rail.matches(':hover')) || rail.matches(':focus-within');
            if (!interacting && !preference.matches && loop_width > rail.clientWidth) {
                remainder += dt * 0.028;
                const pixels = Math.floor(remainder);
                remainder -= pixels;
                if (pixels > 0) rail.scrollLeft = (rail.scrollLeft + pixels) % loop_width;
            } else {
                remainder = 0;
            }
            if (!preference.matches) frame = requestAnimationFrame(step);
        };
        const syncMotion = () => {
            cancelAnimationFrame(frame);
            last_time = 0;
            remainder = 0;
            if (preference.matches) {
                if (loop_width > 0 && rail.scrollLeft >= loop_width) rail.scrollLeft %= loop_width;
            } else {
                frame = requestAnimationFrame(step);
            }
        };
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
        observer?.observe(group);
        window.addEventListener('resize', measure);
        rail.addEventListener('pointerdown', onPointerDown);
        rail.addEventListener('wheel', onWheel, { passive: true });
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);
        preference.addEventListener('change', syncMotion);
        syncMotion();
        return () => {
            cancelAnimationFrame(frame);
            observer?.disconnect();
            window.removeEventListener('resize', measure);
            rail.removeEventListener('pointerdown', onPointerDown);
            rail.removeEventListener('wheel', onWheel);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
            preference.removeEventListener('change', syncMotion);
        };
    }, [is_paused]);

    const features = [
        {
            Icon: AiAnalysisIcon,
            title: localize('AI Analysis'),
            desc: localize('Spot trends and signals with AI-assisted market reads.'),
        },
        {
            Icon: BulkTraderIcon,
            title: localize('Bulk Trader'),
            desc: localize('Manage and execute multiple positions in one flow.'),
        },
        {
            Icon: LiveChartsIcon,
            title: localize('Live Charts'),
            desc: localize('Professional-grade charting with real-time data.'),
        },
        {
            Icon: TradingBotsIcon,
            title: localize('Trading Bots'),
            desc: localize('Automate strategies with configurable trading bots.'),
        },
        {
            Icon: RiskCalculatorIcon,
            title: localize('Risk Calculator'),
            desc: localize('Size positions confidently with built-in risk tools.'),
        },
        {
            Icon: ReportsIcon,
            title: localize('Reports'),
            desc: localize('Track performance with clear, actionable reports.'),
        },
    ];

    return (
        <section className='mw-features' id='features'>
            <div className='mw-landing__shell mw-features__heading'>
                <h2 className='mw-features__title'>{localize('Everything you need to trade with an edge')}</h2>
                <button
                    type='button'
                    className='mw-features__motion-control'
                    onClick={() => setIsPaused(value => !value)}
                    aria-label={is_paused ? localize('Resume feature motion') : localize('Pause feature motion')}
                >
                    {is_paused ? localize('Resume') : localize('Pause')}
                </button>
            </div>

            <div ref={rail_ref} className='mw-features__rail' tabIndex={0} role='group' aria-label={localize('Features')}>
                <div className='mw-features__track'>
                    {[false, true].map(is_copy => (
                        <div
                            key={String(is_copy)}
                            ref={is_copy ? undefined : group_ref}
                            className={`mw-features__group${is_copy ? ' mw-features__group--copy' : ''}`}
                            aria-hidden={is_copy || undefined}
                        >
                            {features.map(({ Icon, title, desc }) => (
                                <article className='mw-features__card' key={title} dir='auto'>
                                    <span className='mw-features__icon'>
                                        <Icon className='mw-features__icon-svg' />
                                    </span>
                                    <h3 className='mw-features__card-title'>{title}</h3>
                                    <p className='mw-features__card-desc'>{desc}</p>
                                </article>
                            ))}
                        </div>
                    ))}
                </div>
            </div>
        </section>
    );
};

export default FeaturesSection;
