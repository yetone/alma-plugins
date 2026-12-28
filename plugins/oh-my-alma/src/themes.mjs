// 主题统一聚合层：6 套墨观 Inkstone + 10 套 Texzi Origami Glass = 16 套
// 单一真源：manifest.json 的 contributes.themes 与面板主题列表均由本模块派生。
import { INKSTONE_THEMES } from './inkstone-themes.mjs';
import { TEXZI_ORIGAMI_THEMES } from './texzi-origami-themes.mjs';

export { INKSTONE_THEMES, TEXZI_ORIGAMI_THEMES };

export const THEME_COLLECTIONS = [
  {
    id: 'inkstone',
    name: '墨观 Inkstone',
    credit: 'Hierarchy inspired by Konata9/inkstone (MIT)',
    count: INKSTONE_THEMES.length,
  },
  {
    id: 'texzi-origami',
    name: '折纸玻璃 Origami Glass',
    credit: 'Origami Glass by AiurArtanis (MIT)',
    count: TEXZI_ORIGAMI_THEMES.length,
  },
];

export const ALL_THEMES = [...INKSTONE_THEMES, ...TEXZI_ORIGAMI_THEMES];

export function findThemeByName(name) {
  const slug = String(name || '').trim();
  if (!slug) return null;
  return ALL_THEMES.find(t => t.name === slug) || null;
}

/** Alma plugin-themes 原生消费的 25 个语义槽（顺序即 manifest 输出顺序）。 */
export const MANIFEST_SEMANTIC_KEYS = [
  'background', 'foreground',
  'card', 'cardForeground',
  'popover', 'popoverForeground',
  'primary', 'primaryForeground',
  'secondary', 'secondaryForeground',
  'muted', 'mutedForeground',
  'accent', 'accentForeground',
  'error', 'border', 'input', 'ring',
  'sidebar', 'sidebarForeground',
  'sidebarAccent', 'sidebarAccentForeground', 'sidebarBorder',
  'chatUserBg', 'chatUserForeground',
];

/** 无 th.semantic 的主题（10 套折纸玻璃）按 Base46 阶梯派生的 25 槽规则。 */
const DERIVED_SLOT_RULES = {
  light: {
    background: 'black', foreground: 'white', card: 'one_bg', cardForeground: 'white',
    popover: '#ffffff', popoverForeground: 'white',
    primary: 'blue', primaryForeground: 'black',
    secondary: 'darker_black', secondaryForeground: 'white',
    muted: 'one_bg2', mutedForeground: 'grey_fg2',
    accent: 'black2', accentForeground: 'white',
    error: 'red', border: 'grey', input: 'one_bg', ring: 'blue',
    sidebar: 'statusline_bg', sidebarForeground: 'white',
    sidebarAccent: 'black2', sidebarAccentForeground: 'white',
    sidebarBorder: 'line',
    chatUserBg: 'darker_black', chatUserForeground: 'white',
  },
  dark: {
    background: 'one_bg', foreground: 'white', card: 'black2', cardForeground: 'white',
    popover: 'one_bg2', popoverForeground: 'white',
    primary: 'blue', primaryForeground: 'black',
    secondary: 'one_bg2', secondaryForeground: 'white',
    muted: 'one_bg3', mutedForeground: 'grey_fg2',
    accent: 'one_bg3', accentForeground: 'white',
    error: 'red', border: 'grey', input: 'black2', ring: 'blue',
    sidebar: 'darker_black', sidebarForeground: 'white',
    sidebarAccent: 'black2', sidebarAccentForeground: 'white',
    sidebarBorder: 'line',
    chatUserBg: 'one_bg2', chatUserForeground: 'white',
  },
};

/** 解析主题的 25 槽语义色：优先取 th.semantic，否则按深浅色 Base46 阶梯派生。 */
export function deriveSemanticColors(th) {
  const b = th?.base30 || {};
  const rule = th?.type === 'light' ? DERIVED_SLOT_RULES.light : DERIVED_SLOT_RULES.dark;
  const explicit = th?.semantic || null;
  const out = {};
  for (const key of MANIFEST_SEMANTIC_KEYS) {
    const own = explicit ? explicit[key] : undefined;
    if (typeof own === 'string') {
      out[key] = own;
      continue;
    }
    const ref = rule[key];
    out[key] = ref.startsWith('#') ? ref : b[ref];
  }
  return out;
}

/** 生成 manifest.json contributes.themes 条目（25 槽 plugin-themes 语义色）。 */
export function toManifestTheme(th) {
  return {
    id: th.name,
    label: th.displayName,
    type: th.type,
    colors: deriveSemanticColors(th),
  };
}

/** 生成面板 inkstone.list 主题条目（含系列、彩带与色点）。 */
export function toPanelThemeItem(th) {
  const b = th.base30;
  const item = {
    name: th.name,
    displayName: th.displayName,
    type: th.type,
    collection: th.collection || 'inkstone',
    ribbon: Array.isArray(th.ribbon) ? th.ribbon.slice(0, 3) : [],
    swatches: th.type === 'light'
      ? [b.black, b.darker_black, b.blue, b.green, b.red]
      : [b.one_bg, b.black2, b.blue, b.green, b.red],
  };
  if (th.paletteId) item.paletteId = th.paletteId;
  return item;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function hexToRgb(hex) {
  const h = String(hex || '').trim();
  if (!HEX_RE.test(h)) return null;
  return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
}

function channelLum(c) {
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return NaN;
  const [r, g, b] = rgb.map(channelLum);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 对比度（1..21）。 */
export function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  if (Number.isNaN(l1) || Number.isNaN(l2)) return NaN;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

const round2 = n => Math.round(n * 100) / 100;

const BASE16_ACCENT_KEYS = ['base04', 'base06', 'base08', 'base09', 'base0A', 'base0B', 'base0C', 'base0D', 'base0E', 'base0F'];

/**
 * WCAG 2.1 对比度门禁：正文 ≥ 7.0（AAA），弱化文字/主按钮/行内代码/语法高亮/语义槽 ≥ 4.5（AA）。
 * 返回 { ok, fails, metrics }。
 */
export function auditThemeContrast(th) {
  const b = th?.base30 || {};
  const s = th?.base16 || {};
  const light = th?.type === 'light';
  const canvas = light ? b.black : b.one_bg;

  const sem = deriveSemanticColors(th);
  const metrics = {
    main: round2(contrastRatio(b.white, canvas)),
    grey: round2(contrastRatio(b.grey_fg, canvas)),
    muted: round2(contrastRatio(b.grey_fg2, b.black2)),
    btn: round2(contrastRatio(b.black, b.blue)),
    inline: round2(contrastRatio(b.inline_code_fg, b.inline_code_bg)),
    base16: round2(Math.min(...BASE16_ACCENT_KEYS.map(k => contrastRatio(s[k], s.base00)))),
    semMain: round2(Math.min(
      contrastRatio(sem.foreground, sem.background),
      contrastRatio(sem.foreground, sem.card),
      contrastRatio(sem.foreground, sem.sidebar),
    )),
    semMuted: round2(Math.min(
      contrastRatio(sem.mutedForeground, sem.background),
      contrastRatio(sem.mutedForeground, sem.card),
    )),
    semPrimary: round2(contrastRatio(sem.primaryForeground, sem.primary)),
    semError: round2(contrastRatio(sem.error, sem.background)),
  };

  const fails = [];
  const check = (name, value, min) => {
    if (!(value >= min)) fails.push({ metric: name, value, min });
  };
  check('main', metrics.main, 7.0);
  check('grey', metrics.grey, 4.5);
  check('muted', metrics.muted, 4.5);
  check('btn', metrics.btn, 4.5);
  check('inline', metrics.inline, 4.5);
  check('base16', metrics.base16, 4.5);
  const badSlots = MANIFEST_SEMANTIC_KEYS.filter(k => !HEX_RE.test(String(sem[k] || '')));
  if (badSlots.length) fails.push({ metric: 'semanticSlots', value: badSlots.join(','), min: '25 valid hex slots' });
  check('semMain', metrics.semMain, 7.0);
  check('semMuted', metrics.semMuted, 4.5);
  check('semPrimary', metrics.semPrimary, 4.5);
  check('semError', metrics.semError, 4.5);

  return { ok: fails.length === 0, fails, metrics };
}
