// Palettes adapted from VS Code themes; each entry names its source.
// License notices: THIRD_PARTY_NOTICES.md
// syntax order: comment, variable, constant, string, regex, function, keyword, class, tag, attribute
const palettes = [
  {
    // VS Code built-in "Red" (Microsoft, MIT)
    name: 'dark', displayName: 'Eye-Protect Red Dark', type: 'dark',
    bg: '#390000', fg: '#f8f8f8', card: '#300000', sidebar: '#330000',
    surface: '#580000', hover: '#770000', border: '#772222',
    primary: '#ff6666', onPrimary: '#220000', muted: '#cc9999',
    error: '#ff4444', onError: '#220000', selection: '#750000',
    syntax: ['#e7c0c0', '#fb9a4b', '#eb939a', '#cd8d8d', '#ffe862', '#ffb454', '#ff6262', '#fec758', '#ff6262', '#fec758'],
  },
  {
    // LizRomero.red-rose-ladybugtheme (MIT)
    name: 'light-ladybug', displayName: 'Eye-Protect Red Light (Ladybug)', type: 'light',
    bg: '#fff6f7', fg: '#3d0a0d', card: '#ffffff', sidebar: '#fff0f2',
    surface: '#ffe5ec', hover: '#ffe2e2', border: '#ffccd5',
    primary: '#e31414', onPrimary: '#ffffff', muted: '#a4133c',
    error: '#e31414', onError: '#ffffff', selection: '#ffccd5',
    syntax: ['#f78b8b', '#a4133c', '#e31414', '#ff8fa3', '#ff4d6d', '#ff4d6d', '#e04f4f', '#a4133c', '#e31414', '#ff758f'],
  },
  {
    // Ladybug with redder surfaces
    name: 'light-ladybug-deep', displayName: 'Eye-Protect Red Light (Ladybug Deep)', type: 'light',
    bg: '#ffecec', fg: '#3d0a0d', card: '#fff6f7', sidebar: '#ffe2e2',
    surface: '#ffd6d6', hover: '#ffcccc', border: '#f5b5b5',
    primary: '#e31414', onPrimary: '#ffffff', muted: '#a4133c',
    error: '#e31414', onError: '#ffffff', selection: '#ffc2c2',
    syntax: ['#f78b8b', '#a4133c', '#e31414', '#ff8fa3', '#ff4d6d', '#ff4d6d', '#e04f4f', '#a4133c', '#e31414', '#ff758f'],
  },
  {
    // Zifoduk.pink-hyper-floss, light variant (MIT)
    name: 'light-hyper-floss', displayName: 'Eye-Protect Red Light (Hyper Floss)', type: 'light',
    bg: '#ffecec', fg: '#5c0017', card: '#fff5f5', sidebar: '#ffecec',
    surface: '#ffe0e3', hover: '#ffd0d8', border: '#ff9db4',
    primary: '#ff2e63', onPrimary: '#ffffff', muted: '#ff7397',
    error: '#c22f36', onError: '#ffffff', selection: '#ffb9c8',
    syntax: ['#4b0013', '#c20049', '#c22f36', '#998412', '#5c0017', '#ab0098', '#ff0054', '#058ed1', '#c20049', '#c22f36'],
  },
  {
    // tombliboo0226.yaobian-theme, Danxia light (MIT)
    name: 'light-danxia', displayName: 'Eye-Protect Red Light (Danxia)', type: 'light',
    bg: '#fff7f7', fg: '#4a1c1c', card: '#fffcfc', sidebar: '#fff0f0',
    surface: '#f8e6e6', hover: '#f3dcdc', border: '#e9dcdc',
    primary: '#a03c3c', onPrimary: '#fff7f7', muted: '#834f4d',
    error: '#dd0000', onError: '#ffffff', selection: '#e4c2c2',
    syntax: ['#a1756d', '#4a1c1c', '#3a6cd1', '#754e9e', '#007e81', '#ae5a56', '#b03833', '#865700', '#b03833', '#865700'],
  },
];

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function luminance(hex) {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Darken a color, keeping its hue, until it reads on every given light color.
function darkenFor(color, ...against) {
  let result = color;
  while (against.some((other) => contrast(result, other) < 4.5)) {
    result = '#' + channels(result).map((v) => Math.floor(v * 0.96).toString(16).padStart(2, '0')).join('');
  }
  return result;
}

function toColors(p) {
  const light = p.type === 'light';
  const text = (color) => (light ? darkenFor(color, p.bg, p.card, p.sidebar, p.surface) : color);
  const primary = light ? darkenFor(p.primary, p.onPrimary) : p.primary;
  const [comment, variable, constant, string, regex, fn, keyword, cls, tag, attribute] = p.syntax.map(text);
  return {
    background: p.bg, foreground: p.fg,
    card: p.card, cardForeground: p.fg,
    popover: p.card, popoverForeground: p.fg,
    primary, primaryForeground: p.onPrimary,
    secondary: p.surface, secondaryForeground: p.fg,
    muted: p.surface, mutedForeground: text(p.muted),
    accent: p.hover, accentForeground: p.fg,
    destructive: p.error, destructiveForeground: p.onError,
    border: p.border, input: p.border, ring: primary,
    chart1: primary, chart2: cls, chart3: variable, chart4: string, chart5: fn,
    sidebar: p.sidebar, sidebarForeground: p.fg,
    sidebarPrimary: primary, sidebarPrimaryForeground: p.onPrimary,
    sidebarAccent: p.hover, sidebarAccentForeground: p.fg,
    sidebarBorder: p.border, sidebarRing: primary,
    chatUserBg: p.surface, chatUserForeground: p.fg,
    syntaxBg: p.card, syntaxFg: p.fg,
    syntaxComment: comment, syntaxVariable: variable, syntaxConstant: constant,
    syntaxString: string, syntaxRegex: regex, syntaxFunction: fn,
    syntaxKeyword: keyword, syntaxClass: cls, syntaxTag: tag,
    syntaxAttribute: attribute, syntaxSelection: p.selection,
  };
}

export const themes = palettes.map((p) => ({
  name: p.name,
  displayName: p.displayName,
  type: p.type,
  colors: toColors(p),
}));

export async function activate(context) {
  const registered = themes.map((theme) => context.ui.theme.register(theme));
  return {
    dispose() {
      registered.forEach((theme) => theme.dispose());
    },
  };
}
