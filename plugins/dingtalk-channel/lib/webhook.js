// DingTalk documents text messages up to 20,000 characters; leave a margin.
// Alma splits long answers to this length before calling send().
export const MAX_TEXT_LENGTH = 18000;

// sessionWebhookExpiredTime is normally present; DingTalk session webhooks
// live for 1.5 hours, so fall back to that when the field is missing.
const DEFAULT_TTL_MS = 90 * 60 * 1000;

const keyOf = (account, chatId) => `${account}\u0000${chatId}`;

/**
 * Caches the sessionWebhook of the most recent message of each chat. DingTalk
 * only lets a bot reply through the sessionWebhook of a message it received,
 * and that URL expires, so a chat must have written recently for a reply to
 * reach it.
 */
export class SessionWebhookStore {
    constructor({ logger = console, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
        this.logger = logger;
        this.fetchImpl = fetchImpl;
        this.now = now;
        this.webhooks = new Map();
    }

    put(account, chatId, url, expiredTime) {
        if (!url || typeof url !== 'string' || !chatId) return;
        const exp = Number(expiredTime);
        const expiresAt = Number.isFinite(exp) && exp > 0 ? exp : this.now() + DEFAULT_TTL_MS;
        this.webhooks.set(keyOf(account, chatId), { url, expiresAt });
    }

    clear() {
        this.webhooks.clear();
    }

    async send(account, chatId, text) {
        const key = keyOf(account, chatId);
        const entry = this.webhooks.get(key);
        if (!entry) {
            throw new Error(`no sessionWebhook for chat ${chatId} yet; it can only reply after the chat sent a message`);
        }
        if (entry.expiresAt <= this.now()) {
            this.webhooks.delete(key);
            const when = new Date(entry.expiresAt).toISOString();
            this.logger.warn(`sessionWebhook for chat ${chatId} expired at ${when}; reply dropped until the chat sends a new message`);
            throw new Error(`sessionWebhook for chat ${chatId} expired; waiting for a new message from it`);
        }

        let response;
        try {
            response = await this.fetchImpl(entry.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
            });
        } catch (error) {
            this.logger.warn(`sessionWebhook request for chat ${chatId} failed: ${error?.message || error}`);
            throw new Error(`sessionWebhook request failed: ${error?.message || error}`);
        }

        let bodyText = '';
        try {
            bodyText = await response.text();
        } catch {
            // An unreadable body is handled by the status check below.
        }
        let data = null;
        try {
            data = bodyText ? JSON.parse(bodyText) : null;
        } catch {
            // Non-JSON body: fall back to the HTTP status.
        }

        if (!response.ok) {
            const detail = data && typeof data === 'object' && data.errcode != null
                ? ` (errcode=${data.errcode} errmsg=${data.errmsg ?? ''})`
                : '';
            this.logger.warn(`sessionWebhook for chat ${chatId} answered HTTP ${response.status}${detail}`);
            if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410) {
                this.webhooks.delete(key);
            }
            throw new Error(`sessionWebhook answered HTTP ${response.status}`);
        }
        if (data && typeof data === 'object' && typeof data.errcode === 'number' && data.errcode !== 0) {
            this.logger.warn(`sessionWebhook for chat ${chatId} refused the reply: errcode=${data.errcode} errmsg=${data.errmsg ?? ''}`);
            this.webhooks.delete(key);
            throw new Error(`sessionWebhook refused the reply: errcode=${data.errcode} ${data.errmsg ?? ''}`.trim());
        }
        this.logger.info(`sent reply to chat ${chatId} (${text.length} chars)`);
    }
}
