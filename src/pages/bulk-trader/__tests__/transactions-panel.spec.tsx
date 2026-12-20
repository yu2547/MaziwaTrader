import { fireEvent, render, screen } from '@testing-library/react';
import BulkTraderPage from '../index';

const mockOpenTransactions = jest.fn();
const mockPlaceTrades = jest.fn();

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({
        client: { is_logged_in: true, is_virtual: true },
        run_panel: { openTransactions: mockOpenTransactions },
    }),
}));
jest.mock('@/hooks/usePublicMarketFeed', () => () => ({ isConnected: false }));
jest.mock('../use-manual-trade', () => () => ({ placeTrades: mockPlaceTrades }));
jest.mock('../use-scanner-batch', () => ({ useScannerBatch: () => ({ waiting: false }) }));
jest.mock('../digit-scanner', () => () => null);
jest.mock('../../analysis-tool/trading-configuration', () => () => null);

describe('Bulk Trader Transactions panel', () => {
    it('keeps the scanner accessible when no purchase is confirmed', async () => {
        mockPlaceTrades.mockResolvedValueOnce(0);
        render(<BulkTraderPage />);
        expect(screen.getByRole('button', { name: 'AI Scanner' })).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: /Over 2/ }));
        await screen.findByText(/No contracts confirmed/);
        expect(mockOpenTransactions).not.toHaveBeenCalled();
    });

    it('opens only on the first confirmed contract of a batch', async () => {
        mockPlaceTrades.mockImplementationOnce(async (_, __, confirm: (id: number) => void) => {
            expect(mockOpenTransactions).not.toHaveBeenCalled();
            confirm(101);
            expect(mockOpenTransactions).toHaveBeenCalledTimes(1);
            confirm(102);
            return 2;
        });
        render(<BulkTraderPage />);
        fireEvent.change(screen.getByLabelText('No. of bulk trades'), { target: { value: '3' } });
        fireEvent.click(screen.getByRole('button', { name: /Over 2/ }));
        await screen.findByText(/Placed 2 OVER/);
        expect(mockOpenTransactions).toHaveBeenCalledTimes(1);
    });

    it('ignores a confirmation that arrives after leaving the ticket', () => {
        mockPlaceTrades.mockReturnValueOnce(new Promise(() => {}));
        const { unmount } = render(<BulkTraderPage />);
        fireEvent.click(screen.getByRole('button', { name: /Over 2/ }));
        const confirm = mockPlaceTrades.mock.calls[0][2];
        unmount();
        confirm(101);
        expect(mockOpenTransactions).not.toHaveBeenCalled();
    });
});
