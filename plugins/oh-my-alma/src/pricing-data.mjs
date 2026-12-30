// Bundled offline API price snapshot (USD per 1M tokens).
// Supports 5m/1h Anthropic cache writes, >200k long-context tiers, and major CN/global coding models.
export const BUNDLED_PRICES = {
  'claude-sonnet-4.6': {
    provider: 'anthropic',
    input: 3.0, output: 15.0, cacheRead: 0.3,
    cacheWrite: { '5m': 3.75, '1h': 6.0 },
    over200k: { input: 6.0, output: 22.5, cacheRead: 0.6, cacheWrite: { '5m': 7.5, '1h': 12.0 } }
  },
  'claude-opus-4.6': {
    provider: 'anthropic',
    input: 15.0, output: 75.0, cacheRead: 1.5,
    cacheWrite: { '5m': 18.75, '1h': 30.0 },
    over200k: { input: 30.0, output: 112.5, cacheRead: 3.0, cacheWrite: { '5m': 37.5, '1h': 60.0 } }
  },
  'claude-haiku-4.5': {
    provider: 'anthropic',
    input: 0.8, output: 4.0, cacheRead: 0.08,
    cacheWrite: { '5m': 1.0, '1h': 1.6 }
  },
  'gpt-5.2-codex': { provider: 'openai', input: 2.5, output: 10.0, cacheRead: 0.25, cacheWrite: 2.5 },
  'gpt-5-codex': { provider: 'openai', input: 2.0, output: 8.0, cacheRead: 0.2, cacheWrite: 2.0 },
  'o4-mini': { provider: 'openai', input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 },
  'gemini-3-pro': {
    provider: 'google', input: 1.25, output: 10.0, cacheRead: 0.31, cacheWrite: 1.25,
    over200k: { input: 2.5, output: 15.0, cacheRead: 0.625, cacheWrite: 2.5 }
  },
  'gemini-2.5-pro': {
    provider: 'google', input: 1.25, output: 10.0, cacheRead: 0.31, cacheWrite: 1.25,
    over200k: { input: 2.5, output: 15.0, cacheRead: 0.625, cacheWrite: 2.5 }
  },
  'gemini-2.5-flash': { provider: 'google', input: 0.15, output: 0.6, cacheRead: 0.0375, cacheWrite: 0.15 },
  'deepseek-v4.1-flash': { provider: 'deepseek', input: 0.14, output: 0.56, cacheRead: 0.035, cacheWrite: 0.14 },
  'deepseek-reasoner': { provider: 'deepseek', input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 },
  'deepseek-chat': { provider: 'deepseek', input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0.27 },
  'opencode/deepseek-r1': { provider: 'opencode', input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 },
  'minimax-m4': { provider: 'minimax', input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0.3 },
  'minimax-m2': { provider: 'minimax', input: 0.2, output: 0.8, cacheRead: 0.04, cacheWrite: 0.2 },
  'glm-4.7': { provider: 'zhipuai', input: 0.5, output: 2.0, cacheRead: 0.1, cacheWrite: 0.5 },
  'qwen3-coder': { provider: 'alibaba', input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0.3 },
  'kimi-k2': { provider: 'moonshotai', input: 0.6, output: 2.5, cacheRead: 0.15, cacheWrite: 0.6 }
};
