import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { activate, loadedModel } from '../main.js';

const strata = (id, ctx, value = 'loaded') => ({ data: [{ id, context_length: ctx, status: { value }, architecture: { input_modalities: ['text', 'image'] } }] });

test('reads the formats of different servers', () => {
    assert.deepEqual(loadedModel(strata('a', 131072)), { id: 'a', context: 131072, vision: true });
    assert.deepEqual(loadedModel({ data: [{ id: 'v', max_model_len: 32768 }] }), { id: 'v', context: 32768, vision: undefined });
    assert.deepEqual(loadedModel({ data: [{ id: 'l', meta: { n_ctx: 8192, n_ctx_train: 131072 } }] }), { id: 'l', context: 8192, vision: undefined });
    assert.equal(loadedModel({ data: [{ id: 'x', status: { value: 'unloaded' } }, { id: 'y', status: { value: 'loaded' } }] }).id, 'y');
});

test('says nothing when it cannot tell', () => {
    for (const body of [null, {}, { data: [] }, { data: [{ id: 'a' }, { id: 'b' }] }, strata('a', 1, 'loading')]) assert.equal(loadedModel(body), null);
    assert.equal(loadedModel({ data: [{ id: 'a', context_length: 0 }] }).context, undefined);
});

test('follows the server and sends the real name', async (t) => {
    let models = strata('a', 131072);
    const got = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; }).on('end', () => {
            if (req.method === 'POST') got.push(JSON.parse(body).model);
            res.writeHead(models ? 200 : 503).end(JSON.stringify(models));
        });
    }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    t.after(() => server.close());
    let now = 1e6;
    t.mock.method(Date, 'now', () => now);
    const store = {};
    let def;
    let redraws = 0;
    const hooks = {};
    const plugin = await activate({
        settings: { get: () => `http://127.0.0.1:${server.address().port}/v1/` },
        storage: { local: { get: async (k, d) => store[k] ?? d, set: async (k, v) => { store[k] = v; } } },
        logger: { info() {}, warn(m) { throw new Error(m); } },
        events: { on: (name, fn) => { hooks[name] = fn; return { dispose() { delete hooks[name]; } }; } },
        providers: { register: (d) => {
            if (d.id === 'refresh') return { dispose() { redraws++; } };
            def = d;
            return { dispose() {} };
        } },
    });
    const look = async () => { now += 5000; const [m] = await def.getModels(); return [m.id, m.name, m.contextWindow, m.capabilities.vision]; };
    assert.deepEqual(await look(), ['current', 'current · a', 131072, true]);
    models = strata('b', 262144);
    assert.deepEqual(await look(), ['current', 'current · b', 262144, true]);
    const sdk = await def.getSDKConfig();
    await sdk.fetch(`${sdk.baseURL}/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'current' }) });
    assert.deepEqual(got, ['b']);
    models = null;
    assert.deepEqual(await look(), ['current', 'current · not running', 262144, true]);
    assert.equal(redraws, 2); // a -> b -> not running; the first look needs none
    await look();
    assert.equal(redraws, 2);

    models = strata('c', 65536);
    now += 5000;
    assert.equal(hooks['thread.activated'](), undefined); // returns at once
    for (let i = 0; i < 100 && redraws < 3; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(redraws, 3);
    assert.equal(store.last.id, 'c');
    plugin.dispose();
    assert.deepEqual(hooks, {});
});
