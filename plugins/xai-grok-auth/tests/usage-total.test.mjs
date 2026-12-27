import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithStreamUsage } from '../lib/stream-usage.ts';

const url = 'https://api.x.ai/v1/chat/completions';
const init = { method: 'POST', body: JSON.stringify({ stream: true, messages: [] }) };
const event = (p, c, r, t, ending = '\n') => 'data: ' + JSON.stringify({
    choices: [], usage: { prompt_tokens: p, completion_tokens: c, total_tokens: t,
        prompt_tokens_details: { cached_tokens: 12 }, completion_tokens_details: { reasoning_tokens: r } }
}) + ending + ending;
async function run(text, sizes = [1, 3, 7, 31]) {
    const data = new TextEncoder().encode(text);
    let index = 0, step = 0, calls = 0;
    const body = new ReadableStream({
        pull(controller) {
            if (index === data.length) { controller.close(); return; }
            const end = Math.min(data.length, index + sizes[step++ % sizes.length]);
            controller.enqueue(data.subarray(index, end)); index = end;
        }
    });
    const response = await fetchWithStreamUsage(url, init, async () => {
        calls++;
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    const result = await response.text();
    assert.equal(calls, 1);
    return result;
}

test('normalizes observed xAI totals without adding cache twice', async () => {
    const out = await run(event(15563, 1, 33, 15597, '\r\n') + 'data: [DONE]\n\n');
    const usage = JSON.parse(out.split('\r\n')[0].slice(5)).usage;
    assert.equal(usage.completion_tokens, 34);
    assert.equal(usage.total_tokens, 15597);
    assert.equal(usage.completion_tokens_details.reasoning_tokens, 33);
    assert.equal(usage.prompt_tokens_details.cached_tokens, 12);
});

test('leaves already inclusive, inconsistent, missing and zero reasoning usage unchanged', async () => {
    for (const raw of [event(30, 20, 7, 50), event(30, 20, 7, 99), event(30, 20, 0, 50),
        'data: {"choices":[],"usage":{"total_tokens":50}}\n\n', 'data: invalid\n\n']) {
        assert.equal(await run(raw), raw);
    }
});

test('preserves other SSE bytes, Unicode, large lines and cumulative events', async () => {
    const other = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '测试'.repeat(30000) } }] }) + '\n\n';
    const out = await run(other + event(30, 1, 7, 38) + event(30, 2, 9, 41), [4093, 65537, 2]);
    assert.ok(out.startsWith(other));
    const lines = out.slice(other.length).split('\n').filter(x => x.startsWith('data:'));
    assert.equal(JSON.parse(lines[0].slice(5)).usage.completion_tokens, 8);
    assert.equal(JSON.parse(lines[1].slice(5)).usage.completion_tokens, 11);
});

test('does not change non-streaming or other providers', async () => {
    const raw = event(30, 1, 7, 38);
    for (const [target, options] of [['https://example.com/v1/chat/completions', init],
        [url, { ...init, body: JSON.stringify({ stream: false }) }]]) {
        const res = await fetchWithStreamUsage(target, options, async () => new Response(raw, { headers: { 'content-type': 'text/event-stream' } }));
        assert.equal(await res.text(), raw);
    }
});

test('propagates stream errors without replay', async () => {
    let calls = 0;
    const body = new ReadableStream({ start(c) { c.error(new Error('synthetic disconnect')); } });
    const res = await fetchWithStreamUsage(url, init, async () => {
        calls++; return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    await assert.rejects(res.text(), /synthetic disconnect/);
    assert.equal(calls, 1);
});

test('does not rewrite chunks carrying choices', async () => {
    const raw = event(30, 1, 7, 38).replace('"choices":[]', '"choices":[{"delta":{"content":"ok"}}]');
    assert.equal(await run(raw), raw);
});
