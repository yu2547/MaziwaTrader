import { generateOtpApiInstance } from './appId';
import ConnectionManager from './connection-manager';
import { wsLog } from './ws-logger';

// Chart data is public, so this independent socket needs neither an account
// token nor an OTP. Keep all trading requests on api_base's existing socket.
const PUBLIC_CHART_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';

class ChartAPI {
    api;
    connection_listeners = new Set();

    connection_manager = new ConnectionManager({
        label: 'chart',
        onOpen: () => this.notifyConnection(true),
        onClose: source => {
            this.notifyConnection(false);
            wsLog('Connection', 'chart: scheduling public market-data reconnect', source);
            this.connection_manager.scheduleReconnect(() => this.init());
        },
    });

    isConnected = () => this.connection_manager.isConnected();

    notifyConnection = connected => {
        this.connection_listeners.forEach(callback => {
            try {
                callback(connected);
            } catch (error) {
                wsLog('Connection', 'chart: connection listener failed', error);
            }
        });
    };

    onConnectionChanged = callback => {
        this.connection_listeners.add(callback);
        return () => {
            this.connection_listeners.delete(callback);
        };
    };

    // api_base may call init during account switches. A read-only public
    // chart socket does not belong to an account: do not replace a healthy
    // or already-opening connection when a user switches demo/real.
    init = () => {
        const ready = this.api?.connection?.readyState;
        if (ready === WebSocket.OPEN || ready === WebSocket.CONNECTING) return;

        try {
            // This factory wraps any supplied WebSocket URL in DerivAPIBasic;
            // no OTP is requested or sent when passed the public endpoint.
            const api = generateOtpApiInstance(PUBLIC_CHART_URL);
            this.connection_manager.attach(api);
            this.api = api;
            this.notifyConnection(false);
        } catch (error) {
            this.notifyConnection(false);
            wsLog('Connection', 'chart: public market-data connection failed', error);
            this.connection_manager.scheduleReconnect(() => this.init());
        }
    };
}

const chart_api = new ChartAPI();

export default chart_api;
