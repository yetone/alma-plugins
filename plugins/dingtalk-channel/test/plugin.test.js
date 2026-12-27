import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate, startPlugin } from '../main.js';
import { FakeDingTalkServer } from '../test-support/fake-dingtalk.js';
import { createFakeAlma, robotFrame, robotMessage, sleep, waitFor } from '../test-support/fake-alma.js';
import { MAX_TEXT_LENGTH } from '../lib/webhook.js';

const SECRET_A = 'secret-recruit-1';
const SECRET_B = 'secret-hr-2';
const SECRET_NEW = 'secret-new-3';

const ACCOUNTS = [
    { name: '数字招聘助理', clientId: 'ding-recruit', clientSecret: SECRET_A },
    { name: '数字HR助理', clientId: 'ding-hr', clientSecret: SECRET_B },
];

function pluginOptions(server) {
    return { openUrl: server.openUrl, reconnectBaseMs: 20, reconnectMaxMs: 100, random: () => 0 };
}

async function setup(t, accounts = ACCOUNTS) {
    const server = await new FakeDingTalkServer().listen();
    const alma = createFakeAlma(JSON.stringify(accounts));
    const handle = startPlugin(alma.context, pluginOptions(server));
    t.after(async () => {
        handle.dispose();
        await server.close();
    });
    return { server, alma, handle };
}

test('plugin entry point and manifest maxLength are wired up', () => {
    assert.equal(typeof activate, 'function');
    assert.equal(MAX_TEXT_LENGTH, 18000);
});

test('registers one channel per account and maps group/private messages into receive()', async (t) => {
    const { server, alma } = await setup(t);

    assert.equal(alma.channels.length, 2);
    const [chA, chB] = alma.channels;
    assert.equal(chA.def.id, 'ding-recruit');
    assert.equal(chA.def.name, '数字招聘助理');
    assert.equal(chA.def.maxLength, MAX_TEXT_LENGTH);
    assert.equal(typeof chA.def.send, 'function');
    assert.equal(chB.def.id, 'ding-hr');
    assert.equal(chB.def.name, '数字HR助理');

    await waitFor(() => server.openRequests.length === 2 && server.wsConnections.length === 2, { label: 'two connections' });
    assert.equal(server.openRequests[0].body.clientId, 'ding-recruit');
    assert.equal(server.openRequests[1].body.clientId, 'ding-hr');
    assert.equal(server.openRequests[0].body.clientSecret, SECRET_A);
    assert.equal(server.openRequests[1].body.clientSecret, SECRET_B);
    const connA = server.connectionFor('ding-recruit');
    const connB = server.connectionFor('ding-hr');
    assert.ok(connA && connB && connA !== connB);

    const group = robotMessage({
        msgId: 'm-group',
        conversationId: 'cid-group',
        conversationTitle: '招聘群',
        conversationType: '2',
        text: { content: '@数字招聘助理 你好，帮我看看简历' },
        senderId: 'sid-1',
        senderStaffId: 'staff-1',
        senderNick: '张三',
        isInAtList: true,
        sessionWebhook: `${server.url}/webhook/recruit-group`,
        sessionWebhookExpiredTime: Date.now() + 600_000,
    });
    connA.sendJson(robotFrame(group, { messageId: 'cb-group' }));
    await waitFor(() => chA.receiveCalls.length === 1, { label: 'group receive' });
    assert.deepEqual(chA.receiveCalls[0], {
        id: 'm-group',
        account: 'ding-recruit',
        chatId: 'cid-group',
        chatName: '招聘群',
        kind: 'group',
        sender: { id: 'staff-1', name: '张三' },
        text: '你好，帮我看看简历',
        mentioned: true,
    });
    const ackGroup = await waitFor(() => connA.messages.find((m) => m?.headers?.messageId === 'cb-group'), { label: 'group ack' });
    assert.equal(ackGroup.code, 200);
    assert.deepEqual(JSON.parse(ackGroup.data), { response: 'OK' });

    const priv = robotMessage({
        msgId: 'm-private',
        conversationId: 'cid-private',
        conversationTitle: undefined,
        conversationType: '1',
        text: { content: '帮我查一下年假' },
        senderId: 'sid-2',
        senderStaffId: undefined,
        senderNick: '李四',
        isInAtList: false,
        sessionWebhook: `${server.url}/webhook/hr-private`,
        sessionWebhookExpiredTime: Date.now() + 600_000,
    });
    connB.sendJson(robotFrame(priv, { type: 'EVENT', messageId: 'ev-private' }));
    await waitFor(() => chB.receiveCalls.length === 1, { label: 'private receive' });
    assert.deepEqual(chB.receiveCalls[0], {
        id: 'm-private',
        account: 'ding-hr',
        chatId: 'cid-private',
        chatName: undefined,
        kind: 'private',
        sender: { id: 'sid-2', name: '李四' },
        text: '帮我查一下年假',
        mentioned: false,
    });
    const ackPriv = await waitFor(() => connB.messages.find((m) => m?.headers?.messageId === 'ev-private'), { label: 'private ack' });
    assert.deepEqual(JSON.parse(ackPriv.data), { status: 'SUCCESS' });
    assert.equal(chA.receiveCalls.length, 1, 'account A must not see account B messages');

    // A group message that does not mention the bot keeps mentioned=false; a
    // waiting result logs how to allow the chat.
    chA.receiveResult = 'waiting';
    const quiet = robotMessage({
        msgId: 'm-quiet',
        conversationId: 'cid-group',
        conversationTitle: '招聘群',
        text: { content: '大家好' },
        isInAtList: false,
    });
    connA.sendJson(robotFrame(quiet, { messageId: 'cb-quiet' }));
    await waitFor(() => chA.receiveCalls.length === 2, { label: 'quiet receive' });
    assert.equal(chA.receiveCalls[1].mentioned, false);
    assert.equal(chA.receiveCalls[1].text, '大家好');
    await waitFor(() => alma.logText().includes('allow this chat in Settings → Channels → Plugins'), { label: 'waiting hint' });

    // Non-text messages are ACKed and skipped.
    const picture = robotMessage({ msgId: 'm-pic', msgtype: 'picture', text: undefined });
    connA.sendJson(robotFrame(picture, { messageId: 'cb-pic' }));
    await waitFor(() => connA.messages.some((m) => m?.headers?.messageId === 'cb-pic'), { label: 'picture ack' });
    await waitFor(() => alma.logText().includes('unsupported msgtype'), { label: 'picture skip log' });
    assert.equal(chA.receiveCalls.length, 2);

    const logs = alma.logText();
    assert.match(logs, /started 2 DingTalk account\(s\): 数字招聘助理, 数字HR助理/);
    assert.match(logs, /message m-group from 张三 in group chat cid-group: queued/);
    assert.match(logs, /message m-private from 李四 in private chat cid-private: queued/);
    assert.equal(logs.includes(SECRET_A), false);
    assert.equal(logs.includes(SECRET_B), false);
    assert.equal(logs.includes('ticket-1'), false);
    assert.equal(logs.includes('ticket-2'), false);
});

test('replies via sessionWebhook, caches it per chat, and reports expiry and failures', async (t) => {
    const { server, alma } = await setup(t, [ACCOUNTS[0]]);
    const ch = alma.channels[0];
    await waitFor(() => server.wsConnections.length === 1, { label: 'connection' });
    const conn = server.connectionFor('ding-recruit');
    const webhookUrl = `${server.url}/webhook/session-group`;

    const group = robotMessage({
        msgId: 'm-1',
        conversationId: 'cid-group',
        sessionWebhook: webhookUrl,
        sessionWebhookExpiredTime: Date.now() + 600_000,
    });
    conn.sendJson(robotFrame(group, { messageId: 'f-1' }));
    await waitFor(() => ch.receiveCalls.length === 1, { label: 'receive' });

    await ch.def.send({ account: 'ding-recruit', chatId: 'cid-group', kind: 'group', text: '第一段', replyTo: 'm-1' });
    await ch.def.send({ account: 'ding-recruit', chatId: 'cid-group', kind: 'group', text: '第二段' });
    assert.equal(server.webhookRequests.length, 2, 'webhook is cached across sends');
    assert.equal(server.webhookRequests[0].method, 'POST');
    assert.equal(server.webhookRequests[0].path, '/webhook/session-group');
    assert.match(server.webhookRequests[0].headers['content-type'], /application\/json/);
    assert.deepEqual(server.webhookRequests[0].body, { msgtype: 'text', text: { content: '第一段' } });
    assert.deepEqual(server.webhookRequests[1].body, { msgtype: 'text', text: { content: '第二段' } });

    await assert.rejects(
        ch.def.send({ chatId: 'never-seen', kind: 'private', text: 'x' }),
        /no sessionWebhook for chat never-seen/,
    );

    // Expired sessionWebhook: rejected locally, webhook URL is not called.
    const expired = robotMessage({
        msgId: 'm-expired',
        conversationId: 'cid-expired',
        sessionWebhook: `${server.url}/webhook/expired`,
        sessionWebhookExpiredTime: Date.now() - 1000,
    });
    conn.sendJson(robotFrame(expired, { messageId: 'f-2' }));
    await waitFor(() => ch.receiveCalls.length === 2, { label: 'expired message receive' });
    await assert.rejects(
        ch.def.send({ chatId: 'cid-expired', kind: 'group', text: '过期回复' }),
        /sessionWebhook for chat cid-expired expired/,
    );
    assert.equal(server.webhookRequests.length, 2);
    await waitFor(() => alma.logText().includes('sessionWebhook for chat cid-expired expired at'), { label: 'expiry log' });

    // DingTalk refuses with errcode: logged, cache dropped, send rejects.
    server.webhookHandler = () => ({ status: 200, body: { errcode: 300001, errmsg: 'session expired' } });
    await assert.rejects(
        ch.def.send({ chatId: 'cid-group', kind: 'group', text: '第三段' }),
        /errcode=300001 session expired/,
    );
    await waitFor(() => alma.logText().includes('refused the reply: errcode=300001'), { label: 'errcode log' });
    server.webhookHandler = null;
    await assert.rejects(
        ch.def.send({ chatId: 'cid-group', kind: 'group', text: '第四段' }),
        /no sessionWebhook for chat cid-group/,
    );

    // HTTP failure: logged and rejected; a fresh message refreshes the cache.
    const fresh = robotMessage({
        msgId: 'm-2',
        conversationId: 'cid-group',
        sessionWebhook: webhookUrl,
        sessionWebhookExpiredTime: Date.now() + 600_000,
    });
    conn.sendJson(robotFrame(fresh, { messageId: 'f-3' }));
    await waitFor(() => ch.receiveCalls.length === 3, { label: 'fresh message receive' });
    server.webhookHandler = () => ({ status: 500, body: { errcode: 500, errmsg: 'boom' } });
    await assert.rejects(
        ch.def.send({ chatId: 'cid-group', kind: 'group', text: '第五段' }),
        /sessionWebhook answered HTTP 500/,
    );
    await waitFor(() => alma.logText().includes('answered HTTP 500'), { label: 'HTTP 500 log' });
    server.webhookHandler = null;
    await ch.def.send({ chatId: 'cid-group', kind: 'group', text: '第六段' });

    const logs = alma.logText();
    assert.match(logs, /sent reply to chat cid-group \(3 chars\)/);
    assert.equal(logs.includes(SECRET_A), false);
    assert.equal(logs.includes('session-group?'), false, 'webhook URLs are not logged');
});

test('restarts connections and channels when settings change, and closes everything on invalid JSON', async (t) => {
    const { server, alma } = await setup(t);
    await waitFor(() => server.openRequests.length === 2 && server.wsConnections.length === 2, { label: 'initial connections' });
    const [chA1, chB1] = alma.channels;
    const connA1 = server.connectionFor('ding-recruit');
    const connB1 = server.connectionFor('ding-hr');

    const next = [
        { name: '数字招聘助理', clientId: 'ding-recruit', clientSecret: SECRET_A },
        { name: '新HR助理', clientId: 'ding-new', clientSecret: SECRET_NEW },
    ];
    alma.setAccounts(next);

    assert.equal(chA1.disposed, true);
    assert.equal(chB1.disposed, true);
    assert.equal(alma.channels.length, 4);
    const chA2 = alma.channels[2];
    const chN2 = alma.channels[3];
    assert.equal(chA2.def.id, 'ding-recruit');
    assert.equal(chA2.disposed, false);
    assert.equal(chN2.def.id, 'ding-new');
    assert.equal(chN2.def.name, '新HR助理');

    await waitFor(() => server.openRequests.length === 4 && server.wsConnections.length === 4, { label: 'restarted connections' });
    await waitFor(() => connA1.closed && connB1.closed, { label: 'old sockets closed' });
    assert.equal(server.connectionsFor('ding-hr').length, 1, 'removed account gets no new connection');
    assert.equal(server.connectionsFor('ding-recruit').length, 2);
    assert.equal(server.connectionsFor('ding-new').length, 1);
    const connN2 = server.connectionFor('ding-new');

    await sleep(100);
    assert.equal(server.openRequests.length, 4, 'removed account does not reconnect');

    connN2.sendJson(robotFrame(robotMessage({
        msgId: 'm-new',
        conversationId: 'cid-new',
        conversationTitle: '新HR群',
        text: { content: '@新HR助理 hi' },
        isInAtList: true,
        sessionWebhook: `${server.url}/webhook/new`,
        sessionWebhookExpiredTime: Date.now() + 600_000,
    }), { messageId: 'f-new' }));
    await waitFor(() => chN2.receiveCalls.length === 1, { label: 'new channel receive' });
    assert.equal(chN2.receiveCalls[0].account, 'ding-new');
    assert.equal(chN2.receiveCalls[0].text, 'hi');
    assert.equal(chA2.receiveCalls.length, 0);

    // Invalid JSON: everything is disposed, nothing new is registered, error logged.
    alma.setAccounts('{not valid json');
    assert.equal(chA2.disposed, true);
    assert.equal(chN2.disposed, true);
    assert.equal(alma.activeChannels().length, 0);
    assert.match(alma.logText(), /accounts is not valid JSON/);
    await waitFor(() => connN2.closed || connN2.closedByClient, { label: 'connection closed after invalid settings' });
    await sleep(100);
    assert.equal(server.openRequests.length, 4);
    assert.equal(alma.logText().includes(SECRET_A), false);
    assert.equal(alma.logText().includes(SECRET_NEW), false);
});

test('dispose stops connections, disposes channels and ignores later settings changes', async (t) => {
    const { server, alma, handle } = await setup(t, [ACCOUNTS[0]]);
    await waitFor(() => server.wsConnections.length === 1, { label: 'connection' });
    const conn = server.connectionFor('ding-recruit');
    const ch = alma.channels[0];

    handle.dispose();
    assert.equal(ch.disposed, true);
    assert.equal(ch.disposeCount, 1);
    assert.equal(alma.isWatchDisposed(), true);
    await waitFor(() => conn.closedByClient || conn.closed, { label: 'socket closed on dispose' });
    assert.match(alma.logText(), /DingTalk channels disposed/);

    const opens = server.openRequests.length;
    const sockets = server.wsConnections.length;
    alma.setAccounts([ACCOUNTS[0], ACCOUNTS[1]]); // watch was disposed, must be ignored
    await sleep(120);
    assert.equal(server.openRequests.length, opens);
    assert.equal(server.wsConnections.length, sockets);
    assert.equal(alma.channels.length, 1);

    handle.dispose(); // idempotent
    assert.equal(ch.disposeCount, 1);
});
