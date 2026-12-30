// Alma Panel Bridge — 原生封装 window.alma.postMessage/onMessage
// 提供无 localStorage 环境下的分键持久化内存镜像与 Alma 主题明暗 100% 自动联动。
(function () {
  const hasAlma = typeof window !== 'undefined' && window.alma && typeof window.alma.postMessage === 'function';
  const memStore = new Map();
  const pending = new Map();
  const listeners = new Map();
  let reqSeq = 1;
  let readyResolve;
  const readyPromise = new Promise(resolve => { readyResolve = resolve; });

  function safeNativeStorage(action, key, val) {
    try {
      if (typeof window.localStorage === 'undefined') return null;
      if (action === 'get') return window.localStorage.getItem(key);
      if (action === 'set') window.localStorage.setItem(key, val);
      if (action === 'remove') window.localStorage.removeItem(key);
    } catch {
      return null;
    }
    return null;
  }

  const AlmaStorage = {
    getItem(key) {
      if (memStore.has(key)) return memStore.get(key);
      return hasAlma ? null : safeNativeStorage('get', key);
    },
    setItem(key, value) {
      const str = String(value);
      memStore.set(key, str);
      if (hasAlma) {
        try { window.alma.postMessage({ type: 'storage.set', key, value: str }); } catch {}
      } else {
        safeNativeStorage('set', key, str);
      }
    },
    removeItem(key) {
      memStore.delete(key);
      if (hasAlma) {
        try { window.alma.postMessage({ type: 'storage.remove', key }); } catch {}
      } else {
        safeNativeStorage('remove', key);
      }
    }
  };

  function emitEvent(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try { fn(payload); } catch {}
    }
  }

  function detectAlmaDark() {
    try {
      const cs = getComputedStyle(document.documentElement);
      const bg = cs.getPropertyValue('--alma-background').trim()
        || getComputedStyle(document.body || document.documentElement).backgroundColor;
      if (!bg) return null;
      let r, g, b;
      const hex = bg.match(/^#([0-9a-f]{6})$/i);
      if (hex) {
        const n = parseInt(hex[1], 16);
        r = (n >> 16) & 255; g = (n >> 8) & 255; b = n & 255;
      } else {
        const rgb = bg.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
        if (rgb) { r = +rgb[1]; g = +rgb[2]; b = +rgb[3]; }
      }
      if (r != null) {
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return lum < 0.5;
      }
    } catch {}
    return null;
  }

  // 同步宿主当前主题的方角（square）与字体（font），styles.css 预设 html.alma-square 方角阶梯
  function applyHostThemeStyle(style) {
    const root = document.documentElement;
    root.classList.toggle('alma-square', Boolean(style && style.square === true));
    const font = style && typeof style.font === 'string' ? style.font.trim() : '';
    if (font) {
      const safeFont = font.replace(/["\\]/g, '');
      root.style.setProperty('--sans', `"${safeFont}", -apple-system, "SF Pro Text", "Inter", "PingFang SC", system-ui, sans-serif`);
    } else {
      root.style.removeProperty('--sans');
    }
  }

  // 100% 跟随 Alma 宿主明暗与 --alma-background 亮度，不维护独立明暗覆写
  function syncHostThemeClass(forcedMode) {
    if (forcedMode === 'dark' || forcedMode === 'light') {
      document.documentElement.classList.toggle('dark', forcedMode === 'dark');
      return;
    }
    const isDark = detectAlmaDark();
    if (isDark !== null) {
      document.documentElement.classList.toggle('dark', isDark);
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      document.documentElement.classList.add('dark');
    }
  }

  function request(method, params, opts) {
    if (!hasAlma) return Promise.reject(new Error('Alma bridge unavailable'));
    const id = reqSeq++;
    const timeoutMs = (opts && opts.timeoutMs) || 30000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Alma RPC timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        window.alma.postMessage({ type: 'rpc', id, method, params: params || {} });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return () => { listeners.get(event)?.delete(handler); };
  }

  function postRaw(msg) {
    if (!hasAlma) return false;
    try {
      window.alma.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  if (hasAlma) {
    window.alma.onMessage((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'init') {
        const kv = msg.storage || {};
        for (const [k, v] of Object.entries(kv)) {
          if (v != null) memStore.set(k, String(v));
        }
        syncHostThemeClass(msg.colorScheme);
        applyHostThemeStyle(msg.themeStyle);
        readyResolve();
        emitEvent('alma.ready', msg);
        return;
      }
      if (msg.type === 'rpc:res') {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'RPC failed'));
        return;
      }
      if (msg.type === 'event') {
        if (msg.event === 'alma.theme.changed') {
          syncHostThemeClass(msg.payload?.colorScheme);
          applyHostThemeStyle(msg.payload?.themeStyle);
        }
        emitEvent(msg.event, msg.payload);
      }
    });

    // 监听根节点 style 属性变化（Alma 动态注入 --alma-* 变量时立即跟随明暗）
    try {
      const obs = new MutationObserver(() => syncHostThemeClass());
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    } catch {}

    // 通知插件后端面板已就绪
    postRaw({ type: 'ready' });
    // 兜底：若 1.2s 未收到 init 也放行初始化
    setTimeout(() => readyResolve(), 1200);
  } else {
    readyResolve();
  }

  window.OhMyAlma = {
    isAlma: hasAlma,
    storage: AlmaStorage,
    ready: readyPromise,
    request,
    on,
    postRaw,
    syncHostThemeClass,
    applyHostThemeStyle,
    detectAlmaDark
  };
})();
