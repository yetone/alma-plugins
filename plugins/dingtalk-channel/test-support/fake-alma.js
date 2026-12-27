/** Poll until `predicate` returns truthy. */
export async function waitFor(predicate, { timeout = 3000, interval = 5, label = 'condition' } = {}) {
    const deadline = Date.now() + timeout;
    let lastError;
    for (;;) {
        try {
            const value = await predicate();
            if (value) return value;
        } catch (error) {
            lastError = error;
        }
        if (Date.now() >= deadline) {
            throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
        }
        await new Promise((resolve) => setTimeout(resolve, interval));
    }
}

export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export const ROBOT_TOPIC = '/v1.0/im/bot/messages/get';

export function robotMessage(overrides = {}) {
    return {
        msgId: 'msg-1',
        conversationId: 'cid-group',
        conversationType: '2',
        conversationTitle: '研发群',
        msgtype: 'text',
        text: { content: '@数字招聘助理 你好' },
        senderId: '$:LWCP_v1:$sender',
        senderStaffId: 'staff-1',
        senderNick: '张三',
        isInAtList: true,
        sessionWebhook: 'http://127.0.0.1:1/webhook/default',
        sessionWebhookExpiredTime: Date.now() + 3600_000,
        ...overrides,
    };
}

export function robotFrame(message, { type = 'CALLBACK', messageId = 'frame-1', topic = ROBOT_TOPIC } = {}) {
    return {
        specVersion: '1.0',
        type,
        headers: { messageId, topic, contentType: 'application/json' },
        data: JSON.stringify(message),
    };
}

export function systemFrame(topic, data = '{}') {
    return { specVersion: '1.0', type: 'SYSTEM', headers: { topic }, data };
}

/** Minimal fake of the parts of Alma's PluginContext this plugin uses. */
export function createFakeAlma(initialAccounts = '[]') {
    const state = {
        accounts: typeof initialAccounts === 'string' ? initialAccounts : JSON.stringify(initialAccounts),
        changeCb: null,
        watchDisposed: false,
    };
    const channels = [];
    const logs = [];

    const fmt = (value) => {
        if (typeof value === 'string') return value;
        if (value instanceof Error) return value.message;
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    };
    const record = (level) => (...args) => logs.push({ level, text: args.map(fmt).join(' ') });
    const logger = {
        info: record('info'),
        warn: record('warn'),
        error: record('error'),
        debug: record('debug'),
    };

    const context = {
        channels: {
            register(definition) {
                const channel = {
                    def: definition,
                    disposed: false,
                    disposeCount: 0,
                    receiveCalls: [],
                    receiveResult: 'queued',
                    dispose() {
                        channel.disposed = true;
                        channel.disposeCount += 1;
                    },
                    async receive(message) {
                        channel.receiveCalls.push(message);
                        return channel.receiveResult;
                    },
                };
                channels.push(channel);
                return channel;
            },
        },
        settings: {
            get(key, fallback) {
                if (key === 'accounts') return state.accounts;
                return fallback;
            },
            onDidChange(callback) {
                state.changeCb = callback;
                return {
                    dispose() {
                        state.watchDisposed = true;
                        state.changeCb = null;
                    },
                };
            },
        },
        logger,
    };

    return {
        context,
        channels,
        logs,
        logText: () => logs.map((entry) => entry.text).join('\n'),
        setAccounts(next) {
            state.accounts = typeof next === 'string' ? next : JSON.stringify(next);
            state.changeCb?.();
        },
        isWatchDisposed: () => state.watchDisposed,
        activeChannels: () => channels.filter((c) => !c.disposed),
    };
}
