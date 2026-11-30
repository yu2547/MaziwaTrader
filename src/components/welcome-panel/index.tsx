import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import { Localize, useTranslations } from '@deriv-com/translations';
import './welcome-panel.scss';

/**
 * Show the guide only on the first authenticated, visible Dashboard visit
 * per trading account in this browser. Reuse the legacy last-visit key so
 * existing users are not greeted again just because this policy changed.
 */
const STORAGE_KEY = 'mw_welcome_last_seen';

type TVisitMap = Record<string, number>;

const readVisits = (): TVisitMap => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as TVisitMap) : {};
    } catch {
        return {};
    }
};

const recordFirstVisit = (account_id: string) => {
    const visits = readVisits();
    const previous = visits[account_id];
    if (typeof previous === 'number' && Number.isFinite(previous)) return false;

    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...visits, [account_id]: Date.now() }));
    } catch {
        // Keep the guide usable if storage is disabled; only this mount
        // can remember that it has already shown the guide in that case.
    }
    return true;
};

const FAQ_TITLES = [
    'What is MaziwaTrader?',
    'Where do I find the blocks I need?',
    'How do I remove blocks from the workspace?',
];

const WelcomePanel = observer(() => {
    const { client, dashboard, oauth_session } = useStore() ?? {};
    const { localize } = useTranslations();
    const { pathname } = useLocation();
    const [open_account, setOpenAccount] = useState<string | null>(null);
    // Dashboard is kept mounted while users switch tabs. Do not consume
    // the first visit while it is hidden, or reopen the guide on tab return.
    const decided = useRef(new Set<string>());
    const active = pathname === '/' && dashboard?.active_tab === DBOT_TABS.DASHBOARD;
    const account_id = oauth_session?.is_authenticated
        ? oauth_session.account_id
        : client?.is_logged_in && !client.is_logging_out
          ? client.loginid
          : '';

    useEffect(() => {
        if (!active || !account_id) {
            setOpenAccount(null);
            return;
        }
        if (decided.current.has(account_id)) {
            setOpenAccount(current => (current === account_id ? current : null));
            return;
        }
        decided.current.add(account_id);
        setOpenAccount(recordFirstVisit(account_id) ? account_id : null);
    }, [active, account_id]);

    if (!active || !account_id || open_account !== account_id) return null;

    const dismiss = () => setOpenAccount(null);

    const openTutorials = () => {
        dashboard?.setActiveTab(DBOT_TABS.TUTORIAL);
        dismiss();
    };

    return (
        <section className='mw-welcome' role='region' aria-label={localize('Welcome')}>
            <button
                type='button'
                className='mw-welcome__close'
                onClick={dismiss}
                aria-label={localize('Close welcome message')}
            >
                ✕
            </button>

            <h2 className='mw-welcome__title'>
                <Localize i18n_default_text='Welcome to MaziwaTrader!' />
            </h2>

            <p className='mw-welcome__lead'>
                <Localize i18n_default_text="Ready to automate your trading strategy without writing any code? You've come to the right place." />
            </p>
            <p className='mw-welcome__lead'>
                <Localize i18n_default_text='Check out these guides and FAQs to learn more about building your bot:' />
            </p>

            <h3 className='mw-welcome__heading'>
                <Localize i18n_default_text='Guide' />
            </h3>
            <button type='button' className='mw-welcome__link' onClick={openTutorials}>
                <Localize i18n_default_text='MaziwaTrader - your automated trading partner' />
            </button>

            <h3 className='mw-welcome__heading'>
                <Localize i18n_default_text='FAQs' />
            </h3>
            <ul className='mw-welcome__list'>
                {FAQ_TITLES.map(title => (
                    <li key={title}>
                        <button type='button' className='mw-welcome__link' onClick={openTutorials}>
                            {title}
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
});

export default WelcomePanel;
