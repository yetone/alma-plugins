type Fetch = typeof globalThis.fetch;

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only the JSON chat-completions request sent by this plugin is changed.
function withStreamUsage(input: RequestInfo | URL, init?: RequestInit): RequestInit | undefined {
    if (input instanceof Request || !init || init.method?.toUpperCase() !== 'POST' || typeof init.body !== 'string') return init;
    let url: URL;
    try {
        url = new URL(String(input));
    } catch {
        return init;
    }
    if (url.origin !== 'https://api.x.ai' || url.pathname !== '/v1/chat/completions') return init;
    let body: unknown;
    try {
        body = JSON.parse(init.body);
    } catch {
        return init;
    }
    if (!isObject(body) || body.stream !== true) return init;
    if (body.stream_options != null && !isObject(body.stream_options)) return init;
    const options = isObject(body.stream_options) ? body.stream_options : {};
    if (options.include_usage === true) return init;
    const headers = new Headers(init.headers);
    headers.delete('content-length');
    return {
        ...init,
        headers,
        body: JSON.stringify({ ...body, stream_options: { ...options, include_usage: true } }),
    };
}

// Inspect only a bounded error prefix. Nothing from the response is logged.
async function rejectsStreamUsage(response: Response): Promise<boolean> {
    if (response.status !== 400 && response.status !== 422) return false;
    const reader = response.clone().body?.getReader();
    if (!reader) return false;
    const decoder = new TextDecoder();
    let text = '';
    try {
        while (text.length < 4096) {
            const { done, value } = await reader.read();
            if (done) break;
            text += decoder.decode(value.subarray(0, 4096), { stream: true });
        }
    } catch {
        return false;
    } finally {
        void reader.cancel().catch(() => {});
    }
    return /stream_options|include_usage/i.test(text)
        && /unsupported|not supported|unrecognized|unknown|not allowed|not permitted|invalid|unexpected|extra inputs?/i.test(text);
}

// Retry only an explicit parameter rejection. Successful requests are never replayed.
export async function fetchWithStreamUsage(
    input: RequestInfo | URL,
    init?: RequestInit,
    send: Fetch = globalThis.fetch,
): Promise<Response> {
    const updated = withStreamUsage(input, init);
    const response = await send(input, updated);
    if (updated !== init && await rejectsStreamUsage(response)) {
        void response.body?.cancel().catch(() => {});
        return isXaiChatStream(input, init) ? normalizeXaiStream(await send(input, init)) : send(input, init);
    }
    return isXaiChatStream(input, init) ? normalizeXaiStream(response) : response;
}

// xAI may report visible completion tokens separately from reasoning tokens.
// Normalize only when the provider's total proves that exact relationship.
function isXaiChatStream(input: RequestInfo | URL, init?: RequestInit): boolean {
    if (input instanceof Request || init?.method?.toUpperCase() !== 'POST' || typeof init.body !== 'string') return false;
    try {
        const url = new URL(String(input));
        const body: unknown = JSON.parse(init.body);
        return url.origin === 'https://api.x.ai' && url.pathname === '/v1/chat/completions'
            && isObject(body) && body.stream === true;
    } catch {
        return false;
    }
}

function normalizeUsageLine(bytes: Uint8Array): Uint8Array {
    const decoder = new TextDecoder();
    const line = decoder.decode(bytes);
    if (!line.startsWith('data:') || !line.includes('"reasoning_tokens"') || !line.includes('"total_tokens"')) return bytes;
    const ending = line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : '';
    if (!ending) return bytes;
    try {
        const event: unknown = JSON.parse(line.slice(5, -ending.length).trim());
        if (!isObject(event) || !Array.isArray(event.choices) || event.choices.length !== 0 || !isObject(event.usage)) return bytes;
        const usage = event.usage;
        if (!isObject(usage.completion_tokens_details)) return bytes;
        const p = usage.prompt_tokens;
        const c = usage.completion_tokens;
        const r = usage.completion_tokens_details.reasoning_tokens;
        const t = usage.total_tokens;
        const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
        if (!valid(p) || !valid(c) || !valid(r) || !valid(t) || r === 0
            || !Number.isSafeInteger(p + c + r) || t !== p + c + r || t === p + c) return bytes;
        usage.completion_tokens = c + r;
        return new TextEncoder().encode('data: ' + JSON.stringify(event) + ending);
    } catch {
        return bytes;
    }
}

// Buffer at most one bounded SSE line. Larger lines pass through unchanged.
// The Alma bridge uses the response status, headers and body.
function normalizeXaiStream(response: Response): Response {
    if (!response.ok || !response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) return response;
    const maxLine = 65536;
    let pending: Uint8Array[] = [];
    let size = 0;
    let passthrough = false;
    function joined(): Uint8Array {
        if (pending.length === 1) return pending[0];
        const out = new Uint8Array(size);
        let offset = 0;
        for (const part of pending) { out.set(part, offset); offset += part.length; }
        return out;
    }
    function segment(part: Uint8Array, newline: boolean, controller: TransformStreamDefaultController<Uint8Array>) {
        if (passthrough) {
            controller.enqueue(part);
            if (newline) passthrough = false;
            return;
        }
        if (size + part.length > maxLine) {
            if (size) controller.enqueue(joined());
            pending = []; size = 0;
            controller.enqueue(part);
            passthrough = !newline;
            return;
        }
        pending.push(part);
        size += part.length;
        if (newline) {
            controller.enqueue(normalizeUsageLine(joined()));
            pending = []; size = 0;
        }
    }
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            let start = 0;
            for (let i = 0; i < chunk.length; i++) {
                if (chunk[i] !== 10) continue;
                segment(chunk.subarray(start, i + 1), true, controller);
                start = i + 1;
            }
            if (start < chunk.length) segment(chunk.subarray(start), false, controller);
        },
        flush(controller) {
            if (size) controller.enqueue(joined());
        },
    }));
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
