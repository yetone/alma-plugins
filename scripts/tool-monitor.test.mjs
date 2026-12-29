// Run with Node 24+: node --test scripts/tool-monitor.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { activate } from '../plugins/tool-monitor/main.ts';

const call = (tool, id, state = 'output-available') => ({
    type: 'tool-' + tool, toolCallId: id, state,
});
const reply = (id, parts) => ({ id, role: 'assistant', parts });

async function host(t, history = {}, data = {}) {
    const handlers = new Map();
    const status = { show() {}, hide() {}, dispose() {} };
    const register = (name, fn) => {
        handlers.set(name, fn);
        return { dispose: () => handlers.delete(name) };
    };
    const noop = () => {};
    const plugin = await activate({
        logger: { info: noop, debug: noop, error: noop },
        ui: { createStatusBarItem: () => status, showConfirmDialog: async () => true, showNotification: noop },
        settings: { get: (_, fallback) => fallback, onDidChange: () => ({ dispose: noop }) },
        storage: { local: {
            get: async key => structuredClone(data[key]),
            set: async (key, value) => { data[key] = structuredClone(value); },
        } },
        chat: {
            listThreads: async () => Object.keys(history).map(id => ({ id })),
            getMessages: async id => (await history[id]).map(content => ({ role: content.role, content })),
        },
        commands: { register }, events: { on: register },
    });
    t.after(() => plugin.dispose());
    await new Promise(resolve => setImmediate(resolve));
    const select = threadId => handlers.get('thread.activated')({ threadId });
    select('a');
    return { status, select, handlers, dispose: plugin.dispose, receive: (message, threadId = 'a') =>
        handlers.get('chat.message.didReceive')?.({ threadId, message }) };
}

test('ACP: 35 completed calls survive replay, switching, restart and history reload', async t => {
    const history = {};
    const data = {};
    const h = await host(t, history, data);
    const parts = Array.from({ length: 35 }, (_, i) =>
        call(i < 12 ? 'run_code' : i < 34 ? 'bash' : 'read', String(i)));
    const msg = reply('m', parts);
    history.a = [msg];
    h.receive(msg);
    assert.equal(h.status.text, 'Tools: 35');
    assert.match(h.status.tooltip, /bash: 22 calls/);
    h.receive(msg);
    h.select('b');
    assert.equal(h.status.text, 'Tools: 0');
    h.select('a');
    assert.equal(h.status.text, 'Tools: 35');
    await h.handlers.get('toolMonitor.reloadHistorical')();
    assert.equal(h.status.text, 'Tools: 35');
    const next = await host(t, history, data);
    next.receive(msg);
    assert.equal(next.status.text, 'Tools: 35');
});

test('a new thread persists without requiring a manual history reload', async t => {
    const data = {};
    const h = await host(t, {}, data);
    const first = reply('first', [call('read', '1')]);
    const last = reply('last', [call('bash', '2')]);
    h.receive(first);
    h.receive(last);
    h.dispose();
    assert.ok(!h.handlers.has('chat.message.didReceive'));
    const next = await host(t, { a: [first, last] }, data);
    assert.equal(next.status.text, 'Tools: 2');
});

test('a reply received during history loading is counted once', async t => {
    const { promise, resolve } = Promise.withResolvers();
    const h = await host(t, { a: promise });
    const latest = reply('latest', [call('read', '2')]);
    h.receive(latest);
    resolve([reply('old', [{ type: 'tool-call', title: 'example' }]), latest]);
    await new Promise(done => setImmediate(done));
    assert.equal(h.status.text, 'Tools: 2');
    assert.match(h.status.tooltip, /execute: 1 calls/);
});

test('host events and message-only calls share a turn without double counting', async t => {
    const h = await host(t);
    const context = { threadId: 'a', messageId: 'a--m' };
    h.handlers.get('tool.didExecute')({ context, tool: 'read', duration: 10 });
    h.handlers.get('tool.onError')({ context, tool: 'write', duration: 5, error: Error('test') });
    assert.equal(h.status.text, 'Tools: 2 (1 failed)');
    h.receive(reply('m', [call('read', '1'), call('write', '2', 'output-error'), call('read', '3')]));
    assert.equal(h.status.text, 'Tools: 3 (1 failed)');
    h.receive(reply('next', [call('read', '1')]));
    assert.equal(h.status.text, 'Tools: 4 (1 failed)');
});

test('ignore incomplete and repeated parts, keep dynamic tool errors scoped to their thread', async t => {
    const h = await host(t);
    const part = { ...call('read', '1', 'output-error'), type: 'dynamic-tool', toolName: 'read' };
    const msg = reply('m', [call('read', '1', 'input-available'), part, part, call('read', '2', 'input-streaming')]);
    h.receive(msg, 'b');
    assert.equal(h.status.text, 'Tools: 0');
    h.select('b');
    assert.equal(h.status.text, 'Tools: 1 (1 failed)');
    const next = await host(t, { a: [msg] });
    assert.equal(next.status.text, 'Tools: 1 (1 failed)');
});
