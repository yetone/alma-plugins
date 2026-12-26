import { expect, mock, spyOn, test } from 'bun:test';

mock.module('../lib/codex-instructions', () => ({
    getCodexInstructions: async () => 'Test instructions',
}));

const { activate } = await import('../main');
const cases = [
    {
        name: 'Go bridge with a full provider ID',
        bytes: true,
        model: 'plugin:openai-codex-auth:openai-codex:gpt-6.2-sol-high',
        effort: 'high',
    },
    {
        name: 'Go bridge with a shortened provider ID',
        bytes: true,
        model: 'openai-codex-auth:openai-codex:gpt-6.2-sol-high',
        effort: 'high',
    },
    {
        name: 'Node SDK with a full provider ID',
        bytes: false,
        model: 'plugin:openai-codex-auth:openai-codex:gpt-6.2-sol-high',
        effort: 'high',
    },
    {
        name: 'Node SDK with an unqualified base model',
        bytes: false,
        model: 'gpt-6.2-sol',
        effort: 'low',
    },
];

for (const { name, bytes, model, effort } of cases) {
    test(name, async () => {
        const disposable = { dispose() {} };
        const account = { id: 'fake', tokens: { access_token: 'fake', expires_at: Date.now() + 3_600_000 } };
        let provider: { getSDKConfig(): Promise<{ baseURL: string; fetch: typeof fetch }> } | undefined;

        const context = {
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            storage: {
                local: { get: async () => undefined },
                secrets: {
                    get: async (key: string) => key === 'codex_accounts_v2' ? JSON.stringify({ fake: account }) : 'fake',
                },
            },
            providers: { register(value: typeof provider) { provider = value; return disposable; } },
            commands: { register: () => disposable },
            settings: { get: () => false },
        } as unknown as Parameters<typeof activate>[0];

        const plugin = await activate(context);
        const upstream = spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
        );
        try {
            if (!provider) throw new Error('Codex provider was not registered');
            const sdk = await provider.getSDKConfig();
            const json = JSON.stringify({
                model,
                stream: true,
                input: [{ role: 'user', content: 'hello' }],
                reasoning: { effort: 'low' },
            });
            const body = bytes ? new TextEncoder().encode(json) : json;
            await sdk.fetch(sdk.baseURL + '/responses', { method: 'POST', body });

            expect(upstream).toHaveBeenCalledTimes(1);
            const [url, options] = upstream.mock.calls[0];
            expect(String(url)).toEndWith('/codex/responses');
            expect(typeof options?.body).toBe('string');
            expect(JSON.parse(options?.body as string)).toMatchObject({
                model: 'gpt-6.2-sol',
                reasoning: { effort },
                instructions: 'Test instructions',
                store: false,
            });
        } finally {
            upstream.mockRestore();
            plugin.dispose();
        }
    });
}
