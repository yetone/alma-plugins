// Provider verification: quick (ACP handshake + models/fetch) and deep (real thread prompt).
const DEFAULT_PROMPT = '只回复 OK';

export async function quickVerify(api, providerId, { timeoutMs = 120000 } = {}) {
  const started = Date.now();
  try {
    const r = await api.fetchModels(providerId, timeoutMs);
    return {
      ok: Boolean(r.ok),
      count: r.count || 0,
      models: (r.modelIds || []).slice(0, 8),
      error: r.error || '',
      ms: Date.now() - started,
      at: new Date().toISOString(),
    };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      models: [],
      error: err && err.message ? err.message : String(err),
      ms: Date.now() - started,
      at: new Date().toISOString(),
    };
  }
}

export async function deepVerify(api, {
  providerId,
  model = '',
  prompt = DEFAULT_PROMPT,
  timeoutMs = 90000,
  pollMs = 1500,
} = {}) {
  const started = Date.now();
  const result = {
    ok: false,
    matched: false,
    reply: '',
    state: 'not-started',
    error: '',
    ms: 0,
    at: new Date().toISOString(),
    model: '',
  };
  if (!providerId) {
    result.error = 'providerId is required';
    return result;
  }
  const modelId = model || '';
  const modelStr = modelId.includes(':') ? modelId : `${providerId}:${modelId}`;
  result.model = modelStr;
  let threadId = '';
  try {
    const t = await api.createThread({ title: `bridge-manager-test-${Date.now()}`, model: modelStr });
    threadId = t.id;
    await api.sendMessage(threadId, prompt || DEFAULT_PROMPT);
    const deadline = Date.now() + timeoutMs;
    let idle = 0;
    let last = null;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      let st;
      try {
        st = await api.runStatus(threadId);
      } catch {
        continue;
      }
      last = st;
      if (st.busy) {
        idle = 0;
      } else {
        idle++;
      }
      const replyText = st.reply && typeof st.reply.text === 'string' ? st.reply.text.trim() : '';
      if (replyText && !st.busy) break;
      if (!st.busy && idle >= 2) break;
      if (st.state === 'error' && idle >= 1) break;
    }
    if (last) {
      result.state = last.state || 'unknown';
      if (last.error) result.error = String(last.error).slice(0, 400);
      result.reply = last.reply && typeof last.reply.text === 'string' ? last.reply.text.trim().slice(0, 2000) : '';
    } else {
      result.state = 'timeout';
      result.error = 'no run-status response before timeout';
    }
    result.ok = Boolean(result.reply) && !result.error;
    result.matched = /\bOK\b/i.test(result.reply);
    if (!result.ok && !result.error) result.error = `no reply (state=${result.state})`;
  } catch (err) {
    result.error = err && err.message ? err.message : String(err);
  } finally {
    result.ms = Date.now() - started;
    if (threadId) {
      try { await api.deleteThread(threadId); } catch { /* best effort */ }
    }
  }
  return result;
}

export function pickTestModel(provider, adapter) {
  if (adapter && adapter.testModel) return adapter.testModel;
  const avail = Array.isArray(provider && provider.availableModels) ? provider.availableModels : [];
  if (avail.length && avail[0] && avail[0].id) return avail[0].id;
  const models = Array.isArray(provider && provider.models) ? provider.models : [];
  if (models.length && typeof models[0] === 'string') return models[0];
  if (models.length && models[0] && models[0].id) return models[0].id;
  return 'auto';
}
