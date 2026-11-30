import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import WorkspacePages from '../workspace-pages';

const Workspace = () => {
    const [count, setCount] = useState(0);
    return <button onClick={() => setCount(count + 1)}>Workspace count: {count}</button>;
};

const TestShell = () => {
    const navigate = useNavigate();
    return (
        <>
            <button onClick={() => navigate('/')}>Dashboard</button>
            <button onClick={() => navigate('/tradingview')}>TradingView</button>
            <button onClick={() => navigate(-1)}>Back</button>
            <Routes>
                <Route element={<WorkspacePages workspace={<Workspace />} chart={<iframe title='Test chart' src='about:blank' />} />}>
                    <Route index element={<></>} />
                    <Route path='tradingview' element={<></>} />
                </Route>
            </Routes>
        </>
    );
};

describe('WorkspacePages', () => {
    it('keeps the same chart iframe and workspace state when changing routes', () => {
        render(<MemoryRouter><TestShell /></MemoryRouter>);
        expect(screen.queryByTitle('Test chart')).not.toBeInTheDocument();
        fireEvent.click(screen.getByText('Workspace count: 0'));
        fireEvent.click(screen.getByText('TradingView'));
        const frame = screen.getByTitle('Test chart');
        expect(screen.getByText('Workspace count: 1')).not.toBeVisible();
        fireEvent.click(screen.getByText('Dashboard'));
        expect(screen.getByText('Workspace count: 1')).toBeVisible();
        expect(screen.getByTitle('Test chart')).toBe(frame);
        fireEvent.click(screen.getByText('Back'));
        expect(screen.getByTitle('Test chart')).toBe(frame);
        expect(screen.getByText('Workspace count: 1')).not.toBeVisible();
    });

    it('opens a direct chart link without mounting the workspace until needed', () => {
        render(<MemoryRouter initialEntries={['/tradingview']}><TestShell /></MemoryRouter>);
        const frame = screen.getByTitle('Test chart');
        expect(screen.queryByText('Workspace count: 0')).not.toBeInTheDocument();
        fireEvent.click(screen.getByText('Dashboard'));
        expect(screen.getByText('Workspace count: 0')).toBeVisible();
        expect(screen.getByTitle('Test chart')).toBe(frame);
    });
});
