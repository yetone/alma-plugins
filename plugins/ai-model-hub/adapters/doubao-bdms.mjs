// Doubao (ByteDance) bdms SDK signing sandbox — ported from dsh-providers-hub (MIT).
// Runs the bundled official bdms SDK inside a node:vm context (no browser needed)
// to produce the a_bogus query signature for check-in.
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const DOUBAO_WEB_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const SDK_FILE = 'doubao-bdms-sdk.173db50026.js'
const DOUBAO_BDMS_SDK_SHA256 = '4be42e52f0b691d74b14dac00d305e95aadd4f4dba5f305dcbf14ed8ec33b32d'
const SDK_URL = new URL(`./assets/${SDK_FILE}`, import.meta.url)
const INIT_TIMEOUT_MS = 20000

const SANDBOX_PRELUDE = `
(function () {
  var CHAT = 'https://www.doubao.com/chat/';
  function noop() {}
  function makeEl() {
    return {
      addEventListener: noop,
      removeEventListener: noop,
      appendChild: noop,
      setAttribute: noop,
      getContext: function () { return null; },
      style: {},
      children: [],
    };
  }
  var documentStub = {
    // 设备指纹会读 cookie；给一组稳定的假值（真正的账号 cookie 不进签名输入）。
    cookie: 'ttwid=1; s_v_web_id=verify_doubao_sandbox',
    referrer: CHAT,
    title: '\\u8c46\\u5305',
    readyState: 'complete',
    createElement: function () { return makeEl(); },
    getElementsByTagName: function () { return [makeEl()]; },
    querySelector: function () { return makeEl(); },
    querySelectorAll: function () { return []; },
    addEventListener: noop,
    removeEventListener: noop,
    documentElement: makeEl(),
    head: makeEl(),
    body: makeEl(),
    location: { href: CHAT },
  };
  var g = this;
  g.document = documentStub;
  g.location = {
    href: CHAT,
    host: 'www.doubao.com',
    hostname: 'www.doubao.com',
    origin: 'https://www.doubao.com',
    protocol: 'https:',
    pathname: '/chat/',
    search: '',
  };
  g.navigator = {
    userAgent: __UA__,
    language: 'zh-CN',
    languages: ['zh-CN'],
    platform: 'Win32',
    webdriver: false,
    hardwareConcurrency: 8,
    deviceMemory: 8,
  };
  g.screen = { width: 1536, height: 864, availWidth: 1536, availHeight: 824, colorDepth: 24, pixelDepth: 24 };
  g.performance = {
    now: function () { return Date.now(); },
    timeOrigin: Date.now() - 1000,
  };
  // Slardar 埋点用的 XHR：空实现，签名不需要它（真的发请求反而越界）。
  g.XMLHttpRequest = function XhrStub() {
    return { open: noop, send: noop, setRequestHeader: noop, addEventListener: noop, status: 0, responseText: '' };
  };
  g.addEventListener = noop;
  g.removeEventListener = noop;
  g.dispatchEvent = noop;
  g.innerWidth = 1536;
  g.innerHeight = 864;
  g.devicePixelRatio = 1;
  g.fetch = function () { return new Promise(function () {}); };
  // 不用宿主 setTimeout：微任务即可（SDK 只在极少数环境探测里排一次回调）。
  g.setTimeout = function (fn) {
    Promise.resolve().then(function () { try { fn(); } catch (e) {} });
    return 0;
  };
  g.clearTimeout = noop;
  g.setInterval = noop;
  g.clearInterval = noop;

  // base64：纯 JS 实现（不递宿主 Buffer）。
  // 走「字节流」而不是「按 4 字符组拼 char」——后者在带 "=" 补齐的输入上会多吐
  // 一个空字节（第一次实现踩过），而 SDK 拿它算指纹时那一个字节就足以改变结果。
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_LOOKUP = null;
  function lookup() {
    if (B64_LOOKUP !== null) return B64_LOOKUP;
    B64_LOOKUP = {};
    for (var i = 0; i < B64.length; i += 1) B64_LOOKUP[B64.charAt(i)] = i;
    return B64_LOOKUP;
  }
  function bytesOf(input) {
    var bytes = [], i, code;
    for (i = 0; i < input.length; i += 1) {
      code = input.charCodeAt(i);
      bytes.push(code > 255 ? code & 0xff : code);
    }
    return bytes;
  }
  g.btoa = function (input) {
    var bytes = bytesOf(String(input)), out = '', i, b0, b1, b2;
    for (i = 0; i < bytes.length; i += 3) {
      b0 = bytes[i];
      b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64.charAt(b0 >> 2)
        + B64.charAt(((b0 & 3) << 4) | (b1 >> 4))
        + (i + 1 < bytes.length ? B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=')
        + (i + 2 < bytes.length ? B64.charAt(b2 & 63) : '=');
    }
    return out;
  };
  g.atob = function (input) {
    // 去掉空白与尾部 "="：**补齐字符不进字节流**，剩下的字符数天然决定字节数
    // （floor(len*6/8)），再做一次减法会把尾字节吃掉。
    var s = String(input).replace(/[\\s]/g, '').replace(/=+$/, '');
    var table = lookup(), bytes = [], buf = 0, bits = 0, i, value;
    for (i = 0; i < s.length; i += 1) {
      value = table[s.charAt(i)];
      if (typeof value !== 'number') continue;
      buf = (buf << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buf >> bits) & 0xff);
      }
    }
    var out = '';
    for (i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
    return out;
  };

  // SDK 唯一的跨 chunk 依赖是 "__webpack_require__('SE')"，只当 process 用。
  // ⚠️ 替身里**不带 versions.node** ⇒ SDK 判定「非 Node」，走自带的纯 JS md5，
  //    也就不会去 require('crypto') / require('buffer')。
  var processShim = {
    env: { NODE_ENV: 'production' },
    platform: 'linux',
    versions: {},
    browser: true,
    argv: [],
    cwd: function () { return '/'; },
  };
  g.require = function (name) {
    if (name === 'SE') return processShim;
    throw new Error('bdms SDK 不允许 require(' + String(name) + ')');
  };

  g.window = g;
  g.self = g;
  g.globalThis = g;
  g.top = g;
  g.parent = g;
  documentStub.defaultView = g;
}).call(this);
`

function verifySdk(source) {
  const actual = createHash('sha256').update(source, 'utf8').digest('hex')
  if (actual !== DOUBAO_BDMS_SDK_SHA256) throw new Error(`bdms SDK 校验失败：sha256=${actual}`)
}

function loadSdk() {
  let source
  try { source = readFileSync(fileURLToPath(SDK_URL), 'utf8') } catch (e) { throw new Error(`读不到内置 bdms SDK（${SDK_FILE}）：${e?.message || e}`) }
  verifySdk(source)
  return source
}

function createBdmsContext() {
  const context = vm.createContext(Object.create(null))
  const prelude = SANDBOX_PRELUDE.replace('__UA__', JSON.stringify(DOUBAO_WEB_USER_AGENT))
  vm.runInContext(prelude, context, { timeout: INIT_TIMEOUT_MS, filename: 'bdms-sandbox-prelude.js' })
  vm.runInContext('var self = this;', context, { timeout: INIT_TIMEOUT_MS })
  return context
}

function createSigner(script) {
  const context = createBdmsContext()
  vm.runInContext(script, context, { timeout: INIT_TIMEOUT_MS, filename: SDK_FILE })
  vm.runInContext(`(function () {
    var pushed = this.rspackChunkapp_flow_chat;
    var modules = pushed && pushed[0] && pushed[0][1];
    if (!modules) throw new Error('bdms SDK 结构不认识（chunk 没有 push 出模块表）');
    var factory = modules.Cc2;
    if (typeof factory === 'function') { factory({}, {}, this.require); return; }
    var names = Object.keys(modules);
    for (var i = 0; i < names.length; i += 1) {
      var candidate = modules[names[i]];
      if (typeof candidate !== 'function') continue;
      try { candidate({}, {}, this.require); } catch (e) {}
      if (this.bdms !== undefined) break;
    }
  }).call(this);`, context, { timeout: INIT_TIMEOUT_MS, filename: 'bdms-bootstrap.js' })

  const state = vm.runInContext(`(function () {
    if (typeof this.bdms === 'undefined') return null;
    return typeof this.bdms.frontierSign === 'function' ? 'ok' : 'no-frontierSign';
  }).call(this)`, context, { timeout: INIT_TIMEOUT_MS })
  if (state === null) throw new Error('bdms SDK 初始化后没有 window.bdms（上游改了导出结构）')
  if (state === 'no-frontierSign') throw new Error('bdms SDK 初始化后没有 frontierSign（上游改了导出结构）')

  return () => {
    const bogus = vm.runInContext(`(function () {
      var signed = this.bdms.frontierSign({ 'X-MS-STUB': '' });
      return signed && typeof signed['X-Bogus'] === 'string' ? signed['X-Bogus'] : '';
    }).call(this)`, context, { timeout: INIT_TIMEOUT_MS })
    if (typeof bogus !== 'string' || bogus.length === 0) throw new Error('bdms 签名返回空串')
    return bogus
  }
}

let cachedSigner
export async function signDoubaoBogus() {
  if (cachedSigner === undefined) cachedSigner = createSigner(loadSdk())
  return cachedSigner()
}
