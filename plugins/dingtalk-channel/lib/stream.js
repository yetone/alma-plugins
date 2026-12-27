import { ROBOT_TOPIC } from './message.js';

export const OPEN_URL = 'https://api.dingtalk.com/v1.0/gateway/connections/open';
export { ROBOT_TOPIC };

const WS_OPEN = 1;
const PLUGIN_UA = 'alma-dingtalk-channel/1.0.0';

/**
 * Minimal DingTalk Stream client over Node's built-in fetch and WebSocket.
 *
 * Protocol (verified against open-dingtalk/dingtalk-stream-sdk-nodejs and
 * dingtalk-stream-sdk-python):
 *   1. POST OPEN_URL {clientId, clientSecret, ua, subscriptions} with
 *      Accept: application/json → {endpoint, ticket}.
 *   2. Connect WebSocket to `${endpoint}?ticket=${ticket}`.
 *   3. SYSTEM frames: CONNECTED, REGISTERED, KEEPALIVE, ping (answer with the
 *      same frame, code 200), disconnect (answer, then reconnect).
 *   4. Robot messages arrive as CALLBACK (or EVENT) frames on ROBOT_TOPIC;
 *      every frame must be acknowledged with headers.messageId:
 *        EVENT:    data = {"status":"SUCCESS"}
 *        CALLBACK: data = {"response":"OK"}
 *   5. Reconnect with exponential backoff when the socket drops.
 */
export class DingTalkStreamClient {
    constructor(options) {
        this.name = options.name ?? options.clientId;
        this.clientId = options.clientId;
        this.clientSecret = options.clientSecret;
        this.logger = options.logger ?? console;
        this.openUrl = options.openUrl ?? OPEN_URL;
        this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
        this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
        this.onRobotMessage = options.onRobotMessage ?? (() => {});
        this.reconnectBaseMs = options.reconnectBaseMs ?? 1000;
        this.reconnectMaxMs = options.reconnectMaxMs ?? 60000;
        this.random = options.random ?? Math.random;
        this.ua = options.ua ?? PLUGIN_UA;

        this.stopped = true;
        this.attempt = 0;
        this.connecting = false;
        this.healthy = false;
        this.ws = null;
        this.timer = null;
    }

    start() {
        if (!this.stopped) return;
        this.stopped = false;
        this.attempt = 0;
        this.info(`connecting to DingTalk Stream (clientId=${this.clientId})`);
        this.connect();
    }

    stop() {
        if (this.stopped) return;
        this.stopped = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const ws = this.ws;
        this.ws = null;
        if (ws) {
            try {
                ws.close(1000, 'plugin stopped');
            } catch {
                // The socket is already unusable.
            }
        }
        this.info('disconnected');
    }

    info(message) {
        this.logger.info(`[${this.name}] ${message}`);
    }

    warn(message) {
        this.logger.warn(`[${this.name}] ${message}`);
    }

    async connect() {
        if (this.stopped || this.connecting) return;
        this.connecting = true;
        try {
            const { endpoint, ticket } = await this.openConnection();
            if (this.stopped) return;
            let url;
            try {
                url = new URL(endpoint);
            } catch {
                throw new Error(`gateway returned an invalid endpoint "${String(endpoint).slice(0, 80)}"`);
            }
            if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
                throw new Error(`gateway returned an unsupported endpoint protocol "${url.protocol}"`);
            }
            url.searchParams.set('ticket', ticket);
            // Never log the ticket: it is a short-lived credential.
            this.info(`got endpoint ${url.origin}${url.pathname}; opening WebSocket`);
            this.openSocket(url.toString());
        } catch (error) {
            if (this.stopped) return;
            this.warn(`could not open a Stream connection: ${error?.message || error}`);
            this.scheduleReconnect();
        } finally {
            this.connecting = false;
        }
    }

    async openConnection() {
        const body = {
            clientId: this.clientId,
            clientSecret: this.clientSecret,
            ua: this.ua,
            subscriptions: [{ type: 'CALLBACK', topic: ROBOT_TOPIC }],
        };
        let response;
        try {
            response = await this.fetchImpl(this.openUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(body),
            });
        } catch (error) {
            throw new Error(`open request failed: ${error?.message || error}`);
        }
        let text = '';
        try {
            text = await response.text();
        } catch {
            // Treated as an empty body below.
        }
        if (!response.ok) {
            const detail = text.replace(/\s+/g, ' ').slice(0, 200);
            throw new Error(`open request answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
        }
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error('open response is not JSON');
        }
        if (!data || typeof data.endpoint !== 'string' || !data.endpoint || typeof data.ticket !== 'string' || !data.ticket) {
            throw new Error('open response has no endpoint or ticket');
        }
        return data;
    }

    openSocket(wsUrl) {
        let ws;
        try {
            ws = new this.WebSocketImpl(wsUrl);
        } catch (error) {
            this.warn(`could not create WebSocket: ${error?.message || error}`);
            this.scheduleReconnect();
            return;
        }
        this.ws = ws;
        this.healthy = false;
        ws.addEventListener('open', () => {
            if (this.ws !== ws) return;
            this.info(`connected; subscribed to ${ROBOT_TOPIC}`);
        });
        ws.addEventListener('message', (event) => {
            if (this.ws !== ws) return;
            if (!this.healthy) {
                this.healthy = true;
                this.attempt = 0;
            }
            this.handleData(event?.data);
        });
        ws.addEventListener('error', (event) => {
            if (this.ws !== ws) return;
            const reason = event?.message || event?.error?.message || 'unknown error';
            this.warn(`WebSocket error: ${reason}`);
        });
        ws.addEventListener('close', (event) => {
            if (this.ws !== ws) return;
            this.ws = null;
            const code = event?.code ?? '?';
            const reason = event?.reason ? `: ${event.reason}` : '';
            this.warn(`connection closed (code ${code}${reason})`);
            if (!this.stopped) this.scheduleReconnect();
        });
    }

    scheduleReconnect() {
        if (this.stopped || this.timer) return;
        const delay = Math.min(
            this.reconnectBaseMs * 2 ** Math.min(this.attempt, 16) + this.random() * 1000,
            this.reconnectMaxMs,
        );
        this.attempt += 1;
        this.warn(`reconnecting in ${Math.round(delay)} ms (attempt ${this.attempt})`);
        this.timer = setTimeout(() => {
            this.timer = null;
            if (!this.stopped) this.connect();
        }, delay);
    }

    sendFrame(payload) {
        const ws = this.ws;
        if (!ws || ws.readyState !== WS_OPEN) {
            this.warn('not connected; could not send a frame');
            return false;
        }
        try {
            ws.send(JSON.stringify(payload));
            return true;
        } catch (error) {
            this.warn(`could not send a frame: ${error?.message || error}`);
            return false;
        }
    }

    handleData(data) {
        let text = data;
        if (typeof text !== 'string') {
            if (text && typeof text.toString === 'function') text = Buffer.from(text).toString('utf8');
            else text = String(text);
        }
        let frame;
        try {
            frame = JSON.parse(text);
        } catch {
            this.warn('ignored a non-JSON Stream frame');
            return;
        }
        if (!frame || typeof frame !== 'object') return;
        switch (frame.type) {
            case 'SYSTEM':
                this.handleSystem(frame);
                break;
            case 'EVENT':
            case 'CALLBACK':
                this.handleMessageFrame(frame);
                break;
            default:
                this.warn(`ignored a Stream frame of type "${frame.type}"`);
        }
    }

    handleSystem(frame) {
        const topic = frame.headers?.topic;
        switch (topic) {
            case 'CONNECTED':
                this.info('DingTalk accepted the connection (CONNECTED)');
                break;
            case 'REGISTERED':
                this.info('subscription registered (REGISTERED)');
                break;
            case 'KEEPALIVE':
                break;
            case 'ping':
                this.sendFrame({ code: 200, headers: frame.headers, message: 'OK', data: frame.data });
                break;
            case 'disconnect':
                this.warn('DingTalk asked to disconnect; closing the connection');
                this.sendFrame({ code: 200, headers: frame.headers, message: 'OK', data: frame.data });
                this.closeCurrentSocket();
                break;
            default:
                this.warn(`ignored a SYSTEM frame with topic "${topic}"`);
        }
    }

    closeCurrentSocket() {
        const ws = this.ws;
        if (!ws) return;
        try {
            ws.close(1000, 'disconnect');
        } catch {
            // Closing will surface as a close event.
        }
    }

    handleMessageFrame(frame) {
        const type = frame.type;
        const messageId = frame.headers?.messageId;
        const topic = frame.headers?.topic;
        if (messageId) {
            const ackData = type === 'EVENT' ? { status: 'SUCCESS' } : { response: 'OK' };
            this.sendFrame({
                code: 200,
                headers: { contentType: 'application/json', messageId },
                message: 'OK',
                data: JSON.stringify(ackData),
            });
        } else {
            this.warn(`received a ${type} frame without headers.messageId`);
        }
        if (topic !== ROBOT_TOPIC) {
            this.warn(`ignored ${type} on unsubscribed topic "${topic}"`);
            return;
        }
        let payload;
        try {
            payload = typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data;
        } catch (error) {
            this.warn(`robot message ${messageId ?? '?'} has invalid JSON data: ${error.message}`);
            return;
        }
        Promise.resolve()
            .then(() => this.onRobotMessage(payload, frame))
            .catch((error) => this.warn(`robot message handler failed: ${error?.message || error}`));
    }
}
