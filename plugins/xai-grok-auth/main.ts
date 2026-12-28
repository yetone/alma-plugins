/**
 * xAI Grok Auth Plugin for Alma
 *
 * Enables using a SuperGrok subscription to access Grok models via OAuth,
 * mirroring OpenCode's built-in xai plugin: after login the standard xAI API
 * (https://api.x.ai/v1, OpenAI-compatible) is called with the subscription's
 * OAuth access token injected as the Bearer credential.
 *
 * DISCLAIMER: This plugin is for personal use with your own SuperGrok
 * subscription. Not for commercial resale or multi-user services.
 */

import type { PluginContext, PluginActivation } from 'alma-plugin-api';
import { TokenStore, type Account } from './lib/token-store';
import {
    getAuthorizationUrl,
    exchangeCodeForTokens,
    extractAccountClaims,
    OAUTH_PORT,
    OAUTH_CALLBACK_PATH,
    CORS_ORIGINS,
} from './lib/auth';
import { getActiveModels, buildModelsFromApiResponse, type XaiModel } from './lib/models';
import { fetchUserInfo, avatarUrlForEmail } from './lib/profile';
import { quotaFromHeaders } from './lib/rate-limits';
import type { XaiTokens } from './lib/types';

const XAI_BASE_URL = 'https://api.x.ai/v1';
const DUMMY_API_KEY = 'xai-oauth';

// Fetch resolves at headers, not at the end of an SSE response. Forward with
// backpressure; cancellation, abort and read errors must also release the slot.
function trackBody(response: Response, release: () => void, signal?: AbortSignal | null): Response {
    if (!response.body || signal?.aborted) {
        release();
        return response;
    }
    const reader = response.body.getReader();
    const finish = () => {
        signal?.removeEventListener('abort', finish);
        release();
    };
    signal?.addEventListener('abort', finish, { once: true });
    const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const chunk = await reader.read();
                if (chunk.done) {
                    finish();
                    controller.close();
                } else controller.enqueue(chunk.value);
            } catch (error) {
                finish();
                controller.error(error);
            }
        },
        cancel(reason) {
            finish();
            return reader.cancel(reason);
        },
    }, { highWaterMark: 0 });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export async function activate(context: PluginContext): Promise<PluginActivation> {
    const { logger, storage, providers, commands, ui } = context;
    const item = ui.createStatusBarItem({ id: 'accounts', alignment: 'left', priority: 10 });
    item.text = 'Grok';
    item.tooltip = 'Grok 全局模式 · 右侧图钉可固定此对话的账号';
    item.command = `${context.id}.switchAccount`;

    // Activation and provider initialization never warm up OAuth or the network.
    const store = new TokenStore(storage.secrets, (position, auto) => {
        item.text = !position ? 'Grok' : auto ? 'Grok 自动' : `Grok 全局 #${position}`;
    });

    const resolveProfile = async (tokens: XaiTokens) => {
        const info = await fetchUserInfo(tokens.access_token, logger);
        const claims = extractAccountClaims(tokens);
        const email = info?.email ?? claims.email;
        return {
            sub: info?.sub,
            email,
            name: info?.name ?? claims.name,
            picture: info?.picture ?? claims.picture ?? (email ? await avatarUrlForEmail(email) : null) ?? undefined,
        };
    };

    // SDK instances may outlive a switch. Resolve once per HTTP request, not
    // when configuring the SDK, then pin both the retry and quota to this session.
    const xaiFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const request = input instanceof Request ? input : undefined;
        const headers = new Headers(init?.headers ?? request?.headers);
        // Alma's streamTurn sets x-session-id to the originating threadId.
        // SDK creation has no thread context. Never infer one from UI focus.
        const session = headers.get('x-session-id')?.trim();
        const threadId = session && !session.includes(',') ? session : undefined;
        headers.delete('x-session-id');
        const { account, release } = await store.acquire(threadId);
        try {
            const response = await send(account, headers, input, init);
            return trackBody(response, release, init?.signal ?? request?.signal);
        } catch (error) {
            release();
            throw error;
        }
    };

    const send = async (active: Account, headers: Headers, input: RequestInfo | URL, init?: RequestInit) => {
        const accessToken = await store.access(active);
        headers.delete('x-api-key');
        headers.set('Authorization', `Bearer ${accessToken}`);
        store.check(active);
        let response = await globalThis.fetch(input, { ...init, headers });
        if (response.status === 401) {
            try {
                const newToken = await store.access(active, accessToken);
                store.check(active);
                headers.set('Authorization', `Bearer ${newToken}`);
                response = await globalThis.fetch(input, { ...init, headers });
            } catch {
                logger.warn('xAI refresh or retry failed; no account switch attempted');
            }
        }
        captureQuota(active, response);
        return response;
    };

    const captureQuota = (account: Account, response: Response): void => {
        try {
            const quota = quotaFromHeaders(response.headers, response.status);
            if (quota) void store.setQuota(account, quota).catch(() => {});
        } catch {
            // Quota capture must never interfere with the request path.
        }
    };

    const refreshQuota = async (account: Account): Promise<void> => {
        try {
            const accessToken = await store.access(account);
            store.check(account);
            const profile = await resolveProfile(account.record.tokens);
            await store.setProfile(account, profile);
            store.check(account);
            const response = await globalThis.fetch(`${XAI_BASE_URL}/models`, {
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            captureQuota(account, response);
        } catch {
            logger.warn('xAI profile or quota refresh failed');
        }
    };

    // =========================================================================
    // Model helpers
    // =========================================================================

    const toProviderModel = (model: XaiModel) => ({
        id: model.id,
        name: model.name,
        description: model.description,
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
        capabilities: {
            streaming: !model.imageOutput,
            reasoning: model.reasoning,
            functionCalling: !model.imageOutput,
            vision: model.vision,
            imageOutput: model.imageOutput,
        },
    });

    const fetchLiveModels = async (account: Account): Promise<XaiModel[]> => {
        const accessToken = await store.access(account);
        const headers = { Authorization: `Bearer ${accessToken}` };
        const fetchCatalog = async (endpoint: string): Promise<XaiModel[]> => {
            try {
                store.check(account);
                const response = await globalThis.fetch(`${XAI_BASE_URL}${endpoint}`, { headers });
                if (!response.ok) {
                    logger.warn(`xAI ${endpoint} returned ${response.status}`);
                    return [];
                }
                return buildModelsFromApiResponse(await response.json());
            } catch {
                logger.warn(`xAI ${endpoint} fetch failed`);
                return [];
            }
        };

        const [chatModels, imageModels] = await Promise.all([
            fetchCatalog('/language-models'),
            fetchCatalog('/image-generation-models'),
        ]);
        const merged = [...chatModels, ...imageModels];
        if (merged.length > 0) return merged;
        return fetchCatalog('/models');
    };

    // Keep the old model cache for the original account only. Local storage
    // holds model metadata, never account profiles, active IDs or credentials.
    const getModels = async () => {
        const { active } = await store.snapshot();
        const cached = active ? await storage.local.get<XaiModel[]>(active.catalogKey).catch(() => undefined) : undefined;
        return getActiveModels(Array.isArray(cached) ? cached : undefined).map(toProviderModel);
    };

    // The fixed callback port allows only one login. State and PKCE verifier
    // belong to this invocation, not a pair of shared persistent keys.
    let signingIn = false;
    const authenticate = async () => {
        if (signingIn) return { success: false, error: 'A login is already in progress.' };
        signingIn = true;
        try {
            const { url, verifier, state } = await getAuthorizationUrl();
            const result = await ui.startOAuthFlow({
                authUrl: url,
                callbackPort: OAUTH_PORT,
                callbackPath: OAUTH_CALLBACK_PATH,
                timeout: 300000,
                corsOrigins: CORS_ORIGINS,
            });
            if (!result?.code) return { success: false, error: 'Authorization cancelled or timed out' };
            if (result.state !== state) return { success: false, error: 'OAuth state mismatch - please try again' };
            const tokens = await exchangeCodeForTokens(result.code, verifier);
            await store.connect(tokens, await resolveProfile(tokens));
            ui.showNotification('已连接。点击输入框下方的 Grok 选择账号。', { type: 'success' });
            return { success: true };
        } catch {
            const message = 'Could not connect this SuperGrok account. Please retry.';
            ui.showError(message);
            return { success: false, error: message };
        } finally {
            signingIn = false;
        }
    };

    const remove = async (account: Account) => {
        await store.remove(account);
        await storage.local.delete(account.catalogKey).catch(() => logger.warn('Could not remove xAI model cache'));
        ui.showNotification('已移除所选 SuperGrok 账号', { type: 'info' });
    };

    const logout = async () => {
        const { accounts, active } = await store.snapshot();
        if (!active) return;
        if (accounts.length > 1) {
            ui.showWarning('有多个账号，请在提供商设置中按账号移除。');
            return;
        }
        if (await ui.showConfirmDialog('确定移除唯一的 SuperGrok 账号？')) await remove(active);
    };

    const providerDisposable = providers.register({
        id: 'xai-grok',
        icon: 'Grok',
        name: 'xAI Grok (SuperGrok)',
        description: 'Access Grok models via your SuperGrok subscription',
        authType: 'oauth',
        sdkType: 'openai-compatible',
        supportsMultiAccount: true,
        authenticate,
        logout,
        getModels,

        async isAuthenticated() {
            return !!(await store.snapshot()).active;
        },

        async getAccounts() {
            const { accounts, active } = await store.snapshot();
            return accounts.map((account, index) => {
                const profile = account.profile;
                const quota = account.record.quota;
                return {
                    id: account.id,
                    email: profile.email,
                    label: `${active === account ? '✓ ' : ''}#${index + 1} ${profile.name ?? 'SuperGrok'}`,
                    avatarUrl: profile.picture,
                    isRateLimited: quota?.rateLimitReached === true,
                    quota: quota ? { models: quota.models, lastUpdated: quota.lastUpdated } : undefined,
                };
            });
        },

        async removeAccount(id: string) {
            const account = (await store.snapshot()).accounts.find(a => a.id === id);
            if (!account) throw new Error('Select an existing SuperGrok account to remove.');
            await remove(account);
        },

        async refreshQuotas(id?: string) {
            const { accounts } = await store.snapshot();
            await Promise.all(accounts.filter(a => id === undefined || a.id === id).map(refreshQuota));
        },

        async fetchModels() {
            const { active } = await store.snapshot();
            if (active) {
                try {
                    const models = await fetchLiveModels(active);
                    store.check(active);
                    if (models.length) {
                        await storage.local.set(active.catalogKey, models).catch(() => logger.warn('Could not cache xAI models'));
                        if ((await store.snapshot()).active === active) return getActiveModels(models).map(toProviderModel);
                    }
                } catch {
                    logger.warn('Live xAI model catalog unavailable');
                }
            }
            return getModels();
        },

        async getSDKConfig() {
            return { apiKey: DUMMY_API_KEY, baseURL: XAI_BASE_URL, fetch: xaiFetch };
        },
    });

    const menu = async (threadId?: string) => {
        try {
            const { accounts, active, auto, pin, assigned } = await store.snapshot(threadId);
            if (!active) {
                ui.showNotification('请先到提供商设置中连接 SuperGrok 账号。', { type: 'info' });
                return;
            }
            const number = (id: string) => `#${accounts.findIndex(a => a.id === id) + 1}`;
            const current = pin ? `固定 ${number(pin)}` : !auto ? `跟随全局 ${number(active.id)}` :
                assigned ? `自动 ${number(assigned)}` : '首次请求时分配';
            const action = await ui.showQuickPick([
                ...(threadId ? [{ label: '固定此对话的账号', description: current, value: 'pin' }] : []),
                ...(pin ? [{ label: '取消此对话固定', description: '恢复跟随全局模式', value: 'unpin' }] : []),
                { label: `${auto ? '✓ ' : ''}自动分配`, description: '未固定的对话优先使用空闲账号，同一对话保持不变', value: 'auto' },
                { label: `${auto ? '' : '✓ '}全局手动切换`, description: `未固定的对话共用一个账号 · 全局 ${number(active.id)}`, value: 'manual' },
            ], { title: threadId ? `Grok · 此对话：${current}` : 'Grok · 全局模式（用输入框图钉固定此对话）' });
            if (action === 'auto') await store.select();
            else if (action === 'unpin' && threadId) await store.pin(threadId);
            else if (action === 'manual' || (action === 'pin' && threadId)) {
                const picked = await ui.showQuickPick(accounts.map((account, index) => ({
                    label: `#${index + 1} ${account.profile.email ?? account.profile.name ?? 'SuperGrok'}`,
                    description: account.id === pin ? '此对话固定' : account === active ? '全局账号' : undefined,
                    value: account.id,
                })), { title: action === 'pin' ? 'Grok · 固定此对话' : 'Grok · 全局手动切换' });
                const account = accounts.find(a => a.id === picked);
                if (!account) return;
                if (action === 'manual') await store.select(account);
                else if (threadId) await store.pin(threadId, account);
            } else return;
            ui.showNotification('Grok 设置已保存，新请求生效。', { type: 'success' });
        } catch {
            ui.showWarning('账号已变更或无法保存，请重新选择。');
        }
    };
    // Only toolbar callbacks receive the clicked conversation. A normal
    // status-bar command can also run from the palette, without a thread.
    const button = ui.createToolbarButton({
        id: 'routing', priority: 9, tooltip: 'Grok · 固定此对话或切换全局模式',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3h8l-1 9 3 3v1H6v-1l3-3zM12 16v6"/></svg>',
        onClick: ({ threadId }) => menu(threadId),
    });
    const deleted = context.events.on('thread.deleted', ({ threadId }) => {
        if (threadId) return store.forget(threadId).catch(() => logger.warn('Could not clear Grok conversation routing'));
    });
    const switchCommand = commands.register('switchAccount', {
        title: '切换 SuperGrok 账号',
        handler: () => menu(),
    });
    const loginCommand = commands.register('login', async () => {
        ui.showNotification('Use the provider settings to connect to xAI (SuperGrok)', { type: 'info' });
    });
    const logoutCommand = commands.register('logout', logout);
    const statusCommand = commands.register('status', async () => {
        const { accounts, active } = await store.snapshot();
        ui.showNotification(active ? `SuperGrok #${accounts.indexOf(active) + 1} / ${accounts.length}` : 'Not connected to xAI', {
            type: active ? 'success' : 'warning',
        });
    });
    item.show();
    logger.info('xAI Grok Auth plugin activated');

    return {
        async dispose() {
            const pending = store.close();
            providerDisposable.dispose();
            loginCommand.dispose();
            logoutCommand.dispose();
            statusCommand.dispose();
            switchCommand.dispose();
            deleted.dispose();
            button.dispose();
            item.dispose();
            await pending;
            logger.info('xAI Grok Auth plugin deactivated');
        },
    };
}
