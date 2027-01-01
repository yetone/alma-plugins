import { LocalQrBindServer, openUrlInBrowser } from './src/qr-server.ts';
import { MAX_MEDIA_BYTES, MAX_TEXT_CHARS, QQBotClient, QQGateway } from './src/qq-api.ts';

const SECRET_KEY = 'clientSecret';

export async function activate(context: any) {
  let gateway: QQGateway | null = null;
  let client: QQBotClient | null = null;
  let channel: any = null;
  let statusText = '未配置';
  const waitingNotified = new Set<string>();
  const qrServer = new LocalQrBindServer();

  async function readConfig() {
    const appId = String(context.settings.get('appId', '') || '').trim();
    const secretFromStore = String((await context.storage?.secrets?.get?.(SECRET_KEY)) || '').trim();
    const secretFromSettings = String(context.settings.get('clientSecret', '') || '').trim();
    const clientSecret = secretFromStore || secretFromSettings;
    const allowGroup = context.settings.get('allowGroup', true) !== false;
    const ffmpegPath = String(context.settings.get('ffmpegPath', '') || '').trim() || undefined;
    return { appId, clientSecret, allowGroup, ffmpegPath };
  }

  async function saveCredentials(appId: string, clientSecret: string) {
    await context.settings.update('appId', appId);
    if (context.storage?.secrets?.set) {
      await context.storage.secrets.set(SECRET_KEY, clientSecret);
    } else {
      await context.settings.update('clientSecret', clientSecret);
    }
  }

  function registerChannel() {
    if (channel || !context.channels?.register) return;
    channel = context.channels.register({
      id: 'qq',
      name: 'QQ 官方机器人',
      maxLength: MAX_TEXT_CHARS,
      accepts: ['image', 'file', 'voice', 'video'],
      maxBytes: MAX_MEDIA_BYTES,
      async send(outgoing: {
        chatId: string;
        kind: 'private' | 'group';
        text: string;
        attachments?: Array<{
          kind: 'image' | 'file' | 'voice' | 'video';
          name: string;
          read(): Promise<Uint8Array>;
        }>;
        replyTo?: string;
      }) {
        if (!client) {
          throw new Error('QQ 机器人尚未配置，请运行「QQ：扫码一键绑定机器人」完成绑定');
        }
        const caption = String(outgoing.text || '').trim();
        if (caption) {
          await client.sendText(outgoing.kind, outgoing.chatId, caption, outgoing.replyTo);
        }
        for (const att of outgoing.attachments || []) {
          const bytes = await att.read();
          await client.sendMedia(outgoing.kind, outgoing.chatId, att.kind, bytes, att.name, outgoing.replyTo);
        }
      },
    });
  }

  async function startGateway() {
    if (gateway) {
      gateway.stop();
      gateway = null;
    }
    const cfg = await readConfig();
    if (!cfg.appId || !cfg.clientSecret) {
      client = null;
      statusText = '未配置';
      return false;
    }

    registerChannel();
    client = new QQBotClient({ appId: cfg.appId, clientSecret: cfg.clientSecret }, context.logger, cfg.ffmpegPath);

    gateway = new QQGateway({
      client,
      logger: context.logger,
      allowGroup: cfg.allowGroup,
      onStatus: (s) => {
        statusText = s;
      },
      onMessage: (msg) => {
        if (!channel) return;
        void (async () => {
          const result = await channel.receive({
            id: msg.id,
            chatId: msg.chatId,
            chatName: msg.chatName,
            kind: msg.kind,
            sender: { id: msg.senderId, name: msg.senderName },
            text: msg.text || undefined,
            attachments: msg.attachments.length > 0 ? msg.attachments : undefined,
            mentioned: msg.mentioned,
          });
          if (result === 'queued' && msg.kind === 'private') {
            void client?.sendTyping(msg.chatId, msg.id);
          } else if (result === 'waiting' && !waitingNotified.has(msg.chatId)) {
            waitingNotified.add(msg.chatId);
            context.ui?.showNotification?.(
              `收到新的 QQ 会话「${msg.chatName}」，请到「设置 → 通道 → 插件 → QQ 官方机器人」允许并勾选 This is me。`,
              { type: 'info', duration: 8000 },
            );
          }
        })().catch((err) => {
          context.logger.error('[alma-qq] channel.receive error:', err);
        });
      },
    });

    await gateway.start();
    return true;
  }

  async function configureManual() {
    const cur = await readConfig();
    const appId = await context.ui?.showInputBox?.({
      title: 'QQ 官方机器人 · 设置 AppID',
      prompt: '请输入 QQ 开放平台（q.qq.com）的 AppID',
      value: cur.appId,
      placeholder: '例如 102xxxxxx',
    });
    if (!appId) return;

    const secret = await context.ui?.showInputBox?.({
      title: 'QQ 官方机器人 · 设置 ClientSecret',
      prompt: '请输入 ClientSecret（将加密存储在 Alma Secrets 中）',
      password: true,
    });
    if (!secret) return;

    await saveCredentials(appId.trim(), secret.trim());
    context.ui?.showNotification?.('QQ 机器人凭据已保存，正在连接网关...', { type: 'success' });
    await startGateway();
  }

  async function startQrBind() {
    try {
      const url = await qrServer.start(async (appId, clientSecret) => {
        await saveCredentials(appId, clientSecret);
        context.ui?.showNotification?.(
          `QQ 机器人（AppID: ${appId}）扫码绑定成功！请在手机 QQ 给机器人发一条消息，再到「设置 → 通道 → 插件」点允许并勾选 This is me。`,
          { type: 'success', duration: 10000 },
        );
        await startGateway();
      });

      const opened = await openUrlInBrowser(url);
      if (!opened && context.ui?.openExternal) {
        await context.ui.openExternal(url).catch(() => {});
      }
      context.ui?.showNotification?.(
        opened
          ? `已在浏览器打开 QQ 扫码绑定页（${url}），请用手机 QQ 扫码。`
          : `请在浏览器打开此链接扫码绑定 QQ 机器人：${url}`,
        { type: 'info', duration: 12000 },
      );
      return { ok: true, url };
    } catch (err: any) {
      context.ui?.showError?.(`启动 QQ 扫码绑定失败：${err?.message || err}`);
      return { ok: false, error: err?.message || String(err) };
    }
  }

  const disposables = [
    context.commands.register('qrBind', () => startQrBind()),
    context.commands.register('configureSecret', () => configureManual()),
    context.commands.register('status', async () => {
      const cfg = await readConfig();
      const info = { configured: Boolean(cfg.appId && cfg.clientSecret), appId: cfg.appId, status: statusText };
      context.ui?.showNotification?.(`QQ 通道状态：${statusText}${cfg.appId ? `（AppID: ${cfg.appId}）` : ''}`, {
        type: 'info',
      });
      return info;
    }),
    context.commands.register('reconnect', async () => {
      await startGateway();
      return { ok: true, status: statusText };
    }),
    context.commands.register('disconnect', () => {
      gateway?.stop();
      gateway = null;
      return { ok: true, status: statusText };
    }),
  ];

  const configSub = context.settings.onDidChange?.((ev: any) => {
    if (ev?.key === 'scanQrNow' && (ev?.newValue === true || context.settings.get('scanQrNow', false) === true)) {
      void context.settings.update('scanQrNow', false).finally(() => {
        void startQrBind();
      });
      return;
    }
    if (['appId', 'clientSecret', 'allowGroup', 'ffmpegPath'].includes(ev?.key)) {
      void startGateway();
    }
  });

  registerChannel();
  void startGateway().then(async (started) => {
    if (started) return;
    // First-run onboarding: prompt immediately in any page (including Settings → Plugins) without cluttering chat composer.
    if (context.ui?.showConfirmDialog) {
      const confirmed = await context.ui.showConfirmDialog(
        'QQ 官方机器人尚未绑定。是否立即在浏览器中打开官方二维码，手机 QQ 一扫即用？',
        { title: 'QQ 官方机器人 · 扫码绑定', confirmLabel: '立即扫码绑定', cancelLabel: '稍后' },
      );
      if (confirmed) {
        await startQrBind();
      }
    }
  });

  return {
    dispose() {
      qrServer.stop();
      try {
        gateway?.stop();
      } catch {
        // ignore
      }
      gateway = null;
      try {
        channel?.dispose?.();
      } catch {
        // ignore
      }
      channel = null;
      for (const d of disposables) {
        try {
          d?.dispose?.();
        } catch {
          // ignore
        }
      }
      try {
        configSub?.dispose?.();
      } catch {
        // ignore
      }
    },
  };
}
