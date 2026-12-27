import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDingTalkServer } from '../test-support/fake-dingtalk.js';
import { DingTalkStreamClient } from '../lib/stream.js';
import { ROBOT_TOPIC, robotFrame, robotMessage, sleep, systemFrame, waitFor } from '../test-support/fake-alma.js';

function captureLogger() {
    const lines = [];
    const push = (level) => (...args) => lines.push(`[${level}] ${args.join(' ')}`);
    return {
        logger: { info: push('info'), warn: push('warn'), error: push('error'), debug: push('debug') },
        text: () => lines.join('\n'),
    };
}

const SECRET = 'super-secret-client-1';

function makeClient(server, logger, received, overrides = {}) {
    return new DingTalkStreamClient({
        name: '测试账号',
        clientId: 'ding-client-1',
        clientSecret: SECRET,
        logger,
        openUrl: server.openUrl,
        reconnectBaseMs: 20,
        reconnectMaxMs: 100,
        random: () => 0,
        onRobotMessage: (payload) => received.push(payload),
        ...overrides,
    });
}

test('opens the gateway, subscribes to the robot topic, answers SYSTEM frames and ACKs CALLBACK/EVENT frames', async (t) => {
    const server = await new FakeDingTalkServer().listen();
    t.after(() => server.close());
    const { logger, text } = captureLogger();
    const received = [];
    const client = makeClient(server, logger, received);
    t.after(() => client.stop());
    client.start();

    await waitFor(() => server.openRequests.length === 1 && server.wsConnections.length === 1, { label: 'open + socket' });
    const open = server.openRequests[0];
    assert.equal(open.method, 'POST');
    assert.equal(open.url, '/v1.0/gateway/connections/open');
    assert.equal(open.headers.accept, 'application/json');
    assert.match(open.headers['content-type'], /application\/json/);
    assert.equal(open.body.clientId, 'ding-client-1');
    assert.equal(open.body.clientSecret, SECRET);
    assert.ok(open.body.ua, 'ua is sent');
    assert.deepEqual(open.body.subscriptions, [{ type: 'CALLBACK', topic: ROBOT_TOPIC }]);

    const conn = server.wsConnections[0];
    assert.equal(conn.path, '/gateway');
    assert.equal(conn.ticket, 'ticket-1');

    conn.sendJson(systemFrame('CONNECTED'));
    conn.sendJson(systemFrame('REGISTERED'));
    await waitFor(() => text().includes('CONNECTED') && text().includes('REGISTERED'), { label: 'SYSTEM logs' });

    // SYSTEM ping must be echoed with code 200.
    conn.sendJson({ specVersion: '1.0', type: 'SYSTEM', headers: { topic: 'ping', messageId: 'ping-1' }, data: 'ping-data' });
    await waitFor(() => conn.messages.some((m) => m?.headers?.topic === 'ping'), { label: 'ping reply' });
    assert.deepEqual(conn.messages.find((m) => m?.headers?.topic === 'ping'), {
        code: 200,
        headers: { topic: 'ping', messageId: 'ping-1' },
        message: 'OK',
        data: 'ping-data',
    });

    // KEEPALIVE needs no reply.
    const countAfterPing = conn.messages.length;
    conn.sendJson(systemFrame('KEEPALIVE'));
    await sleep(40);
    assert.equal(conn.messages.length, countAfterPing);

    // CALLBACK robot message: ACK with response OK and hand the payload over.
    const callbackMessage = robotMessage({ msgId: 'm-callback' });
    conn.sendJson(robotFrame(callbackMessage, { type: 'CALLBACK', messageId: 'cb-1' }));
    const cbAck = await waitFor(() => conn.messages.find((m) => m?.headers?.messageId === 'cb-1'), { label: 'CALLBACK ack' });
    assert.equal(cbAck.code, 200);
    assert.equal(cbAck.message, 'OK');
    assert.deepEqual(cbAck.headers, { contentType: 'application/json', messageId: 'cb-1' });
    assert.deepEqual(JSON.parse(cbAck.data), { response: 'OK' });
    await waitFor(() => received.length === 1, { label: 'CALLBACK payload' });
    assert.deepEqual(received[0], callbackMessage);

    // EVENT robot message: ACK with status SUCCESS.
    const eventMessage = robotMessage({ msgId: 'm-event', conversationType: '1' });
    conn.sendJson(robotFrame(eventMessage, { type: 'EVENT', messageId: 'ev-1' }));
    const evAck = await waitFor(() => conn.messages.find((m) => m?.headers?.messageId === 'ev-1'), { label: 'EVENT ack' });
    assert.equal(evAck.code, 200);
    assert.deepEqual(JSON.parse(evAck.data), { status: 'SUCCESS' });
    await waitFor(() => received.length === 2, { label: 'EVENT payload' });
    assert.deepEqual(received[1], eventMessage);

    // Frames on other topics are ACKed but not forwarded.
    conn.sendJson({ specVersion: '1.0', type: 'CALLBACK', headers: { messageId: 'other-1', topic: '/v1.0/card/instances/callback' }, data: '{}' });
    await waitFor(() => conn.messages.some((m) => m?.headers?.messageId === 'other-1'), { label: 'other topic ack' });
    await sleep(30);
    assert.equal(received.length, 2);

    const logs = text();
    assert.equal(logs.includes(SECRET), false, 'clientSecret must never be logged');
    assert.equal(logs.includes('ticket-1'), false, 'ticket must never be logged');
    assert.match(logs, /connected; subscribed to \/v1\.0\/im\/bot\/messages\/get/);
});

test('reconnects after the socket closes and stop() ends reconnection', async (t) => {
    const server = await new FakeDingTalkServer().listen();
    t.after(() => server.close());
    const { logger, text } = captureLogger();
    const received = [];
    const client = makeClient(server, logger, received);
    t.after(() => client.stop());
    client.start();

    await waitFor(() => server.wsConnections.length === 1, { label: 'first socket' });
    const conn1 = server.wsConnections[0];
    conn1.sendJson(systemFrame('CONNECTED'));
    await waitFor(() => text().includes('CONNECTED'), { label: 'CONNECTED' });

    conn1.close();
    await waitFor(() => server.wsConnections.length === 2, { label: 'second socket' });
    assert.equal(server.openRequests.length, 2);
    const conn2 = server.wsConnections[1];
    assert.equal(conn2.ticket, 'ticket-2');
    assert.match(text(), /connection closed/);
    assert.match(text(), /reconnecting in 20 ms/);

    // The new socket works again.
    conn2.sendJson(systemFrame('CONNECTED'));
    conn2.sendJson(robotFrame(robotMessage({ msgId: 'm-after-reconnect' }), { messageId: 'cb-after' }));
    await waitFor(() => received.length === 1, { label: 'message after reconnect' });

    client.stop();
    await waitFor(() => conn2.closedByClient || conn2.closed, { label: 'second socket closed' });
    const opensAfterStop = server.openRequests.length;
    const socketsAfterStop = server.wsConnections.length;
    await sleep(150); // well past reconnectMaxMs
    assert.equal(server.openRequests.length, opensAfterStop);
    assert.equal(server.wsConnections.length, socketsAfterStop);
    assert.equal(conn1.closed, true);
    assert.match(text(), /disconnected/);
});

test('backs off exponentially while the gateway keeps failing, then connects', async (t) => {
    const server = await new FakeDingTalkServer().listen();
    t.after(() => server.close());
    server.openHandler = ({ count }) => {
        if (count <= 2) return { status: 500, body: { code: 'Fail', message: 'gateway down' } };
        return undefined; // default success
    };
    const { logger, text } = captureLogger();
    const received = [];
    const client = makeClient(server, logger, received);
    t.after(() => client.stop());
    client.start();

    await waitFor(() => server.wsConnections.length === 1 && server.openRequests.length === 3, {
        timeout: 3000,
        label: 'third attempt succeeds',
    });
    const [first, second, third] = server.openRequests;
    const gap1 = second.receivedAt - first.receivedAt;
    const gap2 = third.receivedAt - second.receivedAt;
    assert.ok(gap1 >= 12, `first retry gap should be about 20 ms, was ${gap1} ms`);
    assert.ok(gap2 >= 28, `second retry gap should be about 40 ms, was ${gap2} ms`);
    assert.ok(gap2 > gap1, `second delay (${gap2} ms) should exceed the first (${gap1} ms)`);

    const logs = text();
    assert.match(logs, /reconnecting in 20 ms \(attempt 1\)/);
    assert.match(logs, /reconnecting in 40 ms \(attempt 2\)/);
    assert.match(logs, /open request answered HTTP 500/);
    assert.equal(logs.includes(SECRET), false);

    // After a successful connection a later drop restarts the backoff from the base delay.
    const conn = server.wsConnections[0];
    conn.sendJson(systemFrame('CONNECTED'));
    await waitFor(() => text().includes('CONNECTED'), { label: 'connected after retries' });
    conn.close();
    await waitFor(() => server.wsConnections.length === 2, { label: 'reconnect after healthy connection' });
    assert.equal((text().match(/reconnecting in 20 ms \(attempt 1\)/g) || []).length, 2);
});

test('keeps retrying when the gateway response has no endpoint or ticket', async (t) => {
    const server = await new FakeDingTalkServer().listen();
    t.after(() => server.close());
    server.openHandler = ({ count }) => {
        if (count === 1) return { status: 200, body: { unexpected: true } };
        return undefined;
    };
    const { logger, text } = captureLogger();
    const client = makeClient(server, logger, []);
    t.after(() => client.stop());
    client.start();
    await waitFor(() => server.wsConnections.length === 1, { label: 'connect after bad response' });
    assert.equal(server.openRequests.length, 2);
    assert.match(text(), /open response has no endpoint or ticket/);
});
