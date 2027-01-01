import { createDecipheriv, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';

const DEFAULT_QR_BASE_URL = 'https://q.qq.com';
const QR_SOURCE = 'alma';
const QR_POLL_INTERVAL_MS = 2000;
const QR_POLL_TIMEOUT_MS = 10 * 60 * 1000;

export const BIND_STATUS = {
  NONE: 0,
  PENDING: 1,
  COMPLETED: 2,
  EXPIRED: 3,
} as const;

export interface QrBindState {
  phase: 'idle' | 'waiting' | 'completed' | 'expired' | 'error';
  url?: string;
  qrSvg?: string;
  appId?: string;
  clientSecret?: string;
  userOpenid?: string;
  error?: string;
}

export function buildQQConnectUrl(taskId: string, source = QR_SOURCE): string {
  return (
    `https://q.qq.com/qqbot/openclaw/connect.html?task_id=${encodeURIComponent(taskId)}` +
    `&source=${encodeURIComponent(source)}&_wv=2`
  );
}

/**
 * Decrypt QQ Open Platform AES-256-GCM bot_encrypt_secret.
 * Layout: IV (12 bytes) + ciphertext (N bytes) + AuthTag (16 bytes).
 */
export function decryptBindSecret(encryptedBase64: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error(`Invalid AES-256 key length: ${key.length}`);
  }
  const raw = Buffer.from(encryptedBase64, 'base64');
  if (raw.length < 12 + 16) {
    throw new Error('Encrypted secret payload too short');
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(12, raw.length - 16);

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

async function postJson<T>(url: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'alma-qq/1.0.0',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    return JSON.parse(text) as T;
  } finally {
    clearTimeout(timer);
  }
}

export class QrBindSession {
  private baseUrl: string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private deadline = 0;
  private seq = 0;
  private state: QrBindState = { phase: 'idle' };
  private onChange: (state: QrBindState) => void;

  constructor(onChange: (state: QrBindState) => void, baseUrl = DEFAULT_QR_BASE_URL) {
    this.onChange = onChange;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  getState(): QrBindState {
    return { ...this.state };
  }

  private emit(next: QrBindState) {
    this.state = next;
    this.onChange(this.getState());
  }

  cancel() {
    this.seq += 1;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.emit({ phase: 'idle' });
  }

  async start(): Promise<QrBindState> {
    this.cancel();
    const currentSeq = ++this.seq;
    const aesKey = randomBytes(32).toString('base64');

    try {
      const resp = await postJson<{
        retcode?: number;
        msg?: string;
        data?: { task_id?: string };
      }>(`${this.baseUrl}/lite/create_bind_task`, { key: aesKey });

      if (resp.retcode !== 0 || !resp.data?.task_id) {
        throw new Error(resp.msg || `create_bind_task failed (retcode=${resp.retcode ?? 'unknown'})`);
      }

      const taskId = resp.data.task_id;
      const url = buildQQConnectUrl(taskId, QR_SOURCE);
      const qrSvg = await QRCode.toString(url, {
        type: 'svg',
        margin: 2,
        width: 240,
        color: { dark: '#111827', light: '#ffffff' },
      });

      if (this.seq !== currentSeq) return this.getState();

      this.deadline = Date.now() + QR_POLL_TIMEOUT_MS;
      this.emit({ phase: 'waiting', url, qrSvg });

      this.timer = setInterval(() => {
        void this.pollOnce(currentSeq, taskId, aesKey);
      }, QR_POLL_INTERVAL_MS);

      return this.getState();
    } catch (err: any) {
      if (this.seq === currentSeq) {
        this.emit({ phase: 'error', error: err?.message || String(err) });
      }
      return this.getState();
    }
  }

  private async pollOnce(seq: number, taskId: string, aesKey: string) {
    if (this.seq !== seq) return;
    if (Date.now() > this.deadline) {
      this.stopTimer();
      this.emit({ phase: 'expired', error: '二维码已过期，请点击刷新重新生成' });
      return;
    }

    try {
      const resp = await postJson<{
        retcode?: number;
        msg?: string;
        data?: {
          status?: number;
          bot_appid?: string | number;
          bot_encrypt_secret?: string;
          user_openid?: string;
        };
      }>(`${this.baseUrl}/lite/poll_bind_result`, { task_id: taskId });

      if (this.seq !== seq) return;
      if (resp.retcode !== 0 || !resp.data) return;

      const status = Number(resp.data.status || 0);
      if (status === BIND_STATUS.COMPLETED) {
        this.stopTimer();
        const rawAppId = resp.data.bot_appid != null ? String(resp.data.bot_appid).trim() : '';
        const appId = rawAppId === '0' ? '' : rawAppId;
        const encrypted = String(resp.data.bot_encrypt_secret || '');
        const userOpenid = String(resp.data.user_openid || '').trim();
        if (!appId || !encrypted) {
          this.emit({ phase: 'error', error: 'QQ 返回的绑定凭据不完整' });
          return;
        }
        const clientSecret = decryptBindSecret(encrypted, aesKey);
        this.emit({
          phase: 'completed',
          appId,
          clientSecret,
          userOpenid: userOpenid || undefined,
        });
      } else if (status === BIND_STATUS.EXPIRED) {
        this.stopTimer();
        this.emit({ phase: 'expired', error: '二维码已过期，请点击刷新' });
      }
    } catch {
      // Transient network errors: keep polling until deadline.
    }
  }

  private stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
