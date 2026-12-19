import { createSignalSniperTimingRecorder, timingRowsToCsv } from '../../utils/signal-sniper-timing';

const setup = () => {
    let time = 0;
    const recorder = createSignalSniperTimingRecorder({ now: () => time, timeOrigin: 1700000000000 });
    const at = (ms, fn) => { time = ms; fn(); };
    const buy = (id, start) => {
        at(start, () => recorder.mark('buy_sent'));
        at(start + 200, () => recorder.mark('buy_accepted'));
        at(start + 201, () => recorder.purchaseStatus({
            id: 'contract.purchase_received', buy: { contract_id: id },
        }));
    };
    const observe = (ms, stage, id, details, source) =>
        at(ms, () => recorder.observeSettlement(stage, id, details, source));
    const settle = ms => at(ms, () => { recorder.mark('settled'); recorder.report(); });
    return { recorder, at, buy, observe, settle };
};

describe('SignalSniper settlement observations', () => {
    it('records the order and source of existing broker messages and lookups', () => {
        const { recorder, buy, observe, settle } = setup();
        recorder.start({ market: '1HZ100V', direction: 'DIGITEVEN' });
        buy(11, 100);
        observe(400, 'contract_status', '11', { entry_spot_time: 1700000001, exit_spot_time: 1700000001 }, 'socket_status');
        observe(1400, 'lookup_requested', 11);
        observe(1600, 'contract_status', 11, { is_expired: 1, entry_spot_time: 1700000001 }, 'socket_lookup_reply');
        observe(1700, 'sell_event', '11', { transaction_time: 1700000002 });
        observe(1900, 'lookup_requested', 11);
        observe(2100, 'contract_status', 11, {
            is_sold: 1, date_expiry: 1700000002, exit_spot_time: '1700000002',
        }, 'lookup_promise');
        settle(2115);
        const [row] = recorder.getRows();
        expect(row.accepted_to_first_status_ms).toBe(100);
        expect(row.accepted_to_first_lookup_ms).toBe(1100);
        expect(row.accepted_to_second_lookup_ms).toBe(1600);
        expect(row.broker_entry_gap_s).toBe(null);
        expect(row.accepted_to_sell_event_ms).toBe(1400);
        expect(row.lookup_requests_before_settlement).toBe(2);
        expect(row.contract_status_updates).toBe(3);
        expect(row.sold_status_source).toBe('lookup_promise');
        expect(row.sold_received_to_settled_ms).toBe(15);
        expect(row.first_lookup_reply_utc).toBe('2023-11-14T22:13:21.600Z');
        expect(row.broker_entry_epoch_s).toBe(1700000001);
        expect(row.broker_exit_epoch_s).toBe(1700000002);
        expect(row.broker_expiry_epoch_s).toBe(1700000002);
        expect(row.broker_sell_transaction_epoch_s).toBe(1700000002);
        expect(timingRowsToCsv([row]).includes('sold_status_source')).toBe(true);
    });

    it('does not attribute unrelated or late events to another contract', () => {
        const { recorder, buy, observe, settle, at } = setup();
        recorder.start({ market: 'R_100', direction: 'DIGITODD' });
        buy(100, 100);
        observe(450, 'contract_status', 999, { is_sold: 1 }, 'socket_status');
        observe(500, 'lookup_requested', 100);
        observe(1000, 'contract_status', 100, { is_sold: 1 }, 'socket_status');
        settle(1001);
        at(1050, () => recorder.mark('proposals_requested'));
        buy(101, 1200);
        observe(1500, 'sell_event', 100, { transaction_time: 1700000001 });
        observe(1550, 'contract_status', 100, { is_sold: 1 }, 'lookup_promise');
        observe(1700, 'contract_status', 101, { is_sold: 1, entry_tick_time: 1700000001, exit_tick_time: 1700000002 }, 'socket_status');
        settle(1702);
        const [first, second] = recorder.getRows();
        expect(first.contract_status_updates).toBe(1);
        expect(first.broker_exit_epoch_s).toBe(null);
        expect(second.contract_status_updates).toBe(1);
        expect(second.lookup_requests_before_settlement).toBe(0);
        expect(second.sell_event_before_settlement_utc).toBe(null);
        expect(second.broker_entry_epoch_s).toBe(1700000001);
        expect(second.broker_exit_epoch_s).toBe(1700000002);
        expect(second.previous_settlement_to_quote_request_ms).toBe(49);
    });

    it('keeps broker tick gaps separate from client sends and resets on missing data or a new run', () => {
        const { recorder, buy, observe, settle } = setup();
        const start = () => recorder.start({ market: '1HZ25V', direction: 'DIGITEVEN' });
        start();
        [1700000001, 1700000004, undefined, 1700000010, 1700000013].forEach((epoch, i) => {
            if (i === 4) start();
            const id = 200 + i;
            buy(id, i * 2500);
            observe(i * 2500 + 500, 'contract_status', id, { is_sold: 1, entry_tick_time: epoch }, 'socket_status');
            settle(i * 2500 + 501);
        });
        const rows = recorder.getRows();
        expect(rows[1].previous_buy_to_buy_ms).toBe(2500);
        expect(rows[1].accepted_to_second_lookup_ms).toBe(null);
        expect(rows[1].broker_entry_gap_s).toBe(3);
        expect(rows[2].broker_entry_gap_s).toBe(null);
        expect(rows[3].broker_entry_gap_s).toBe(null);
        expect(rows[4].broker_entry_gap_s).toBe(null);
        expect(timingRowsToCsv(rows).includes('broker_entry_gap_s')).toBe(true);
    });

    it('never marks a trade settled just because an expired or sell event was observed', () => {
        const { recorder, at, buy, observe } = setup();
        const run = recorder.start({ market: '1HZ75V', direction: 'DIGITEVEN' });
        buy(55, 100);
        observe(1000, 'contract_status', 55, { is_expired: 1, exit_spot_time: 0 }, 'socket_status');
        observe(1200, 'sell_event', 55, { transaction_time: 'invalid' });
        recorder.report();
        expect(recorder.getRows().length).toBe(0);
        at(1500, () => recorder.stop(run));
        const [row] = recorder.getRows();
        expect(row.status).toBe('stopped_before_settlement');
        expect(row.sold_status_received_utc).toBe(null);
        expect(row.broker_exit_epoch_s).toBe(null);
        expect(row.broker_sell_transaction_epoch_s).toBe(null);
    });
});
