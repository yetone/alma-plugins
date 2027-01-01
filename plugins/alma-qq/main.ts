import { QrBindSession } from './src/qr-bind.ts';
import { renderQrPanelHtml } from './src/qr-panel.ts';
import { MAX_MEDIA_BYTES, MAX_TEXT_CHARS, QQBotClient, QQGateway } from './src/qq-api.ts';

const SECRET_KEY = 'clientSecret';

export async function activate(context: any) {
  let gateway: QQGateway | null = null;
  let client: QQBotClient | null = null;
  let channel: any = null;
  let qrPanel: any = null;
  let qrSession: QrBindSession | null = null;
  let statusText = '未配置';
  const waitingNotified = new Set<string>();

  const statusItem = context.ui?.createStatusBarItem?.({
    id: 'alma-qq-status',
    alignment: 'right',
    priority: 50,
  });

  function setStatus(text: string) {
    statusText = text;
    if (statusItem) {
      statusItem.text = `QQ: ${text}`;
      statusItem.tooltip = `QQ 官方机器人通道：${text}（点击查看或扫码绑定）`;
    }
  }

  if (statusItem) {
    statusItem.command = 'alma-qq.qrBind';
    setStatus('未配置');
    statusItem.show();
  }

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
          throw new Error('QQ 机器人尚未配置或未连接，请先运行「QQ：扫码一键绑定机器人」');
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
      setStatus('未配置（点击扫码绑定）');
      return;
    }

    registerChannel();
    client = new QQBotClient({ appId: cfg.appId, clientSecret: cfg.clientSecret }, context.logger, cfg.ffmpegPath);

    gateway = new QQGateway({
      client,
      logger: context.logger,
      allowGroup: cfg.allowGroup,
      onStatus: (s) => setStatus(s),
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

  async function openQrBindPanel() {
    if (!context.ui?.createPanel) {
      context.ui?.showWarning?.('当前环境不支持侧栏二维码面板，已切换为手动填写 AppID / ClientSecret。');
      await configureManual();
      return;
    }

    if (!qrPanel) {
      qrPanel = context.ui.createPanel({
        id: 'alma-qq-qr-bind',
        title: 'QQ 扫码绑定',
        html: renderQrPanelHtml(),
      });

      qrPanel.onMessage?.((msg: any) => {
        if (msg?.type === 'ready' || msg?.type === 'refresh') {
          void qrSession?.start();
        } else if (msg?.type === 'manual') {
          qrSession?.cancel();
          void configureManual();
        }
      });
    }

    if (!qrSession) {
      qrSession = new QrBindSession((state) => {
        qrPanel?.postMessage?.({ type: 'state', state });
        if (state.phase === 'completed' && state.appId && state.clientSecret) {
          void saveCredentials(state.appId, state.clientSecret).then(async () => {
            context.ui?.showNotification?.(
              `QQ 机器人（AppID: ${state.appId}）扫码绑定成功！请在 QQ 给机器人发一条消息后到「设置 → 通道 → 插件」授权。`,
              { type: 'success', duration: 8000 },
            );
            await startGateway();
          });
        }
      });
    }

    qrPanel.show();
    await qrSession.start();
  }

  const disposables = [
    context.commands.register('qrBind', () => openQrBindPanel()),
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
    if (['appId', 'clientSecret', 'allowGroup', 'ffmpegPath'].includes(ev?.key)) {
      void startGateway();
    }
  });

  registerChannel();
  void startGateway();

  return {
    dispose() {
      qrSession?.cancel();
      qrSession = null;
      try {
        qrPanel?.dispose?.();
      } catch {
        // ignore
      }
      qrPanel = null;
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
        statusItem?.dispose?.();
      } catch {
        // ignore
      }
      try {
        configSub?.dispose?.();
      } catch {
        // ignore
      }
    },
  };
}
