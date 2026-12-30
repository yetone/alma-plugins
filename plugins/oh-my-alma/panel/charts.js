/* OhMyAlma — SVG Charts: Stacked Trend, 26-Week Heatmap, Live Monitor Area */
(function () {
  const S = window.OMT_STATE;
  const IC = window.OMT_ICONS;

  function niceMax(raw) {
    if (!raw || raw <= 0) return 10;
    const exp = Math.floor(Math.log10(raw));
    const base = Math.pow(10, exp);
    const f = raw / base;
    if (f <= 1.2) return 1.2 * base;
    if (f <= 2) return 2 * base;
    if (f <= 3) return 3 * base;
    if (f <= 5) return 5 * base;
    return 10 * base;
  }

  function smoothPath(pts, minY, maxY) {
    if (!pts.length) return '';
    if (pts.length === 1) return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1x = p1[0] + (p2[0] - p0[0]) / 6;
      const c1y = Math.max(minY, Math.min(maxY, p1[1] + (p2[1] - p0[1]) / 6));
      const c2x = p2[0] - (p3[0] - p1[0]) / 6;
      const c2y = Math.max(minY, Math.min(maxY, p2[1] - (p3[1] - p1[1]) / 6));
      d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    return d;
  }

  function fmtTrendVal(v) {
    const m = S.state.chartMetric;
    if (m === 'tokens') return S.fmtCompactTok(v);
    if (m === 'cost') return S.fmtMoney(v);
    if (m === 'reqs') return String(Math.round(v));
    return `${Math.round(v)} tok/s`;
  }

  function fmtAxisVal(v) {
    // 仅坐标轴去尾零（100.00M → 100M），KPI 的 2 位精度不动
    const stripZero = s => String(s)
      .replace(/(\.\d*?[1-9])0+([A-Za-z%]?)$/, '$1$2')
      .replace(/\.0+([A-Za-z%]?)$/, '$1');
    const m = S.state.chartMetric;
    if (v <= 0) return '0';
    if (m === 'tokens') return stripZero(S.fmtCompactTok(v));
    if (m === 'cost') {
      const sym = S.state.currency === 'CNY' ? '¥' : '$';
      const scaled = v * (S.state.currency === 'CNY' ? (S.state.usdToCny || 7.25) : 1);
      return stripZero(sym + (scaled >= 10 ? Math.round(scaled) : scaled.toFixed(1)));
    }
    if (m === 'reqs') return String(Math.round(v));
    return String(Math.round(v));
  }

  function renderTrendChart(rep, onRedraw) {
    const st = S.state;
    const svgHost = document.getElementById('trendSvg');
    const legendHost = document.getElementById('trendLegend');
    const tipEl = document.getElementById('trendTip');
    if (!svgHost || !legendHost) return;
    if (tipEl) tipEl.classList.remove('show');

    const isHourly = st.range === 'today' || st.range === 'yesterday';
    const isSpeed = st.chartMetric === 'speed';
    const groupField = st.chartGroup === 'source' ? 'bySource' : 'byModel';

    let buckets = [];
    if (rep) {
      if (isHourly && Array.isArray(rep.hourly) && rep.hourly.length) {
        buckets = rep.hourly.map(h => ({
          label: h.hour || `${String(h.hourIndex || 0).padStart(2, '0')}:00`,
          fullLabel: h.hour || `${String(h.hourIndex || 0).padStart(2, '0')}:00`,
          totalTokens: h.tokens || 0,
          totalUsd: h.usd || 0,
          totalReqs: h.reqs || 0,
          speeds: h.speeds || [],
          byModel: h.byModel || {},
          bySource: h.bySource || {}
        }));
      } else if (Array.isArray(rep.daily) && rep.daily.length) {
        buckets = rep.daily.map(d => ({
          label: String(d.day || '').slice(5).replace('-', '/'),
          fullLabel: d.day || '',
          totalTokens: d.tokens || 0,
          totalUsd: d.usd || 0,
          totalReqs: d.reqs || 0,
          speeds: d.speeds || [],
          byModel: d.byModel || {},
          bySource: d.bySource || {}
        }));
      }
    }

    const metricOf = e => {
      if (!e) return 0;
      if (st.chartMetric === 'tokens') return e.tokens || 0;
      if (st.chartMetric === 'cost') return e.usd || 0;
      if (st.chartMetric === 'reqs') return e.reqs || 0;
      const sp = e.speeds || [];
      return sp.length ? sp.reduce((a, b) => a + b, 0) / sp.length : 0;
    };

    const seriesTotals = new Map();
    const seriesSpeeds = new Map();
    let hasData = false;
    for (const b of buckets) {
      const bd = b[groupField] || {};
      const keys = Object.keys(bd);
      if (keys.length) {
        for (const k of keys) {
          const v = metricOf(bd[k]);
          if (v > 0) hasData = true;
          seriesTotals.set(k, (seriesTotals.get(k) || 0) + (isSpeed ? (bd[k].reqs || 1) : v));
          if (isSpeed && bd[k].speeds?.length) {
            const arr = seriesSpeeds.get(k) || [];
            for (const sv of bd[k].speeds) arr.push(sv);
            seriesSpeeds.set(k, arr);
          }
        }
      } else {
        const fb = st.chartMetric === 'tokens' ? b.totalTokens
          : st.chartMetric === 'cost' ? b.totalUsd
          : st.chartMetric === 'reqs' ? b.totalReqs
          : (b.speeds?.length ? b.speeds.reduce((a, c) => a + c, 0) / b.speeds.length : 0);
        if (fb > 0) {
          hasData = true;
          const fk = st.lang === 'zh' ? '总计' : 'Total';
          b[groupField] = { [fk]: { tokens: b.totalTokens, usd: b.totalUsd, reqs: b.totalReqs, speeds: b.speeds } };
          seriesTotals.set(fk, (seriesTotals.get(fk) || 0) + fb);
        }
      }
    }

    if (!buckets.length || !hasData) {
      st.trendColorMap = { group: st.chartGroup, colors: {} };
      const msg = isSpeed
        ? (st.lang === 'zh' ? '该时间段暂无有效速度样本' : 'No speed samples in this range')
        : (st.lang === 'zh' ? '该时间段暂无用量记录' : 'No usage records in this range');
      svgHost.innerHTML = `<div class="trend-empty">${msg}</div>`;
      legendHost.innerHTML = '';
      return;
    }

    const sorted = [...seriesTotals.entries()].sort((a, b) => b[1] - a[1]);
    const MAX_SERIES = 5;
    const topKeys = sorted.slice(0, MAX_SERIES).map(x => x[0]);
    const otherKeys = sorted.slice(MAX_SERIES).map(x => x[0]);
    const colors = IC.assignSeriesColors(st.chartGroup, topKeys);
    st.trendColorMap = {
      group: st.chartGroup,
      colors: Object.fromEntries(topKeys.map((k, i) => [k, colors[i]]))
    };
    const series = topKeys.map((k, idx) => {
      const lbl = st.chartGroup === 'source' && IC.SRC_LABELS[k]
        ? (st.lang === 'zh' ? IC.SRC_LABELS[k].zh : IC.SRC_LABELS[k].en)
        : k;
      let total = seriesTotals.get(k) || 0;
      if (isSpeed) {
        const sp = seriesSpeeds.get(k) || [];
        total = sp.length ? sp.reduce((a, c) => a + c, 0) / sp.length : 0;
      }
      return { key: k, name: lbl, color: colors[idx], total };
    });
    if (otherKeys.length && !isSpeed) {
      const ot = otherKeys.reduce((s, k) => s + (seriesTotals.get(k) || 0), 0);
      if (ot > 0) {
        series.push({
          key: '__other__',
          name: st.lang === 'zh' ? `其他 (${otherKeys.length})` : `Others (${otherKeys.length})`,
          color: 'var(--c-other)',
          total: ot
        });
      }
    }

    const otherSet = new Set(otherKeys);
    const grid = buckets.map(b => {
      const bd = b[groupField] || {};
      return series.map(sr => {
        if (sr.key === '__other__') {
          let sum = 0;
          for (const ok of otherSet) sum += metricOf(bd[ok]);
          return sum;
        }
        return metricOf(bd[sr.key]);
      });
    });

    const hidden = st.hiddenTrendSeries;
    let rawMax = 0;
    for (let i = 0; i < grid.length; i++) {
      let sum = 0;
      for (let j = 0; j < series.length; j++) {
        if (hidden.has(series[j].key)) continue;
        const v = grid[i][j] || 0;
        if (isSpeed) rawMax = Math.max(rawMax, v);
        else sum += v;
      }
      if (!isSpeed) rawMax = Math.max(rawMax, sum);
    }
    const maxVal = niceMax(rawMax || 1);

    const W = 340, H = 152, L = 34, R = 6, T = 10, B = 20, ph = H - T - B, pw = W - L - R;
    const bw = pw / buckets.length;
    const every = isHourly ? 4 : Math.max(1, Math.ceil(buckets.length / 6));

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${S.escHtml(S.t('secTrend'))}">`;
    [0, 0.5, 1].forEach(f => {
      const y = T + ph * (1 - f);
      svg += `<line class="gl" x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
      svg += `<text class="axis" x="${L - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end">${S.escHtml(fmtAxisVal(maxVal * f))}</text>`;
    });
    svg += `<line class="xhair" id="trendXhair" x1="0" x2="0" y1="${T}" y2="${T + ph}"/>`;

    if (isSpeed) {
      series.forEach((sr, sc) => {
        if (hidden.has(sr.key)) return;
        const pts = [];
        let dots = '';
        for (let bi = 0; bi < buckets.length; bi++) {
          const sv = grid[bi][sc] || 0;
          if (!sv) continue;
          const cx = L + bi * bw + bw / 2;
          const cy = T + ph * (1 - sv / maxVal);
          pts.push([cx, cy]);
          dots += `<circle class="ldot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.5" stroke="${S.escHtml(sr.color)}"/>`;
        }
        if (pts.length > 1) {
          svg += `<path d="${smoothPath(pts, T, T + ph)}" fill="none" stroke="${S.escHtml(sr.color)}" stroke-width="1.9" stroke-linecap="round"/>`;
        }
        svg += dots;
      });
    } else {
      const barW = Math.max(2, Math.min(20, bw * 0.68));
      for (let bi = 0; bi < buckets.length; bi++) {
        let stackY = T + ph;
        const x = L + bi * bw + (bw - barW) / 2;
        for (let sc = 0; sc < series.length; sc++) {
          if (hidden.has(series[sc].key)) continue;
          const v = grid[bi][sc] || 0;
          if (v <= 0) continue;
          const h = Math.max(2, (v / maxVal) * ph);
          stackY -= h;
          svg += `<rect x="${x.toFixed(1)}" y="${stackY.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.6" fill="${S.escHtml(series[sc].color)}" stroke="var(--card-solid)" stroke-width="1"/>`;
        }
      }
    }

    for (let bi = 0; bi < buckets.length; bi++) {
      if (bi % every === 0 || bi === buckets.length - 1) {
        const cx = L + bi * bw + bw / 2;
        svg += `<text class="axis" x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle">${S.escHtml(buckets[bi].label)}</text>`;
      }
      svg += `<rect class="hit" data-bi="${bi}" x="${(L + bi * bw).toFixed(1)}" y="${T}" width="${bw.toFixed(1)}" height="${ph}"/>`;
    }
    if (st.range === 'today' && isHourly && buckets.length === 24) {
      const now = new Date();
      const nowFrac = Number.isFinite(rep?.nowHour) ? rep.nowHour : (now.getHours() + now.getMinutes() / 60);
      const nowX = L + Math.min(24, Math.max(0, nowFrac)) * bw;
      svg += `<line class="now-line" x1="${nowX.toFixed(1)}" x2="${nowX.toFixed(1)}" y1="${T}" y2="${T + ph}"/>`;
      const flip = nowX > W - 36;
      svg += `<text class="now-lbl" x="${(flip ? nowX - 3 : nowX + 3).toFixed(1)}" y="${T + 9}" text-anchor="${flip ? 'end' : 'start'}">${st.lang === 'zh' ? '现在' : 'Now'}</text>`;
    }
    svg += '</svg>';
    svgHost.innerHTML = svg;

    // 悬停十字准线与提示
    const xhair = svgHost.querySelector('#trendXhair');
    const wrap = document.getElementById('trendWrap');
    svgHost.querySelectorAll('rect.hit').forEach(hit => {
      hit.addEventListener('pointerenter', () => {
        const bi = Number(hit.dataset.bi);
        const cx = L + bi * bw + bw / 2;
        if (xhair) { xhair.setAttribute('x1', cx.toFixed(1)); xhair.setAttribute('x2', cx.toFixed(1)); xhair.classList.add('show'); }
        if (!tipEl || !wrap) return;
        let tot = 0;
        const rows = [];
        series.forEach((sr, sc) => {
          if (hidden.has(sr.key)) return;
          const v = grid[bi][sc] || 0;
          if (v <= 0) return;
          if (!isSpeed) tot += v;
          rows.push(`<div class="trend-tip-row"><span class="trend-tip-l"><i class="dot-sm" style="background:${S.escHtml(sr.color)}"></i>${S.escHtml(sr.name)}</span><span class="mono">${S.escHtml(fmtTrendVal(v))}</span></div>`);
        });
        tipEl.innerHTML = `<div class="trend-tip-hd"><span>${S.escHtml(buckets[bi].fullLabel)}</span>${!isSpeed ? `<span class="mono">${S.escHtml(fmtTrendVal(tot))}</span>` : ''}</div>${rows.join('') || `<div class="muted">${S.t('noData')}</div>`}`;
        const pct = cx / W;
        tipEl.style.left = pct > 0.55 ? 'auto' : '8px';
        tipEl.style.right = pct > 0.55 ? '8px' : 'auto';
        tipEl.classList.add('show');
      });
    });
    // 使用属性赋值覆盖旧 handler，避免每次重绘向持久 svgHost 累加绑定 pointerleave 监听
    svgHost.onpointerleave = () => {
      if (xhair) xhair.classList.remove('show');
      if (tipEl) tipEl.classList.remove('show');
    };

    // 图例：单击显隐、双击单看/恢复
    legendHost.innerHTML = series.map(sr => {
      const isHidden = hidden.has(sr.key);
      return `<button type="button" class="leg-item ${isHidden ? 'is-hidden' : ''}" data-skey="${S.escHtml(sr.key)}" title="${st.lang === 'zh' ? '单击显隐 · 双击仅看该项' : 'Click toggle · Double-click isolate'}">
        <i class="dot-sm" style="background:${S.escHtml(sr.color)}"></i>
        <span>${S.escHtml(sr.name)}</span>
        <span class="mono muted">${S.escHtml(fmtTrendVal(sr.total))}</span>
      </button>`;
    }).join('');

    legendHost.querySelectorAll('button.leg-item').forEach(btn => {
      let clickTimer = null;
      const key = btn.dataset.skey;
      btn.addEventListener('click', () => {
        if (clickTimer) return;
        clickTimer = setTimeout(() => {
          clickTimer = null;
          if (hidden.has(key)) hidden.delete(key);
          else hidden.add(key);
          if (hidden.size >= series.length) hidden.clear();
          if (onRedraw) onRedraw();
        }, 190);
      });
      btn.addEventListener('dblclick', () => {
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
        const onlyThisVisible = series.every(sr => sr.key === key ? !hidden.has(sr.key) : hidden.has(sr.key));
        hidden.clear();
        if (!onlyThisVisible) {
          series.forEach(sr => { if (sr.key !== key) hidden.add(sr.key); });
        }
        if (onRedraw) onRedraw();
      });
    });
  }

  function renderHeatmap(rep, onSelectDay) {
    const st = S.state;
    const grid = document.getElementById('heatmapGrid');
    const monthsEl = document.getElementById('heatmapMonths');
    const sumEl = document.getElementById('heatSum');
    const tipEl = document.getElementById('heatmapTip');
    if (!grid) return;

    const hm = rep && rep.heatmap && Array.isArray(rep.heatmap.days) ? rep.heatmap : null;
    if (!hm || !hm.days.length) {
      grid.innerHTML = '';
      if (monthsEl) monthsEl.innerHTML = '';
      if (sumEl) sumEl.textContent = S.t('noData');
      return;
    }

    const days = hm.days;
    const enMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (monthsEl) {
      let lastMo = -1, lastW = -99, html = '';
      for (let w = 0; w < 26; w++) {
        const first = days[w * 7];
        let lbl = '';
        if (first && first.day) {
          const mo = Number(first.day.slice(5, 7));
          if (mo && mo !== lastMo && w - lastW >= 3) {
            lbl = st.lang === 'zh' ? `${mo}月` : enMonths[mo - 1];
            lastW = w;
            lastMo = mo;
          }
        }
        html += `<span>${lbl}</span>`;
      }
      monthsEl.innerHTML = html;
    }

    const best = hm.bestDay;
    const streak = hm.streak || 0;
    const summary = st.lang === 'zh'
      ? `活跃 ${hm.activeDays || 0}天 · 连续 ${streak}天 · ${S.fmtCompactTok(hm.totalTokens || 0)}${best ? ` · 峰值 ${best.day.slice(5)}` : ''}`
      : `${hm.activeDays || 0}d · ${streak}d streak · ${S.fmtCompactTok(hm.totalTokens || 0)}${best ? ` · Peak ${best.day.slice(5)}` : ''}`;
    if (sumEl) sumEl.textContent = summary;
    if (tipEl) tipEl.textContent = S.t('hmHint');

    const selDay = st.range === 'custom' && st.customStart && st.customStart === st.customEnd ? st.customStart : '';
    grid.innerHTML = '';
    for (let w = 0; w < 26; w++) {
      const col = document.createElement('div');
      col.className = 'hm-col';
      for (let d = 0; d < 7; d++) {
        const c = days[w * 7 + d];
        const cell = document.createElement('div');
        if (!c || c.future) {
          cell.className = 'hm-cell fut';
        } else {
          const lvl = Math.max(0, Math.min(4, c.level || 0));
          const isToday = c.day === hm.today;
          const isSel = c.day === selDay;
          cell.className = `hm-cell${lvl ? ` l${lvl}` : ''}${isToday ? ' is-today' : ''}${isSel ? ' is-selected' : ''}`;
          cell.title = `${c.day} · ${S.fmtCompactTok(c.tokens || 0)} · ${S.fmtMoney(c.usd || 0)} · ${c.reqs || 0} reqs`;
          cell.addEventListener('mouseenter', () => {
            if (tipEl) tipEl.textContent = `${c.day} · ${S.fmtCompactTok(c.tokens || 0)} · ${S.fmtMoney(c.usd || 0)}`;
          });
          cell.addEventListener('mouseleave', () => {
            if (tipEl) tipEl.textContent = S.t('hmHint');
          });
          cell.addEventListener('click', () => {
            if (onSelectDay) onSelectDay(c.day);
          });
        }
        col.appendChild(cell);
      }
      grid.appendChild(col);
    }
  }

  function drawMonitorAreaChart(snap) {
    const host = document.getElementById('monAreaChart');
    const inspect = document.getElementById('monInspectBar');
    if (!host) return;
    const bars = Array.isArray(snap?.bars) ? snap.bars : [];
    if (!bars.length) {
      host.innerHTML = `<div class="trend-empty" style="height:110px">${S.t('noData')}</div>`;
      return;
    }

    const W = 340, H = 120, L = 32, R = 6, T = 10, B = 18, pw = W - L - R, ph = H - T - B;
    const maxRate = niceMax(Math.max(10, ...bars.map(b => Number(b.tokPerSec || 0))));
    const step = bars.length > 1 ? pw / (bars.length - 1) : pw;
    const pts = bars.map((b, i) => [L + i * step, T + ph * (1 - (Number(b.tokPerSec || 0) / maxRate))]);
    const lineD = smoothPath(pts, T, T + ph);
    const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${(T + ph).toFixed(1)} L${pts[0][0].toFixed(1)},${(T + ph).toFixed(1)} Z`;
    const isLive = snap.status === 'live';
    const stroke = isLive ? 'var(--ok)' : 'var(--accent)';
    const areaInk = isLive ? 'var(--c-cache)' : 'var(--c-tokens)';

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Live throughput">
      <defs>
        <linearGradient id="monAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style="stop-color:${areaInk};stop-opacity:0.30"/>
          <stop offset="100%" style="stop-color:${areaInk};stop-opacity:0.02"/>
        </linearGradient>
      </defs>`;
    [0, 0.5, 1].forEach(f => {
      const y = T + ph * (1 - f);
      svg += `<line x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1"/>`;
      svg += `<text x="${L - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--muted-fg)" font-family="var(--mono)" font-size="8.5">${Math.round(maxRate * f)}</text>`;
    });
    svg += `<path d="${areaD}" fill="url(#monAreaGrad)"/>`;
    svg += `<path d="${lineD}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round"/>`;
    const sel = S.state.monitor.selectedBarIdx;
    if (sel >= 0 && sel < pts.length) {
      svg += `<circle cx="${pts[sel][0].toFixed(1)}" cy="${pts[sel][1].toFixed(1)}" r="3.5" fill="${stroke}" stroke="var(--card-solid)" stroke-width="1.5"/>`;
    } else if (pts.length) {
      const last = pts[pts.length - 1];
      svg += `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3" fill="${stroke}" stroke="var(--card-solid)" stroke-width="1.5"/>`;
    }
    const tickEvery = Math.max(1, Math.ceil(bars.length / 5));
    bars.forEach((b, i) => {
      if (i % tickEvery === 0 || i === bars.length - 1) {
        svg += `<text x="${pts[i][0].toFixed(1)}" y="${H - 4}" text-anchor="middle" fill="var(--muted-fg)" font-family="var(--mono)" font-size="8.5">${S.escHtml(b.label || '')}</text>`;
      }
      const x = Math.max(L, pts[i][0] - step / 2);
      svg += `<rect data-mi="${i}" x="${x.toFixed(1)}" y="${T}" width="${Math.max(4, step).toFixed(1)}" height="${ph}" fill="transparent" style="cursor:crosshair"/>`;
    });
    svg += '</svg>';
    host.innerHTML = svg;

    const showBar = idx => {
      if (!inspect) return;
      const b = bars[idx >= 0 && idx < bars.length ? idx : bars.length - 1];
      if (!b) { inspect.textContent = ''; return; }
      inspect.textContent = `${b.label || ''} · ${b.tokPerSec || 0} tok/s · In ${S.fmtMonTok(b.inFresh)} · CR ${S.fmtMonTok(b.cacheRead)} · Out ${S.fmtMonTok(b.out)}`;
    };
    showBar(sel);

    host.querySelectorAll('rect[data-mi]').forEach(r => {
      r.addEventListener('pointerenter', () => showBar(Number(r.dataset.mi)));
      r.addEventListener('click', () => {
        const idx = Number(r.dataset.mi);
        S.state.monitor.selectedBarIdx = S.state.monitor.selectedBarIdx === idx ? -1 : idx;
        drawMonitorAreaChart(snap);
      });
    });
    host.addEventListener('pointerleave', () => showBar(S.state.monitor.selectedBarIdx));
  }

  window.OMT_CHARTS = { fmtAxisVal, renderTrendChart, renderHeatmap, drawMonitorAreaChart };
})();
