// Minimal client for Alma's local REST API (default http://127.0.0.1:23001).

export class AlmaApi {
  constructor(base = 'http://127.0.0.1:23001') {
    this.base = String(base || 'http://127.0.0.1:23001').replace(/\/+$/, '');
  }

  async request(method, apiPath, body, timeoutMs = 30000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = {};
      let payload;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await fetch(this.base + apiPath, { method, headers, body: payload, signal: ctrl.signal });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { ok: res.ok, status: res.status, json, text };
    } catch (err) {
      const msg = err && err.name === 'AbortError'
        ? `timeout after ${timeoutMs}ms`
        : (err && err.message ? err.message : String(err));
      return { ok: false, status: 0, json: null, text: '', error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  async listProviders(timeoutMs = 15000) {
    const r = await this.request('GET', '/api/providers', undefined, timeoutMs);
    if (!r.ok || !Array.isArray(r.json)) {
      throw new Error(`GET /api/providers failed: ${r.error || 'HTTP ' + r.status}`);
    }
    return r.json;
  }

  async upsertProvider(provider, exists = false, timeoutMs = 20000) {
    const p = provider.id;
    return exists
      ? this.request('PUT', `/api/providers/${encodeURIComponent(p)}`, provider, timeoutMs)
      : this.request('POST', '/api/providers', provider, timeoutMs);
  }

  async deleteProvider(id, timeoutMs = 15000) {
    return this.request('DELETE', `/api/providers/${encodeURIComponent(id)}`, undefined, timeoutMs);
  }

  async fetchModels(id, timeoutMs = 120000) {
    const r = await this.request('POST', `/api/providers/${encodeURIComponent(id)}/models/fetch`, {}, timeoutMs);
    const body = r.json || {};
    const models = Array.isArray(body.models) ? body.models : [];
    const data = Array.isArray(body.data) ? body.data : [];
    const count = models.length || data.length;
    return {
      ok: r.ok,
      status: r.status,
      count,
      modelIds: models.length ? models.map((m) => m && m.id).filter(Boolean) : data.slice(),
      error: r.ok ? '' : (body.error || r.error || r.text || `HTTP ${r.status}`).toString().slice(0, 300),
    };
  }

  async createThread({ title, model }, timeoutMs = 20000) {
    const r = await this.request('POST', '/api/threads', { title, model }, timeoutMs);
    if (!r.ok || !r.json || !r.json.id) {
      throw new Error(`create thread failed: ${r.error || (r.json && r.json.error) || 'HTTP ' + r.status}`);
    }
    return r.json;
  }

  async sendMessage(threadId, text, timeoutMs = 20000) {
    const r = await this.request('POST', `/api/threads/${encodeURIComponent(threadId)}/send`, { text }, timeoutMs);
    if (!r.ok) throw new Error(`send message failed: ${r.error || 'HTTP ' + r.status}`);
    return r.json;
  }

  async runStatus(threadId, timeoutMs = 15000) {
    const r = await this.request('GET', `/api/threads/${encodeURIComponent(threadId)}/run-status?reply=1`, undefined, timeoutMs);
    if (!r.ok) throw new Error(`run-status failed: ${r.error || 'HTTP ' + r.status}`);
    return r.json || {};
  }

  async deleteThread(threadId, timeoutMs = 15000) {
    return this.request('DELETE', `/api/threads/${encodeURIComponent(threadId)}`, undefined, timeoutMs);
  }
}
