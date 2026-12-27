import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithStreamUsage } from '../lib/stream-usage.ts';

const endpoint = 'https://api.x.ai/v1/chat/completions';
const body = JSON.stringify({ model: 'test', stream: true, messages: [], tools: [{ type: 'function' }] });
const init = { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '1', 'x-test': 'yes' }, body };
const response = (status, text = '') => new Response(text, { status });

test('adds usage to streaming xAI chat while preserving tools and headers', async () => {
    let calls = 0;
    const result = await fetchWithStreamUsage(endpoint, init, async (url, options) => {
        calls++;
        assert.equal(url, endpoint);
        assert.deepEqual(JSON.parse(options.body), { ...JSON.parse(body), stream_options: { include_usage: true } });
        assert.equal(options.headers.get('x-test'), 'yes');
        assert.equal(options.headers.has('content-length'), false);
        return response(200, 'data: [DONE]\n\n');
    });
    assert.equal(result.status, 200);
    assert.equal(calls, 1);
    assert.equal(init.body, body);
});

test('leaves non-streaming and unrelated requests unchanged', async () => {
    for (const [url, options] of [
        [endpoint, { ...init, body: JSON.stringify({ stream: false }) }],
        ['https://example.com/v1/chat/completions', init],
        ['https://api.x.ai/v1/models', { method: 'GET' }],
        [endpoint, { ...init, body: 'not-json' }],
        [endpoint, { ...init, body: JSON.stringify({ stream: true, stream_options: 'invalid' }) }],
        [endpoint, { ...init, body: JSON.stringify({ stream: true, stream_options: { include_usage: true } }) }],
    ]) {
        await fetchWithStreamUsage(url, options, async (_url, actual) => {
            assert.equal(actual, options);
            return response(200);
        });
    }
});

test('preserves other stream options', async () => {
    await fetchWithStreamUsage(endpoint, { ...init, body: JSON.stringify({ stream: true, stream_options: { other: 1 } }) }, async (_url, actual) => {
        assert.deepEqual(JSON.parse(actual.body).stream_options, { other: 1, include_usage: true });
        return response(200);
    });
});

test('retries once only after explicit stream option rejection', async () => {
    const requests = [];
    const result = await fetchWithStreamUsage(endpoint, init, async (_url, options) => {
        requests.push(options);
        return requests.length === 1
            ? response(400, '{"error":{"message":"stream_options is unsupported"}}')
            : response(200, 'data: [DONE]\n\n');
    });
    assert.equal(result.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(requests[1], init);
});

test('does not replay success, unrelated errors, authentication errors, or network failures', async () => {
    for (const [status, message] of [[200, 'unsupported stream_options'], [400, 'invalid model'], [401, 'stream_options unsupported'], [500, 'stream_options unsupported']]) {
        let calls = 0;
        const result = await fetchWithStreamUsage(endpoint, init, async () => {
            calls++;
            return response(status, message);
        });
        assert.equal(result.status, status);
        assert.equal(calls, 1);
    }
    let calls = 0;
    await assert.rejects(fetchWithStreamUsage(endpoint, init, async () => {
        calls++;
        throw new Error('disconnected');
    }), /disconnected/);
    assert.equal(calls, 1);
});

test('preserves multi-turn context, cancellation and proxy options', async () => {
    const signal = new AbortController().signal;
    const dispatcher = {};
    const messages = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' }];
    await fetchWithStreamUsage(endpoint, { ...init, signal, dispatcher, body: JSON.stringify({ stream: true, messages }) }, async (_url, actual) => {
        assert.equal(actual.signal, signal);
        assert.equal(actual.dispatcher, dispatcher);
        assert.deepEqual(JSON.parse(actual.body).messages, messages);
        assert.equal(JSON.parse(actual.body).stream_options.include_usage, true);
        return response(200);
    });
});

test('handles explicit 422 rejection without replaying the fallback', async () => {
    let calls = 0;
    const result = await fetchWithStreamUsage(endpoint, init, async () => {
        calls++;
        return response(422, '{"error":{"message":"include_usage is not supported"}}');
    });
    assert.equal(calls, 2);
    assert.equal(result.status, 422);
});
