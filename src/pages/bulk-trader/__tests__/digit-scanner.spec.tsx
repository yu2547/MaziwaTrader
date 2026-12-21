import { act, fireEvent, render, screen } from '@testing-library/react';
import DigitScanner from '../digit-scanner';

const history = (digit: number) => ({
    prices: Array<number>(1000).fill(100 + digit / 100),
    times: Array.from({ length: 1000 }, (_, i) => Math.floor(Date.now() / 1000) - 999 + i),
    pip_size: 2,
});

const openScanner = (kind: 'demo' | 'real') => {
    const getTickHistory = jest.fn().mockResolvedValue(history(9));
    const onSelect = jest.fn();
    render(
        <DigitScanner
            account={{ kind, id: 'test-account', currency: 'USD' }}
            feed={{ getTickHistory }}
            symbols={[{
                underlying_symbol: 'R_100',
                underlying_symbol_name: 'Volatility 100 Index',
                exchange_is_open: 1,
                is_trading_suspended: 0,
                pip_size: 0.01,
                market: 'synthetic_index',
                submarket: '',
                subgroup: '',
            }]}
            connected
            initialStake='0.50'
            initialCount='3'
            duration={2}
            onClose={jest.fn()}
            onSelect={onSelect}
        />
    );
    return { getTickHistory, onSelect };
};

const button = (name: RegExp) => screen.getByRole('button', { name });
const click = (name: RegExp) => fireEvent.click(button(name));

describe('Bulk Trader immediate scanner entry', () => {
    beforeAll(() => {
        // jsdom does not implement native modal dialogs.
        HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        HTMLDialogElement.prototype.close = function () { this.open = false; };
    });
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    it('hands off one demo batch without waiting for an animation or manual review', async () => {
        const { getTickHistory, onSelect } = openScanner('demo');
        expect(getTickHistory).not.toHaveBeenCalled();
        await act(async () => { click(/Scan & trade · demo/); });
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith(
            expect.objectContaining({ symbol: 'R_100', contract_type: 'DIGITOVER', barrier: 2 }), 0.5, 3, true
        );
        expect(screen.queryByText(/Result expired/)).toBeNull();
    });

    it('requires a new real-account confirmation for every automatic scan', async () => {
        const { getTickHistory, onSelect } = openScanner('real');
        click(/Scan & trade · real/);
        expect(screen.getByText(/Real account · test-account/)).toBeInTheDocument();
        expect(screen.getByText(/3 trades × 0.50 USD · 2 ticks · 1.50 USD total/)).toBeInTheDocument();
        expect(button(/Confirm & scan/)).toBeDisabled();
        click(/Cancel/);
        expect(getTickHistory).not.toHaveBeenCalled();

        getTickHistory.mockRejectedValueOnce(new Error('Feed unavailable'));
        click(/Scan & trade · real/);
        act(() => { jest.advanceTimersByTime(800); });
        await act(async () => { click(/Confirm & scan/); });
        expect(onSelect).not.toHaveBeenCalled();
        click(/Scan & trade · real/);
        expect(getTickHistory).toHaveBeenCalledTimes(1);
        expect(button(/Confirm & scan/)).toBeDisabled();
        getTickHistory.mockResolvedValueOnce(history(1));
        act(() => { jest.advanceTimersByTime(800); });
        await act(async () => { click(/Confirm & scan/); });
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith(
            expect.objectContaining({ symbol: 'R_100', contract_type: 'DIGITUNDER', barrier: 8 }), 0.5, 3, true
        );
    });

    it('ignores a late match after Stop and consumes the previous approval', async () => {
        const { getTickHistory, onSelect } = openScanner('real');
        let reply!: (data: ReturnType<typeof history>) => void;
        getTickHistory.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
        click(/Scan & trade · real/);
        act(() => { jest.advanceTimersByTime(800); });
        click(/Confirm & scan/);
        click(/Stop scanner/);
        await act(async () => { reply(history(8)); });
        expect(onSelect).not.toHaveBeenCalled();
        click(/Scan & trade · real/);
        expect(button(/Confirm & scan/)).toBeDisabled();
        expect(getTickHistory).toHaveBeenCalledTimes(1);
    });

    it('keeps optional review separate from automatic entry and expires stale picks', async () => {
        const { onSelect } = openScanner('demo');
        await act(async () => { click(/Scan only/); });
        expect(button(/Place 3 trades/)).toBeDisabled();
        act(() => { jest.advanceTimersByTime(30000); });
        expect(screen.getByText(/Result expired/)).toBeInTheDocument();
        expect(onSelect).not.toHaveBeenCalled();
    });
});
