import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeServerFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
        header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payload]);
}

function decodeClientFrame(buf) {
    if (buf.length < 2) return null;
    const b0 = buf[0];
    const b1 = buf[1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
        if (buf.length < offset + 2) return null;
        len = buf.readUInt16BE(offset);
        offset += 2;
    } else if (len === 127) {
        if (buf.length < offset + 8) return null;
        const big = buf.readBigUInt64BE(offset);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('frame too large');
        len = Number(big);
        offset += 8;
    }
    let mask = null;
    if (masked) {
        if (buf.length < offset + 4) return null;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
    }
    if (buf.length < offset + len) return null;
    const payload = Buffer.from(buf.subarray(offset, offset + len));
    if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    }
    return { opcode, payload, consumed: offset + len };
}

export class FakeWsConnection {
    constructor(socket, url) {
        this.socket = socket;
        this.url = url;
        this.path = url.pathname;
        this.ticket = url.searchParams.get('ticket');
        this.messages = [];
        this.rawMessages = [];
        this.closedByClient = false;
        this.closed = false;
        this.serverClosing = false;
        this.buffer = Buffer.alloc(0);
        socket.on('data', (chunk) => this.onData(chunk));
        socket.on('close', () => {
            this.closed = true;
        });
        socket.on('error', () => {
            this.closed = true;
        });
    }

    onData(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        for (;;) {
            const frame = decodeClientFrame(this.buffer);
            if (!frame) break;
            this.buffer = this.buffer.subarray(frame.consumed);
            this.handleFrame(frame);
        }
    }

    handleFrame(frame) {
        if (frame.opcode === 0x1) {
            const text = frame.payload.toString('utf8');
            this.rawMessages.push(text);
            let json = null;
            try {
                json = JSON.parse(text);
            } catch {
                // Keep the raw text.
            }
            this.messages.push(json ?? text);
        } else if (frame.opcode === 0x8) {
            this.closedByClient = true;
            if (!this.serverClosing) {
                try {
                    this.socket.write(encodeServerFrame(0x8, frame.payload.subarray(0, 2)));
                } catch {
                    // Socket already closed.
                }
                this.socket.end();
            }
        } else if (frame.opcode === 0x9) {
            try {
                this.socket.write(encodeServerFrame(0xa, frame.payload));
            } catch {
                // Socket already closed.
            }
        }
        // 0xa (pong) and other opcodes need no handling here.
    }

    sendJson(obj) {
        this.sendRaw(JSON.stringify(obj));
    }

    sendRaw(text) {
        if (this.closed) throw new Error('connection is closed');
        this.socket.write(encodeServerFrame(0x1, Buffer.from(text, 'utf8')));
    }

    close(code = 1000) {
        if (this.closed || this.serverClosing) return;
        this.serverClosing = true;
        const payload = Buffer.alloc(2);
        payload.writeUInt16BE(code, 0);
        try {
            this.socket.write(encodeServerFrame(0x8, payload));
        } catch {
            // Socket already closed.
        }
        this.socket.end();
    }

    destroy() {
        this.closed = true;
        this.socket.destroy();
    }
}

/**
 * Local stand-in for DingTalk's Stream gateway, WebSocket endpoint and robot
 * webhooks. No real DingTalk credentials or network access are involved.
 */
export class FakeDingTalkServer {
    constructor() {
        this.openRequests = [];
        this.webhookRequests = [];
        this.otherRequests = [];
        this.wsConnections = [];
        this.openHandler = null; // ({ body, headers, count }) => { status?, body }
        this.webhookHandler = null; // ({ path, body, headers, count }) => { status?, body }
        this.ticketSeq = 0;
        this.sockets = new Set();
        this.server = createServer((req, res) => {
            this.handleHttp(req, res).catch((error) => {
                res.statusCode = 500;
                res.end(String(error));
            });
        });
        this.server.on('connection', (socket) => {
            this.sockets.add(socket);
            socket.on('close', () => this.sockets.delete(socket));
        });
        this.server.on('upgrade', (req, socket) => this.handleUpgrade(req, socket));
    }

    async listen() {
        await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
        this.port = this.server.address().port;
        this.url = `http://127.0.0.1:${this.port}`;
        this.wsBase = `ws://127.0.0.1:${this.port}`;
        return this;
    }

    get openUrl() {
        return `${this.url}/v1.0/gateway/connections/open`;
    }

    async close() {
        for (const conn of this.wsConnections) conn.destroy();
        for (const socket of this.sockets) socket.destroy();
        await new Promise((resolve) => this.server.close(resolve));
    }

    connectionsFor(clientId) {
        return this.openRequests
            .filter((r) => r.body && r.body.clientId === clientId && r.responseBody)
            .map((r) => this.wsConnections.find((c) => c.ticket === r.responseBody.ticket))
            .filter(Boolean);
    }

    /** Latest WebSocket connection opened for a clientId. */
    connectionFor(clientId) {
        return this.connectionsFor(clientId).at(-1);
    }

    async readBody(req) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        return Buffer.concat(chunks).toString('utf8');
    }

    async sendJson(res, status, body) {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
    }

    async handleHttp(req, res) {
        const raw = await this.readBody(req);
        let body = null;
        try {
            body = raw ? JSON.parse(raw) : null;
        } catch {
            // Recorded as null; handlers can reject it.
        }

        if (req.method === 'POST' && req.url === '/v1.0/gateway/connections/open') {
            const record = { method: req.method, url: req.url, headers: req.headers, rawBody: raw, body, receivedAt: Date.now() };
            this.openRequests.push(record);
            let out;
            if (this.openHandler) {
                out = await this.openHandler({ body, headers: req.headers, count: this.openRequests.length });
            }
            if (!out) {
                const ticket = `ticket-${++this.ticketSeq}`;
                out = { status: 200, body: { endpoint: `${this.wsBase}/gateway`, ticket } };
            }
            record.responseStatus = out.status ?? 200;
            record.responseBody = out.body;
            await this.sendJson(res, record.responseStatus, out.body);
            return;
        }

        if (req.method === 'POST' && req.url.startsWith('/webhook/')) {
            const record = { method: req.method, path: req.url, headers: req.headers, rawBody: raw, body, receivedAt: Date.now() };
            this.webhookRequests.push(record);
            let out;
            if (this.webhookHandler) {
                out = await this.webhookHandler({ path: req.url, body, headers: req.headers, count: this.webhookRequests.length });
            }
            if (!out) out = { status: 200, body: { errcode: 0, errmsg: 'ok' } };
            await this.sendJson(res, out.status ?? 200, out.body);
            return;
        }

        this.otherRequests.push({ method: req.method, url: req.url });
        await this.sendJson(res, 404, { error: 'not found' });
    }

    handleUpgrade(req, socket) {
        const key = req.headers['sec-websocket-key'];
        let url;
        try {
            url = new URL(req.url, this.url);
        } catch {
            socket.destroy();
            return;
        }
        if (!key || url.pathname !== '/gateway') {
            socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
            return;
        }
        const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n'
            + 'Upgrade: websocket\r\n'
            + 'Connection: Upgrade\r\n'
            + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        socket.setNoDelay(true);
        this.wsConnections.push(new FakeWsConnection(socket, url));
    }
}
