import { createSignalSniperTimingRecorder, timingRowsToCsv } from '../../utils/signal-sniper-timing';

const setup = (maxRows = 500) => {
    let time = 0;
    const recorder = createSignalSniperTimingRecorder({ now: () => time, timeOrigin: 1700000000000, maxRows });
    const at = (ms, stage) => { time = ms; recorder.mark(stage); };
    const status = (ms, event) => { time = ms; recorder.purchaseStatus(event); };
    const set = ms => { time = ms; };
    return { recorder, at, status, set };
};

const trade = (recorder, at, offset) => {
    at(offset, 'proposals_requested');
    at(offset + 50, 'proposals_ready');
    at(offset + 100, 'buy_sent');
    at(offset + 150, 'buy_accepted');
    at(offset + 1000, 'settled');
    recorder.report();
};

describe('SignalSniper timing diagnostics', () => {
    it('uses first quote readiness, freezes quote at buy, and measures consecutive cycles', () => {
        const { recorder, at, status } = setup();
        recorder.start({ market: '1HZ50V', direction: 'DIGITODD' });
        at(10, 'proposals_requested');
        at(75, 'proposals_ready');
        at(90, 'proposals_ready');
        status(100, { id: 'contract.purchase_sent' });
        at(110, 'buy_sent');
        at(200, 'buy_accepted');
        status(201, { id: 'contract.purchase_received', data: 99, buy: { contract_id: 44, transaction_id: 99 } });
        // Prefetched quote for next trade arrives while contract 1 is open.
        at(210, 'proposals_requested');
        at(250, 'proposals_ready');
        at(1200, 'settled');
        recorder.report();
        at(1300, 'proposals_ready'); // repeat should not overwrite 250
        status(3000, { id: 'contract.purchase_sent' });
        at(3010, 'buy_sent');
        at(3100, 'buy_accepted');
        at(4100, 'settled');
        recorder.report();

        const [first, second] = recorder.getRows();
        expect(first.quote_request_to_ready_ms).toBe(65);
        expect(first.quote_ready_to_buy_ms).toBe(35);
        expect(first.dispatch_to_buy_ms).toBe(10);
        expect(first.buy_to_accepted_ms).toBe(90);
        expect(first.accepted_to_settled_ms).toBe(1000);
        expect(first.buy_reference).toBe(99);
        expect(first.contract_id).toBe(44);
        expect(first.market).toBe('1HZ50V');
        expect(first.direction).toBe('DIGITODD');
        expect(first.previous_buy_to_buy_ms).toBeNull();
        expect(second.quote_request_to_ready_ms).toBe(40);
        expect(second.previous_settlement_to_buy_ms).toBe(1810);
        expect(second.previous_buy_to_buy_ms).toBe(2900);
        expect(second.quote_before_previous_settlement).toBe(true);
        expect(second.buy_to_settled_ms).toBe(1090);
        expect(first.buy_sent_utc).toBe('2023-11-14T22:13:20.110Z');
        expect(recorder.getRows().length).toBe(2);
    });

    it('reports failed/retried send timing separately without inventing completed contracts', () => {
        const { recorder, at, status } = setup();
        recorder.start({ market: 'R_50', direction: 'DIGITEVEN' });
        at(100, 'proposals_requested');
        at(200, 'proposals_ready');
        status(210, { id: 'contract.purchase_sent' });
        at(220, 'buy_sent');
        at(500, 'proposals_requested');
        at(600, 'proposals_ready');
        at(700, 'buy_sent');
        at(900, 'buy_accepted');
        at(2000, 'settled');
        recorder.report();
        recorder.report();
        const [row] = recorder.getRows();
        expect(row.buy_attempts).toBe(2);
        expect(row.buy_to_accepted_ms).toBe(200);
        expect(row.first_attempt_to_accepted_ms).toBe(680);
        expect(row.quote_request_to_ready_ms).toBe(100);
        expect(recorder.getRows().length).toBe(1);
    });

    it('identifies the dispatch-event fallback, leaving actual send and quote fields blank', () => {
        const { recorder, at, status } = setup();
        recorder.start({ market: 'R_75', direction: 'DIGITEVEN' });
        status(100, { id: 'contract.purchase_sent' });
        at(220, 'buy_accepted');
        at(2200, 'settled');
        recorder.report();
        const [row] = recorder.getRows();
        expect(row.buy_timing_source).toBe('dispatch_event');
        expect(row.buy_to_accepted_ms).toBe(120);
        expect(row.buy_sent_utc).toBeNull();
        expect(row.quote_request_to_ready_ms).toBeNull();
    });

    it('exports an incomplete accepted trade without assuming settlement, and ignores events after stop', () => {
        const { recorder, at, set } = setup();
        const id = recorder.start({ market: '1HZ100V', direction: 'DIGITEVEN' });
        at(100, 'buy_sent');
        at(200, 'buy_accepted');
        set(5000);
        recorder.stop(id);
        at(5100, 'settled');
        recorder.report();
        const [row] = recorder.getRows();
        expect(row.status).toBe('stopped_before_settlement');
        expect(row.accepted_to_settled_ms).toBeNull();
        expect(row.elapsed_before_stop_ms).toBe(4900);
        expect(recorder.getRows().length).toBe(1);
        expect(recorder.getSnapshot().recording).toBe(false);
    });

    it('records a run stopped before purchase when a quote was requested', () => {
        const { recorder, at, set } = setup();
        const id = recorder.start({ market: '1HZ50V', direction: 'DIGITODD' });
        at(100, 'proposals_requested');
        set(8000);
        recorder.stop(id);
        const [row] = recorder.getRows();
        expect(row.status).toBe('stopped_before_purchase');
        expect(row.elapsed_before_stop_ms).toBe(7900);
        expect(row.buy_to_accepted_ms).toBeNull();
    });

    it('separates runs and ignores a stale stop from an earlier run', () => {
        const { recorder, at, set } = setup();
        const first = recorder.start({ market: '1HZ50V', direction: 'DIGITODD' });
        trade(recorder, at, 100);
        set(1200);
        recorder.stop(first);
        set(2000);
        const second = recorder.start({ market: 'R_50', direction: 'DIGITEVEN' });
        recorder.stop(first);
        trade(recorder, at, 2100);
        recorder.stop(second);
        const rows = recorder.getRows();
        expect(rows[0].run_id === rows[1].run_id).toBe(false);
        expect(rows[1].trade_no).toBe(1);
        expect(rows[1].previous_buy_to_buy_ms).toBeNull();
        expect(rows[1].market).toBe('R_50');
    });

    it('bounds local history, only notifies at session boundaries, and exports a CSV', () => {
        const { recorder, at, set } = setup(2);
        let notifications = 0;
        const unsubscribe = recorder.subscribe(() => { notifications += 1; });
        const id = recorder.start({ market: '1HZ50V', direction: 'DIGITODD' });
        trade(recorder, at, 100);
        trade(recorder, at, 2100);
        trade(recorder, at, 4100);
        expect(notifications).toBe(1);
        set(6000);
        recorder.stop(id);
        expect(notifications).toBe(2);
        expect(recorder.getSnapshot()).toEqual({ recording: false, rows: 2 });
        const rows = recorder.getRows();
        expect(rows.map(row => row.trade_no)).toEqual([2, 3]);
        const csv = timingRowsToCsv(rows);
        expect(csv.split('\r\n').length).toBe(3);
        expect(csv.includes('previous_settlement_to_buy_ms')).toBe(true);
        expect(csv.includes('"1HZ50V"')).toBe(true);
        unsubscribe();
    });
});

describe('SignalSniper run stop details', () => {
    it('attaches a blocked next stake to the last settlement without adding a trade or contaminating another run', () => {
        const { recorder, at } = setup();
        const first = recorder.start({ market: '1HZ25V', direction: 'DIGITEVEN' });
        trade(recorder, at, 0);
        recorder.mark('run_stop', { reason: 'next_stake_exceeds_limit' });
        recorder.stop(first);
        const second = recorder.start({ market: '1HZ25V', direction: 'DIGITEVEN' });
        trade(recorder, at, 3000);
        recorder.stop(second);
        const rows = recorder.getRows();
        expect(rows.length).toBe(2);
        expect(rows[0].status).toBe('settled');
        expect(rows[0].stop_reason).toBe('next_stake_exceeds_limit');
        expect(rows[1].stop_reason).toBe(undefined);
        expect(timingRowsToCsv(rows).includes('next_stake_exceeds_limit')).toBe(true);
    });

    it('records a blocked first stake without a quote or an order', () => {
        const { recorder } = setup();
        const id = recorder.start({ market: '1HZ50V', direction: 'DIGITODD' });
        recorder.mark('run_stop', { reason: 'next_stake_exceeds_limit' });
        recorder.stop(id);
        const [row] = recorder.getRows();
        expect(row.status).toBe('stopped_before_purchase');
        expect(row.buy_sent_utc).toBeNull();
        expect(row.stop_reason).toBe('next_stake_exceeds_limit');
    });

    it('distinguishes advance prices at the same stake and at a changed stake', () => {
        const { recorder, at } = setup();
        recorder.start({ market: '1HZ25V', direction: 'DIGITEVEN' });
        trade(recorder, at, 0);
        [false, true].forEach((changedStake, i) => {
            const offset = 3000 + i * 3000;
            recorder.mark('advance_quote', { requested: offset - 2000, ready: offset - 1500, changedStake });
            at(offset, 'buy_sent');
            at(offset + 200, 'buy_accepted');
            at(offset + 2400, 'settled');
            recorder.report();
        });
        expect(recorder.getRows().map(row => row.changed_stake_quote_used)).toEqual([false, false, true]);
        expect(recorder.getRows()[2].quote_before_previous_settlement).toBe(true);
    });
});
