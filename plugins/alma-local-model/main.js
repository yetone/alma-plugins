// Alma calls getModels() whenever it needs a model's context size, so asking the server right there is enough:
// no timer and no background process. The id stays "current", so chats and bots never need to be changed.
const ALIAS = 'current';
const DEFAULT_URL = 'http://127.0.0.1:8080/v1';
const FRESH_MS = 2000; // Alma asks several times in one turn: ask the server once
const TIMEOUT_MS = 1500;

const positive = (...values) => values.find((v) => Number.isInteger(v) && v > 0);

/** The loaded model in a /v1/models answer, or null when there is none or it cannot be told. */
export function loadedModel(body) {
    const all = Array.isArray(body?.data) ? body.data.filter((m) => typeof m?.id === 'string' && m.id) : [];
    const loaded = all.filter((m) => m.status?.value === 'loaded');
    const model = loaded[0] ?? (all.length === 1 && all[0].status?.value === undefined ? all[0] : null);
    if (!model) return null;
    const input = model.architecture?.input_modalities;
    return {
        id: model.id,
        context: positive(model.context_length, model.max_model_len, model.max_context_length, model.meta?.n_ctx),
        vision: Array.isArray(input) ? input.includes('image') : undefined,
    };
}

export async function activate(context) {
    const url = () => String(context.settings.get('url', DEFAULT_URL)).trim().replace(/\/+$/, '');
    let last = await context.storage.local.get('last', null); // the model seen last, kept while the server is down
    let online = false;
    let askedAt = 0;
    let askedUrl = '';
    let asking = null;

    async function ask() {
        const base = url();
        if (base === askedUrl && Date.now() - askedAt < FRESH_MS) return;
        let found = null;
        try {
            const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (res.ok) found = loadedModel(await res.json());
        } catch {
            // stopped or still loading
        }
        online = found !== null;
        askedUrl = base;
        askedAt = Date.now();
        if (found && JSON.stringify(found) !== JSON.stringify(last)) {
            last = found;
            context.logger.info(`${found.id}, context ${found.context ?? 'unknown'}`);
            await context.storage.local.set('last', found);
        }
    }
    const refresh = () => (asking ??= ask().finally(() => { asking = null; }));

    async function getModels() {
        await refresh();
        const model = {
            id: ALIAS,
            name: `${ALIAS} · ${online ? last.id : 'not running'}`,
            capabilities: {
                streaming: true,
                functionCalling: true,
                reasoning: true,
                reasoningLevels: ['low', 'medium', 'high', 'max'],
                ...(last?.vision === undefined ? {} : { vision: last.vision }),
            },
        };
        if (last?.context) model.contextWindow = last.context;
        return [model];
    }

    /** Some servers refuse a name they do not know: send the real one instead of "current". */
    async function send(input, init) {
        if (typeof init?.body === 'string') {
            await refresh();
            const body = JSON.parse(init.body);
            if (online && body.model === ALIAS) init = { ...init, body: JSON.stringify({ ...body, model: last.id }) };
        }
        return fetch(input, init);
    }

    const provider = await context.providers.register({
        id: 'local',
        name: 'Local Model',
        authType: 'none',
        sdkType: 'openai-compatible',
        isAuthenticated: async () => true,
        getModels,
        getSDKConfig: async () => ({ apiKey: 'local', baseURL: url(), fetch: send }),
    });
    return { dispose: () => provider?.dispose?.() };
}
