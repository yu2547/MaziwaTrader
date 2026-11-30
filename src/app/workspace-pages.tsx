import { ReactNode, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import './workspace-pages.scss';

type TWorkspacePagesProps = {
    workspace: ReactNode;
    chart: ReactNode;
};

/**
 * Mounted by the common route parent of / and /tradingview.
 * A page is loaded on its first visit, then kept in the same DOM position.
 * In particular the cross-origin iframe must never be removed, reparented
 * or given a new src solely because the navigation tab changed.
 */
const WorkspacePages = ({ workspace, chart }: TWorkspacePagesProps) => {
    const { pathname } = useLocation();
    const is_chart = pathname.replace(/\/+$/, '') === '/tradingview';
    const [visited, setVisited] = useState(() => ({ workspace: !is_chart, chart: is_chart }));

    useEffect(() => {
        setVisited(previous => {
            if (is_chart ? previous.chart : previous.workspace) return previous;
            return { workspace: previous.workspace || !is_chart, chart: previous.chart || is_chart };
        });
    }, [is_chart]);

    return (
        <>
            {(visited.workspace || !is_chart) && (
                <div className='mw-workspace-pages__workspace' hidden={is_chart}>
                    {workspace}
                </div>
            )}
            {(visited.chart || is_chart) && (
                <div
                    className={`mw-workspace-pages__chart${is_chart ? '' : ' mw-workspace-pages__chart--inactive'}`}
                    aria-hidden={!is_chart || undefined}
                >
                    {chart}
                </div>
            )}
        </>
    );
};

export default WorkspacePages;
