import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import WelcomePanel from '../index';

const STORAGE_KEY = 'mw_welcome_last_seen';
const DAY = 24 * 60 * 60 * 1000;

let mock_account_id: string | undefined = 'CR111';
let mock_logged_in = true;
let mock_oauth_authenticated = false;
let mock_oauth_id = '';
let mock_tab = 0;
let mock_pathname = '/';
const mockSetActiveTab = jest.fn();

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({
        client: { loginid: mock_account_id, is_logged_in: mock_logged_in },
        dashboard: { active_tab: mock_tab, setActiveTab: mockSetActiveTab },
        oauth_session: { is_authenticated: mock_oauth_authenticated, account_id: mock_oauth_id },
    }),
}));
jest.mock('react-router-dom', () => ({
    useLocation: () => ({ pathname: mock_pathname }),
}));
jest.mock('@deriv-com/translations', () => ({
    useTranslations: () => ({ localize: (s: string) => s }),
    Localize: ({ i18n_default_text }: { i18n_default_text: string }) => <span>{i18n_default_text}</span>,
}));
jest.mock('@/constants/bot-contents', () => ({ DBOT_TABS: { DASHBOARD: 0, TUTORIAL: 3 } }));

const shown = () => screen.queryByText('Welcome to MaziwaTrader!') !== null;
const visitAt = (now: number, account_id: string | undefined) => {
    mock_account_id = account_id;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    render(<WelcomePanel />);
    const result = shown();
    cleanup();
    return result;
};
const readStore = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');

describe('First-login WelcomePanel', () => {
    const t0 = Date.parse('2026-01-01T09:00:00Z');
    beforeEach(() => {
        localStorage.clear();
        mock_account_id = 'CR111';
        mock_logged_in = true;
        mock_oauth_authenticated = false;
        mock_oauth_id = '';
        mock_tab = 0;
        mock_pathname = '/';
        mockSetActiveTab.mockClear();
    });
    afterEach(() => { jest.restoreAllMocks(); });

    it('shows on first login and records the visit without needing dismissal', () => {
        expect(visitAt(t0, 'CR111')).toBe(true);
        expect(readStore().CR111).toBe(t0);
    });
    it('never repeats for a recorded account, even after a long absence', () => {
        expect(visitAt(t0, 'CR111')).toBe(true);
        for (const days of [0, 1, 4, 21, 365]) {
            expect(visitAt(t0 + days * DAY, 'CR111')).toBe(false);
        }
        expect(readStore().CR111).toBe(t0);
    });
    it('honors an existing last-visit record from the previous welcome policy', () => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ CR111: t0 }));
        expect(visitAt(t0 + 90 * DAY, 'CR111')).toBe(false);
    });
    it('greets an unseen account without repeating for the first', () => {
        expect(visitAt(t0, 'CR111')).toBe(true);
        expect(visitAt(t0, 'CR222')).toBe(true);
        expect(visitAt(t0, 'CR111')).toBe(false);
    });
    it('does not greet or record a logged-out user with a stale account id', () => {
        mock_logged_in = false;
        expect(visitAt(t0, 'CR111')).toBe(false);
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    });
    it('waits for an authenticated OAuth account to become available', () => {
        mock_logged_in = false;
        mock_oauth_authenticated = true;
        const { rerender } = render(<WelcomePanel />);
        expect(shown()).toBe(false);
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
        mock_oauth_id = 'DOT123';
        rerender(<WelcomePanel />);
        expect(shown()).toBe(true);
        expect(readStore().DOT123).toBeDefined();
    });
    it('only records a visible dashboard visit, and does not reopen on tab return', () => {
        mock_tab = 1;
        const { rerender } = render(<WelcomePanel />);
        expect(shown()).toBe(false);
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
        mock_tab = 0;
        rerender(<WelcomePanel />);
        expect(shown()).toBe(true);
        mock_tab = 1;
        rerender(<WelcomePanel />);
        mock_tab = 0;
        rerender(<WelcomePanel />);
        expect(shown()).toBe(false);
    });
    it('does not consume a visit on another route', () => {
        mock_pathname = '/cashier';
        const { rerender } = render(<WelcomePanel />);
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
        mock_pathname = '/';
        rerender(<WelcomePanel />);
        expect(shown()).toBe(true);
    });
    it('can be closed and stays closed on reload', () => {
        render(<WelcomePanel />);
        fireEvent.click(screen.getByRole('button', { name: 'Close welcome message' }));
        expect(shown()).toBe(false);
        cleanup();
        expect(visitAt(t0 + DAY, 'CR111')).toBe(false);
    });
    it('retains the link to the existing tutorials', () => {
        render(<WelcomePanel />);
        fireEvent.click(screen.getByRole('button', { name: 'MaziwaTrader - your automated trading partner' }));
        expect(mockSetActiveTab).toHaveBeenCalledWith(3);
        expect(shown()).toBe(false);
    });
    it('survives blocked storage and does not reopen on tab return in the same mount', () => {
        jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        const { rerender } = render(<WelcomePanel />);
        expect(shown()).toBe(true);
        mock_tab = 1;
        rerender(<WelcomePanel />);
        mock_tab = 0;
        rerender(<WelcomePanel />);
        expect(shown()).toBe(false);
    });
});
