import './cosmic-layer.scss';

const COSMIC_STAR_COUNT = 58;

const cosmic_stars = Array.from({ length: COSMIC_STAR_COUNT }, (_, index) => {
    const progress = index / (COSMIC_STAR_COUNT - 1);
    const arch = Math.sin(progress * Math.PI);
    const texture_offset = (((index * 17) % 9) - 4) * 0.58;

    return {
        left: 3 + progress * 94,
        top: 28 - arch * 20 + texture_offset,
        size: 0.8 + ((index * 7) % 5) * 0.28,
        opacity: 0.19 + ((index * 11) % 6) * 0.045,
        delay: -((index * 13) % 57) / 10,
        duration: 4.6 + ((index * 19) % 28) / 10,
        warm: index % 13 === 0 || index % 17 === 0,
    };
});

/**
 * A restrained, animated star canopy for the landing hero.
 *
 * It deliberately contains no copy or branding: the existing MaziwaTrader
 * content remains the only message on the page. The positions are generated
 * deterministically so the arc never jumps between renders, while varied
 * twinkle timings keep it alive without creating a second animation engine.
 */
const CosmicLayer = () => (
    <div className='mw-cosmos' aria-hidden='true'>
        <span className='mw-cosmos__haze' />
        <span className='mw-cosmos__arc' />
        <span className='mw-cosmos__north-star' />
        <span className='mw-cosmos__meteor mw-cosmos__meteor--left' />
        <span className='mw-cosmos__meteor mw-cosmos__meteor--right' />

        {cosmic_stars.map((star, index) => (
            <span
                key={index}
                className={`mw-cosmos__star${star.warm ? ' mw-cosmos__star--warm' : ''}`}
                style={{
                    left: `${star.left}%`,
                    top: `${star.top}%`,
                    width: `${star.size}px`,
                    height: `${star.size}px`,
                    opacity: star.opacity,
                    animationDelay: `${star.delay}s`,
                    animationDuration: `${star.duration}s`,
                }}
            />
        ))}
    </div>
);

export default CosmicLayer;
