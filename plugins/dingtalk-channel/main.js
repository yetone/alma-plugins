import { parseAccounts } from './lib/accounts.js';
import { mapRobotMessage } from './lib/message.js';
import { DingTalkStreamClient } from './lib/stream.js';
import { MAX_TEXT_LENGTH, SessionWebhookStore } from './lib/webhook.js';

/**
 * Alma plugin entry point. One Alma channel is registered per enabled
 * DingTalk app so the user can allow different chats and bind different bots
 * to each app in Settings → Channels → Plugins.
 */
export async function activate(context) {
    return startPlugin(context);
}

/**
 * `options` is only for tests (fake gateway URL, fast reconnect timers);
 * Alma calls activate() without it.
 */
export function startPlugin({ channels, settings, logger }, options = {}) {
    let current = null;
    let disposed = false;

    function stopCurrent() {
        if (!current) return;
        const old = current;
        current = null;
        for (const client of old.clients) {
            try {
                client.stop();
            } catch (error) {
                logger.warn(`could not stop a DingTalk connection: ${error?.message || error}`);
            }
        }
        for (const channel of old.channels) {
            try {
                channel.dispose();
            } catch (error) {
                logger.warn(`could not dispose a channel: ${error?.message || error}`);
            }
        }
        old.webhooks.clear();
    }

    function start() {
        if (disposed) return;
        stopCurrent();
        const accounts = parseAccounts(settings.get('accounts', '[]'), logger);
        const state = {
            clients: [],
            channels: [],
            webhooks: new SessionWebhookStore({ logger, fetchImpl: options.fetchImpl, now: options.now }),
        };
        current = state;
        if (accounts.length === 0) {
            logger.info('no enabled DingTalk accounts configured (Settings → Plugins → DingTalk Channels → Configuration)');
            return;
        }

        for (const account of accounts) {
            let channel;
            try {
                channel = channels.register({
                    id: account.channelId,
                    name: account.name,
                    maxLength: MAX_TEXT_LENGTH,
                    async send(message) {
                        logger.info(`[${account.name}] sending reply to ${message.kind} chat ${message.chatId} (${message.text.length} chars)`);
                        await state.webhooks.send(account.channelId, String(message.chatId), message.text);
                    },
                });
            } catch (error) {
                logger.error(`[${account.name}] could not register channel "${account.channelId}": ${error?.message || error}`);
                continue;
            }
            state.channels.push(channel);

            const client = new DingTalkStreamClient({
                name: account.name,
                clientId: account.clientId,
                clientSecret: account.clientSecret,
                logger,
                openUrl: options.openUrl,
                fetchImpl: options.fetchImpl,
                WebSocketImpl: options.WebSocketImpl,
                reconnectBaseMs: options.reconnectBaseMs,
                reconnectMaxMs: options.reconnectMaxMs,
                random: options.random,
                onRobotMessage: async (raw, frame) => {
                    if (raw && typeof raw === 'object' && raw.conversationId && typeof raw.sessionWebhook === 'string') {
                        state.webhooks.put(account.channelId, String(raw.conversationId), raw.sessionWebhook, raw.sessionWebhookExpiredTime);
                    }
                    const mapped = mapRobotMessage(raw, account.channelId);
                    if (mapped.skipped) {
                        logger.warn(`[${account.name}] skipped robot message ${raw?.msgId ?? frame?.headers?.messageId ?? '?'}: ${mapped.skipped}`);
                        return;
                    }
                    const message = mapped.message;
                    try {
                        const result = await channel.receive(message);
                        const sender = message.sender.name || message.sender.id;
                        logger.info(`[${account.name}] message ${message.id} from ${sender} in ${message.kind} chat ${message.chatId}: ${result}`);
                        if (result === 'waiting') {
                            logger.info(`[${account.name}] allow this chat in Settings → Channels → Plugins, then send the message again`);
                        }
                    } catch (error) {
                        logger.warn(`[${account.name}] receive() failed for message ${message.id}: ${error?.message || error}`);
                    }
                },
            });
            state.clients.push(client);
            client.start();
        }
        logger.info(`started ${accounts.length} DingTalk account(s): ${accounts.map(a => a.name).join(', ')}`);
    }

    const watch = settings.onDidChange?.(() => {
        if (disposed) return;
        logger.info('settings changed; restarting DingTalk connections');
        start();
    });
    start();

    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            try {
                watch?.dispose?.();
            } catch {
                // Nothing left to unwatch.
            }
            stopCurrent();
            logger.info('DingTalk channels disposed');
        },
    };
}
