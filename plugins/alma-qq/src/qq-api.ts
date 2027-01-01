import { basename, extname } from 'node:path';
import { audioToSilk, isSilkAudio, silkToWav } from './silk.ts';

export const API_BASE = 'https://api.sgroup.qq.com';
export const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
// GROUP_AND_C2C_EVENT(25) | PUBLIC_GUILD_MESSAGES(30) | DIRECT_MESSAGE(12) | INTERACTION(26)
export const GATEWAY_INTENTS = (1 << 25) | (1 << 30) | (1 << 12) | (1 << 26);

export const MAX_TEXT_CHARS = 1800;
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const SPLIT_DELAY_MS = 350;

export type MediaKind = 'image' | 'file' | 'voice' | 'video';

export interface QQCredentials {
  appId: string;
  clientSecret: string;
}

export interface QQLogger {
  info(...args: any[]): void;
  warn?(...args: any[]): void;
  error(...args: any[]): void;
}

export interface QQIncomingAttachment {
  kind: MediaKind;
  name?: string;
  mime?: string;
  size?: number;
  url?: string;
  read?: () => Promise<Uint8Array>;
}

export interface QQIncomingMessage {
  id: string;
  chatId: string;
  chatName: string;
  kind: 'private' | 'group';
  senderId: string;
  senderName?: string;
  text: string;
  attachments: QQIncomingAttachment[];
  mentioned?: boolean;
}

export function normalizeUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('http://') || s.startsWith('https://')) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return `https://${s}`;
}

export function inferAttachmentKind(contentType?: string, filename?: string): MediaKind {
  const ct = String(contentType || '').toLowerCase();
  const ext = extname(String(filename || '')).toLowerCase();
  if (ct.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) return 'image';
  if (ct.startsWith('video/') || ['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) return 'video';
  if (
    ct.startsWith('audio/') ||
    ct.includes('silk') ||
    ct.includes('amr') ||
    ['.silk', '.slk', '.amr', '.ogg', '.opus', '.wav', '.mp3', '.m4a'].includes(ext)
  ) {
    return 'voice';
  }
  return 'file';
}

export function splitReply(text: string, maxBubbles = 4, maxChars = MAX_TEXT_CHARS): string[] {
  const raw = (text || '').trim();
  if (!raw) return [];
  const chunks: string[] = [];
  for (const part of raw.split(/\n+/).map((s) => s.trim()).filter(Boolean)) {
    let rest = part;
    while (rest.length > maxChars) {
      chunks.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars).trim();
    }
    if (rest) chunks.push(rest);
  }
  if (chunks.length <= maxBubbles) return chunks;
  const head = chunks.slice(0, maxBubbles - 1);
  const tail = chunks.slice(maxBubbles - 1).join('\n');
  head.push(tail.length > maxChars ? tail.slice(0, maxChars - 1) + '…' : tail);
  return head;
}

export function qqFileType(kind: MediaKind): number {
  switch (kind) {
    case 'image':
      return 1;
    case 'video':
      return 2;
    case 'voice':
      return 3;
    case 'file':
    default:
      return 4;
  }
}

export class QQBotClient {
  private creds: QQCredentials;
  private logger: QQLogger;
  private ffmpegPath?: string;
  private tokenCache: { token: string; expiresAt: number } | null = null;
  private msgSeq = Math.floor(Math.random() * 100_000);

  constructor(creds: QQCredentials, logger: QQLogger, ffmpegPath?: string) {
    this.creds = creds;
    this.logger = logger;
    this.ffmpegPath = ffmpegPath;
  }

  private nextSeq(): number {
    this.msgSeq = (this.msgSeq + 1) % 1_000_000_000;
    return this.msgSeq;
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.tokenCache && Date.now() < this.tokenCache.expiresAt - 120_000) {
      return this.tokenCache.token;
    }
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: this.creds.appId,
        clientSecret: this.creds.clientSecret,
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`QQ getAppAccessToken HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const data = JSON.parse(text) as { access_token?: string; expires_in?: string | number };
    if (!data.access_token) {
      throw new Error(`QQ getAppAccessToken missing access_token: ${text.slice(0, 200)}`);
    }
    const ttlSec = Math.max(60, Number(data.expires_in || 7200));
    this.tokenCache = {
      token: data.access_token,
      expiresAt: Date.now() + ttlSec * 1000,
    };
    return data.access_token;
  }

  async api<T = any>(method: string, path: string, body?: unknown, retryOn401 = true): Promise<T> {
    const token = await this.getAccessToken();
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `QQBot ${token}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && retryOn401) {
      this.tokenCache = null;
      return this.api<T>(method, path, body, false);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`QQ API ${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  async getGatewayUrl(): Promise<string> {
    const res = await this.api<{ url?: string }>('GET', '/gateway');
    if (!res?.url) throw new Error('QQ /gateway did not return a WebSocket URL');
    return res.url;
  }

  async sendTyping(chatId: string, replyTo?: string): Promise<void> {
    if (!replyTo) return;
    try {
      await this.api('POST', `/v2/users/${chatId}/messages`, {
        msg_type: 6,
        input_notify: { input_type: 1, input_second: 60 },
        msg_id: replyTo,
        msg_seq: this.nextSeq(),
      });
    } catch {
      // Typing indicator is best-effort; ignore unsupported or expired replyTo.
    }
  }

  async sendText(kind: 'private' | 'group', chatId: string, text: string, replyTo?: string): Promise<void> {
    const maxBubbles = replyTo ? (kind === 'private' ? 4 : 5) : 4;
    const chunks = splitReply(text, maxBubbles);
    const endpoint = kind === 'group' ? `/v2/groups/${chatId}/messages` : `/v2/users/${chatId}/messages`;

    for (let i = 0; i < chunks.length; i++) {
      const payload: Record<string, unknown> = {
        content: chunks[i],
        msg_type: 0,
        msg_seq: this.nextSeq(),
      };
      if (replyTo) payload.msg_id = replyTo;
      await this.api('POST', endpoint, payload);
      if (i < chunks.length - 1) {
        await new Promise((r) => setTimeout(r, SPLIT_DELAY_MS));
      }
    }
  }

  async sendMedia(
    kind: 'private' | 'group',
    chatId: string,
    mediaKind: MediaKind,
    bytes: Uint8Array,
    fileName: string,
    replyTo?: string,
  ): Promise<void> {
    let payloadBytes = bytes;
    let uploadName = basename(fileName || 'file');

    if (mediaKind === 'voice') {
      payloadBytes = await audioToSilk(bytes, extname(uploadName) || '.wav', this.ffmpegPath);
      uploadName = uploadName.replace(/\.[^.]+$/, '') + '.silk';
    }

    if (payloadBytes.byteLength > MAX_MEDIA_BYTES) {
      throw new Error(`Attachment "${uploadName}" exceeds QQ direct upload limit (5 MB)`);
    }

    const fileEndpoint = kind === 'group' ? `/v2/groups/${chatId}/files` : `/v2/users/${chatId}/files`;
    const msgEndpoint = kind === 'group' ? `/v2/groups/${chatId}/messages` : `/v2/users/${chatId}/messages`;

    const uploadBody: Record<string, unknown> = {
      file_type: qqFileType(mediaKind),
      srv_send_msg: false,
      file_data: Buffer.from(payloadBytes).toString('base64'),
    };
    if (mediaKind === 'file') {
      uploadBody.file_name = uploadName;
    }

    const uploaded = await this.api<{ file_info?: string }>('POST', fileEndpoint, uploadBody);
    if (!uploaded?.file_info) {
      throw new Error(`QQ media upload did not return file_info for "${uploadName}"`);
    }

    const msgBody: Record<string, unknown> = {
      msg_type: 7,
      media: { file_info: uploaded.file_info },
      msg_seq: this.nextSeq(),
    };
    if (replyTo) msgBody.msg_id = replyTo;

    await this.api('POST', msgEndpoint, msgBody);
    this.logger.info(`[alma-qq] sent ${mediaKind} (${payloadBytes.byteLength}B) to ${kind}:${chatId.slice(0, 8)}`);
  }
}

export class QQGateway {
  private client: QQBotClient;
  private logger: QQLogger;
  private allowGroup: boolean;
  private onMessage: (msg: QQIncomingMessage) => void;
  private onStatus: (status: string) => void;

  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionId: string | null = null;
  private lastSeq: number | null = null;
  private attempts = 0;
  private stopped = false;

  constructor(opts: {
    client: QQBotClient;
    logger: QQLogger;
    allowGroup: boolean;
    onMessage: (msg: QQIncomingMessage) => void;
    onStatus: (status: string) => void;
  }) {
    this.client = opts.client;
    this.logger = opts.logger;
    this.allowGroup = opts.allowGroup;
    this.onMessage = opts.onMessage;
    this.onStatus = opts.onStatus;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'plugin stopped');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.onStatus('已断开');
  }

  private clearTimers() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.clearTimers();
    this.onStatus('连接中...');

    try {
      const wsUrl = await this.client.getGatewayUrl();
      if (this.stopped) return;

      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.addEventListener('message', (ev: MessageEvent) => {
        try {
          const payload = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
          this.handlePayload(payload);
        } catch (err) {
          this.logger.error('[alma-qq] gateway payload parse error:', err);
        }
      });

      ws.addEventListener('error', (err) => {
        this.logger.error('[alma-qq] gateway WebSocket error:', (err as any)?.message || err);
      });

      ws.addEventListener('close', (ev: CloseEvent) => {
        this.clearTimers();
        if (this.ws === ws) this.ws = null;
        if (this.stopped) return;

        // 4914 / 4915: bot offline or banned on QQ Open Platform.
        if (ev.code === 4914 || ev.code === 4915) {
          this.onStatus(`机器人不可用 (${ev.code})`);
          this.logger.error(`[alma-qq] fatal gateway close code ${ev.code}: ${ev.reason}`);
          return;
        }
        this.onStatus('重连中...');
        this.scheduleReconnect();
      });
    } catch (err: any) {
      this.logger.error('[alma-qq] gateway connect failed:', err?.message || err);
      this.onStatus('连接失败');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    const delays = [2, 5, 10, 30, 60];
    const sec = delays[Math.min(this.attempts, delays.length - 1)];
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      void this.connect();
    }, sec * 1000);
  }

  private startHeartbeat(intervalMs: number) {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const every = Math.max(5000, Math.round(intervalMs * 0.8));
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ op: 1, d: this.lastSeq }));
        } catch {
          // ignore
        }
      }
    }, every);
  }

  private async sendIdentify() {
    const token = await this.client.getAccessToken();
    this.ws?.send(
      JSON.stringify({
        op: 2,
        d: {
          token: `QQBot ${token}`,
          intents: GATEWAY_INTENTS,
          shard: [0, 1],
          properties: { $os: process.platform, $browser: 'alma-qq', $device: 'alma-qq' },
        },
      }),
    );
  }

  private async sendResume() {
    const token = await this.client.getAccessToken();
    this.ws?.send(
      JSON.stringify({
        op: 6,
        d: {
          token: `QQBot ${token}`,
          session_id: this.sessionId,
          seq: this.lastSeq,
        },
      }),
    );
  }

  private handlePayload(p: any) {
    const { op, t, s, d } = p || {};
    if (typeof s === 'number' && (this.lastSeq === null || s > this.lastSeq)) {
      this.lastSeq = s;
    }

    switch (op) {
      case 10: {
        const interval = Number(d?.heartbeat_interval || 30000);
        this.startHeartbeat(interval);
        if (this.sessionId && this.lastSeq !== null) {
          void this.sendResume().catch((e) => this.logger.error('[alma-qq] Resume failed:', e));
        } else {
          void this.sendIdentify().catch((e) => this.logger.error('[alma-qq] Identify failed:', e));
        }
        break;
      }
      case 0: {
        if (t === 'READY') {
          this.sessionId = d?.session_id || null;
          this.attempts = 0;
          this.onStatus(`在线 (${d?.user?.username || 'QQ'})`);
          this.logger.info('[alma-qq] READY:', d?.user?.username || this.sessionId);
        } else if (t === 'RESUMED') {
          this.attempts = 0;
          this.onStatus('在线');
        } else if (t === 'C2C_MESSAGE_CREATE') {
          this.dispatchC2C(d);
        } else if (t === 'GROUP_AT_MESSAGE_CREATE') {
          if (this.allowGroup) this.dispatchGroup(d);
        }
        break;
      }
      case 7: {
        try {
          this.ws?.close();
        } catch {
          // ignore
        }
        break;
      }
      case 9: {
        if (!d) {
          this.sessionId = null;
          this.lastSeq = null;
        }
        try {
          this.ws?.close();
        } catch {
          // ignore
        }
        break;
      }
      default:
        break;
    }
  }

  private parseAttachments(rawList: any): QQIncomingAttachment[] {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    const out: QQIncomingAttachment[] = [];

    for (const item of rawList.slice(0, 10)) {
      const url = normalizeUrl(item?.url || '');
      if (!url) continue;
      const rawName = String(item?.filename || '').trim() || undefined;
      const contentType = String(item?.content_type || '').trim() || undefined;
      const size = typeof item?.size === 'number' ? item.size : undefined;
      const kind = inferAttachmentKind(contentType, rawName);

      if (kind === 'voice') {
        out.push({
          kind: 'voice',
          name: (rawName ? rawName.replace(/\.[^.]+$/, '') : 'voice') + '.wav',
          mime: 'audio/wav',
          size,
          read: async () => {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Download QQ voice failed: HTTP ${res.status}`);
            const raw = new Uint8Array(await res.arrayBuffer());
            if (isSilkAudio(raw)) {
              return silkToWav(raw);
            }
            return raw;
          },
        });
      } else {
        out.push({
          kind,
          name: rawName,
          mime: contentType,
          size,
          url,
        });
      }
    }
    return out;
  }

  private dispatchC2C(d: any) {
    const openid = String(d?.author?.user_openid || d?.author?.id || '').trim();
    if (!openid) return;
    const text = String(d?.content ?? '').trim();
    const attachments = this.parseAttachments(d?.attachments);
    if (!text && attachments.length === 0) return;

    this.onMessage({
      id: String(d?.id || `${Date.now()}-${Math.random()}`),
      chatId: openid,
      chatName: `QQ 私聊 ${openid.slice(0, 8)}`,
      kind: 'private',
      senderId: openid,
      senderName: `QQ ${openid.slice(0, 8)}`,
      text,
      attachments,
    });
  }

  private dispatchGroup(d: any) {
    const groupOpenid = String(d?.group_openid || '').trim();
    if (!groupOpenid) return;
    const senderId = String(d?.author?.member_openid || d?.author?.id || groupOpenid).trim();
    const text = String(d?.content ?? '').replace(/^@\S+\s*/, '').trim();
    const attachments = this.parseAttachments(d?.attachments);
    if (!text && attachments.length === 0) return;

    this.onMessage({
      id: String(d?.id || `${Date.now()}-${Math.random()}`),
      chatId: groupOpenid,
      chatName: `QQ 群 ${groupOpenid.slice(0, 8)}`,
      kind: 'group',
      senderId,
      senderName: `群成员 ${senderId.slice(0, 8)}`,
      text,
      attachments,
      mentioned: true,
    });
  }
}
