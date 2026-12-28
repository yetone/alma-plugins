/* OhMyAlma — Brand & UI SVG Icons */
(function () {
  const UI_SVG = {
    brand: `<svg viewBox="0 0 128 128" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="omtB1" cx="24%" cy="22%" r="62%"><stop offset="0%" stop-color="#7CA6E8" stop-opacity="0.9"/><stop offset="100%" stop-color="#7CA6E8" stop-opacity="0"/></radialGradient>
        <radialGradient id="omtB2" cx="80%" cy="24%" r="60%"><stop offset="0%" stop-color="#7ED0B0" stop-opacity="0.88"/><stop offset="100%" stop-color="#7ED0B0" stop-opacity="0"/></radialGradient>
        <radialGradient id="omtB3" cx="82%" cy="82%" r="64%"><stop offset="0%" stop-color="#B59EE0" stop-opacity="0.9"/><stop offset="100%" stop-color="#B59EE0" stop-opacity="0"/></radialGradient>
        <clipPath id="omtSq"><rect x="4" y="4" width="120" height="120" rx="30"/></clipPath>
      </defs>
      <g clip-path="url(#omtSq)">
        <rect x="4" y="4" width="120" height="120" fill="#F4F8FD"/>
        <rect x="4" y="4" width="120" height="120" fill="url(#omtB1)"/>
        <rect x="4" y="4" width="120" height="120" fill="url(#omtB2)"/>
        <rect x="4" y="4" width="120" height="120" fill="url(#omtB3)"/>
      </g>
      <circle cx="64" cy="64" r="30" stroke="#FFFFFF" stroke-width="9" stroke-opacity="0.92"/>
      <path d="M24 80 C38 66, 46 66, 56 76 C66 82, 69 52, 74 52 C80 52, 84 68, 92 66 C98 64, 102 58, 106 54" stroke="#FFFFFF" stroke-width="5.5" stroke-linecap="round" fill="none"/>
      <circle cx="74" cy="52" r="8" fill="#F2A798"/>
    </svg>`,
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><polyline points="21 3 21 8 16 8"/></svg>',
    wide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
    alert: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    chevron: '<svg class="ico chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    external: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7"/><polyline points="7 7 17 7 17 17"/></svg>',
    search: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    tokens: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>',
    cost: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M14.8 9.2a2.6 2.6 0 0 0-2.8-1.7c-1.5 0-2.5.8-2.5 2s1 1.8 2.5 2.1 2.7.9 2.7 2.2-1.1 2.2-2.7 2.2a2.8 2.8 0 0 1-2.9-1.8"/><line x1="12" y1="6.2" x2="12" y2="7.5"/><line x1="12" y1="16" x2="12" y2="17.8"/></svg>',
    requests: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 20 9 4 6 12 2 12"/></svg>',
    cache: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    trend: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    heatmap: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
  };

  const BRAND_SVG = {
    alma: '<svg class="bico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.8 12 7.2l3.5 7.6"/><path d="M9.7 12.6h4.6"/></svg>',
    claude: '<svg class="bico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/></svg>',
    codex: '<svg class="bico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.182a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.998-2.9 6.056 6.056 0 0 0-.748-7.073zm-9.022 12.608a4.476 4.476 0 0 1-2.876-1.04l.142-.081 4.778-2.758a.795.795 0 0 0 .393-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.495 4.494zm-9.66-4.125a4.476 4.476 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.677l5.814 3.354-2.02 1.169a.076.076 0 0 1-.071 0l-4.83-2.787A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.856-5.833-3.388L15.12 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zM8.307 12.863l-2.02-1.164a.08.08 0 0 1-.038-.057V6.074a4.5 4.5 0 0 1 7.376-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v3l-2.597 1.5-2.607-1.5Z"/></svg>',
    antigravity: '<svg class="bico" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path fill="url(#agy-brand-grad)" d="M19.94 20.59c1.09.82 2.73.27 1.23-1.23C16.67 15 17.62 3 12.03 3S7.39 15 2.89 19.36c-1.64 1.64.14 2.05 1.23 1.23 4.23-2.86 3.95-7.91 7.91-7.91s3.68 5.05 7.91 7.91Z"/></svg>',
    gemini: '<svg class="bico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z"/></svg>',
    deepseek: '<svg class="bico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588z"/></svg>',
    minimax: '<svg class="bico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 16V9.5a2.5 2.5 0 0 1 4.6-1.3L12 14.5l4.4-6.3A2.5 2.5 0 0 1 21 9.5V16"/><circle cx="12" cy="18.5" r="1.5" fill="currentColor" stroke="none"/></svg>',
    qwen: '<svg class="bico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2.5 20.5 7.25 20.5 16.75 12 21.5 3.5 16.75 3.5 7.25"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/></svg>',
    xai: '<svg class="bico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"/></svg>',
    folder: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
    chat: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    branch: '<svg style="width:9px;height:9px;vertical-align:-1px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>',
    server: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="8" x="2" y="3" rx="2" ry="2"/><rect width="20" height="8" x="2" y="13" rx="2" ry="2"/><line x1="6" x2="6.01" y1="7" y2="7"/><line x1="6" x2="6.01" y1="17" y2="17"/></svg>',
    cpu: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/></svg>'
  };

  const PALETTE_LIGHT = ['#EA580C', '#7C3AED', '#059669', '#0284C7', '#2563EB', '#DB2777', '#D97706', '#64748B'];
  const PALETTE_DARK = ['#FB923C', '#A78BFA', '#34D399', '#38BDF8', '#60A5FA', '#F472B6', '#FBBF24', '#94A3B8'];
  const SRC_COLORS = {
    all: '#6366F1',
    alma: '#0D9488',
    claude: '#EA580C',
    antigravity: '#0284C7',
    codex: '#059669',
    gemini: '#7C3AED',
    pi: '#DB2777'
  };
  const SRC_LABELS = {
    all: { zh: '全部', en: 'All' },
    alma: { zh: 'Alma', en: 'Alma' },
    claude: { zh: 'Claude Code', en: 'Claude Code' },
    antigravity: { zh: 'Antigravity', en: 'Antigravity' },
    codex: { zh: 'Codex', en: 'Codex' },
    gemini: { zh: 'Gemini', en: 'Gemini' },
    pi: { zh: 'Pi', en: 'Pi' }
  };

  function isDark() {
    return document.documentElement.classList.contains('dark');
  }

  function getBrandMeta(kind, rawName, fallbackIdx) {
    const key = String(rawName || '').toLowerCase();
    const pal = isDark() ? PALETTE_DARK : PALETTE_LIGHT;
    const fallback = pal[(fallbackIdx || 0) % pal.length];
    if (kind === 'project') return { color: fallback, svg: BRAND_SVG.folder };
    if (kind === 'session') return { color: fallback, svg: BRAND_SVG.chat };
    if (key === 'alma' || key.startsWith('alma ')) {
      return { color: isDark() ? '#2DD4BF' : '#0D9488', svg: BRAND_SVG.alma };
    }
    if (key.includes('claude') || key.includes('anthropic') || key.includes('sonnet') || key.includes('opus') || key.includes('haiku')) {
      return { color: isDark() ? '#FB923C' : '#EA580C', svg: BRAND_SVG.claude };
    }
    if (key.includes('antigravity') || key.includes('agy')) {
      return { color: isDark() ? '#38BDF8' : '#0284C7', svg: BRAND_SVG.antigravity };
    }
    if (key.includes('codex') || key.includes('openai') || key.includes('gpt') || key.startsWith('o1') || key.startsWith('o3') || key.startsWith('o4')) {
      return { color: isDark() ? '#34D399' : '#059669', svg: BRAND_SVG.codex };
    }
    if (key.includes('gemini') || key.includes('google')) {
      return { color: isDark() ? '#A78BFA' : '#7C3AED', svg: BRAND_SVG.gemini };
    }
    if (key.includes('deepseek')) return { color: isDark() ? '#60A5FA' : '#2563EB', svg: BRAND_SVG.deepseek };
    if (key.includes('minimax')) return { color: isDark() ? '#F472B6' : '#DB2777', svg: BRAND_SVG.minimax };
    if (key.includes('qwen')) return { color: isDark() ? '#A78BFA' : '#6D28D9', svg: BRAND_SVG.qwen };
    if (key.includes('grok') || key.includes('xai')) return { color: isDark() ? '#E2E8F0' : '#0F172A', svg: BRAND_SVG.xai };
    if (key === 'pi') {
      return { color: SRC_COLORS[key] || fallback, svg: BRAND_SVG.cpu };
    }
    return { color: fallback, svg: BRAND_SVG.cpu };
  }

  function assignSeriesColors(kind, keys) {
    const pal = isDark() ? PALETTE_DARK : PALETTE_LIGHT;
    const used = new Set();
    return keys.map((k, i) => {
      let c = getBrandMeta(kind, k, i).color;
      if (used.has(c)) {
        const alt = pal.find(p => !used.has(p));
        if (alt) c = alt;
      }
      used.add(c);
      return c;
    });
  }

  window.OMT_ICONS = { UI_SVG, BRAND_SVG, SRC_COLORS, SRC_LABELS, getBrandMeta, assignSeriesColors };
})();
