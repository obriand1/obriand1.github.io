// Graphiques SVG légers : barres temporelles, courbes, histogramme, sparkline
import { el, fmtInt } from './format.js';

const NS = 'http://www.w3.org/2000/svg';

function s(tag, attrs = {}, ...children) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  for (const c of children) if (c != null) e.append(c);
  return e;
}

function text(x, y, str, attrs = {}) {
  const t = s('text', { x, y, ...attrs });
  t.textContent = str;
  return t;
}

// ------------------------------------------------------------------ infobulle partagée

const tip = () => document.getElementById('tooltip');

export function showTooltip(evt, title, rows) {
  const t = tip();
  t.replaceChildren();
  if (title) t.append(el('div', { class: 'tt-title', text: title }));
  for (const r of rows) {
    const key = el('span', { class: 'k' });
    if (r.color) key.append(el('span', { class: r.box ? 'sw' : 'ln', style: `background:${r.color}` }));
    key.append(document.createTextNode(r.label));
    t.append(el('div', { class: 'tt-row' }, key, el('span', { class: 'v', text: r.value })));
  }
  t.hidden = false;
  const pad = 14;
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  if (x + w > window.innerWidth - 8) x = evt.clientX - w - pad;
  if (y + h > window.innerHeight - 8) y = evt.clientY - h - pad;
  t.style.left = `${Math.max(4, x)}px`;
  t.style.top = `${Math.max(4, y)}px`;
}

export function hideTooltip() {
  tip().hidden = true;
}

// ------------------------------------------------------------------ échelles

export function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

function niceTicks(min, max, count = 4) {
  if (!(max > min)) max = min + 1;
  const step = niceStep((max - min) / count);
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(+v.toFixed(10));
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function header(container, title, sub, legend) {
  container.append(el('div', { class: 'chart-title', text: title }));
  if (sub) container.append(el('div', { class: 'chart-sub', text: sub }));
  if (legend?.length) {
    const lg = el('div', { class: 'chart-legend' });
    for (const l of legend) {
      lg.append(el('span', { class: 'key' }, el('span', { class: l.line ? 'ln' : 'sw', style: `background:${l.color}` }), l.label));
    }
    container.append(lg);
  }
}

function dataTable(container, headers, rows) {
  const det = el('details');
  det.append(el('summary', { text: 'Voir les données' }));
  const tbl = el('table');
  tbl.append(el('thead', {}, el('tr', {}, headers.map((h) => el('th', { text: h })))));
  const tb = el('tbody');
  for (const r of rows) tb.append(el('tr', {}, r.map((c) => el('td', { text: c }))));
  tbl.append(tb);
  det.append(el('div', { class: 'table-wrap' }, tbl));
  container.append(det);
}

/** Positions des étiquettes d'axe X : une par année au plus, espacées selon la largeur. */
function xLabelIndices(labels, perYear, plotW) {
  const nYears = Math.ceil(labels.length / perYear);
  const every = Math.max(1, Math.ceil(nYears / Math.max(1, Math.floor(plotW / 42))));
  const idx = [];
  for (let y = 0; y < nYears; y += every) idx.push(y * perYear);
  return idx;
}

// ------------------------------------------------------------------ barres

/**
 * opts : { title, sub, labels, values, cls (tableau 'b' | 'a' | ''), fmt, axisFmt, perYear, yearOf(i), legend }
 */
export function barChart(container, opts) {
  container.replaceChildren();
  header(container, opts.title, opts.sub, opts.legend);
  const N = opts.values.length;
  const W = Math.max(260, container.clientWidth || 440);
  const H = 150;
  const m = { l: 46, r: 6, t: 8, b: 22 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const max = Math.max(0, ...opts.values.filter(Number.isFinite));
  const ticks = niceTicks(0, max || 1);
  const top = ticks[ticks.length - 1];
  const y = (v) => m.t + ph - (v / top) * ph;
  const band = pw / N;
  const bw = Math.max(1, Math.min(24, band - (band > 4 ? 2 : 0.5)));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.title });
  const grid = s('g', { class: 'grid' });
  for (const t of ticks) {
    grid.append(s('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }));
    svg.append(text(m.l - 6, y(t) + 3.5, opts.axisFmt(t), { 'text-anchor': 'end' }));
  }
  svg.prepend(grid);
  const colors = { b: cssVar('--bar-b'), a: cssVar('--bar-a'), '': cssVar('--bar-other') };
  const bars = s('g');
  const r = bw >= 8 ? 4 : bw >= 4 ? 2 : 0;
  opts.values.forEach((v, i) => {
    if (!(v > 0)) return;
    const x = m.l + i * band + (band - bw) / 2;
    const h = Math.max(1, m.t + ph - y(v));
    const y0 = m.t + ph - h;
    const rr = Math.min(r, h);
    const d = rr
      ? `M${x},${m.t + ph}V${y0 + rr}Q${x},${y0} ${x + rr},${y0}H${x + bw - rr}Q${x + bw},${y0} ${x + bw},${y0 + rr}V${m.t + ph}Z`
      : `M${x},${m.t + ph}V${y0}H${x + bw}V${m.t + ph}Z`;
    bars.append(s('path', { d, fill: colors[opts.cls[i] || ''], 'data-i': i }));
  });
  svg.append(bars);
  svg.append(s('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph }));
  for (const i of xLabelIndices(opts.labels, opts.perYear, pw)) {
    svg.append(text(m.l + i * band + (opts.perYear > 1 ? 0 : band / 2), H - 6, opts.yearOf(i), { 'text-anchor': opts.perYear > 1 ? 'start' : 'middle' }));
  }
  const hit = s('rect', { x: m.l, y: m.t, width: pw, height: ph, fill: 'transparent' });
  let last = -1;
  hit.addEventListener('pointermove', (evt) => {
    const rect = svg.getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(N - 1, Math.floor((px - m.l) / band)));
    if (i !== last) {
      bars.querySelectorAll('path').forEach((p) => p.setAttribute('opacity', +p.dataset.i === i ? 1 : 0.55));
      last = i;
    }
    showTooltip(evt, opts.labels[i], [{ label: opts.short || opts.title, value: opts.fmt(opts.values[i]), color: colors[opts.cls[i] || ''], box: true }]);
  });
  hit.addEventListener('pointerleave', () => {
    bars.querySelectorAll('path').forEach((p) => p.removeAttribute('opacity'));
    last = -1;
    hideTooltip();
  });
  svg.append(hit);
  container.append(svg);
  dataTable(container, ['Période', opts.short || opts.title], opts.labels.map((l, i) => [l, opts.fmt(opts.values[i])]));
}

// ------------------------------------------------------------------ courbes

/**
 * opts : { title, sub, labels, series: [{ name, values, color, counts }], fmt, axisFmt, perYear, yearOf, bands: [{ from, to, label, fill }] }
 */
export function lineChart(container, opts) {
  container.replaceChildren();
  const series = opts.series.filter((sr) => sr.values.some(Number.isFinite));
  header(container, opts.title, opts.sub, series.length > 1 ? series.map((sr) => ({ label: sr.name, color: sr.color, line: true })) : null);
  if (!series.length) {
    container.append(el('div', { class: 'empty', text: 'Pas de données de prix pour cette sélection.' }));
    return;
  }
  const N = opts.labels.length;
  const W = Math.max(260, container.clientWidth || 440);
  const H = 170;
  const endLabels = series.length <= 3;
  const m = { l: 46, r: endLabels ? 58 : 8, t: 14, b: 22 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const all = series.flatMap((sr) => sr.values.filter(Number.isFinite));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo) * 0.08 || hi * 0.1 || 1;
  const ticks = niceTicks(Math.max(0, lo - pad), hi + pad);
  const t0 = ticks[0];
  const t1 = ticks[ticks.length - 1];
  const band = pw / N;
  const x = (i) => m.l + i * band + band / 2;
  const y = (v) => m.t + ph - ((v - t0) / (t1 - t0)) * ph;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.title });
  for (const b of opts.bands || []) {
    if (b.to < 0 || b.from >= N) continue;
    const bx = m.l + Math.max(0, b.from) * band;
    const bx2 = m.l + Math.min(N, b.to + 1) * band;
    svg.append(s('rect', { x: bx, y: m.t, width: bx2 - bx, height: ph, fill: b.fill }));
    svg.append(text(bx + 3, m.t - 3, b.label, { class: 'band-label' }));
  }
  const grid = s('g', { class: 'grid' });
  for (const t of ticks) {
    grid.append(s('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }));
    svg.append(text(m.l - 6, y(t) + 3.5, opts.axisFmt(t), { 'text-anchor': 'end' }));
  }
  svg.append(grid);
  svg.append(s('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph }));
  for (const sr of series) {
    let d = '';
    let pen = false;
    let lastI = -1;
    sr.values.forEach((v, i) => {
      if (!Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
      lastI = i;
    });
    svg.append(s('path', { d, fill: 'none', stroke: sr.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    // points isolés (entourés de valeurs manquantes)
    sr.values.forEach((v, i) => {
      if (Number.isFinite(v) && !Number.isFinite(sr.values[i - 1]) && !Number.isFinite(sr.values[i + 1])) {
        svg.append(s('circle', { cx: x(i), cy: y(v), r: 2.5, fill: sr.color }));
      }
    });
    if (lastI >= 0) {
      svg.append(s('circle', { cx: x(lastI), cy: y(sr.values[lastI]), r: 4, fill: sr.color, stroke: cssVar('--surface-1'), 'stroke-width': 2 }));
      sr.endY = y(sr.values[lastI]);
      sr.endX = x(lastI);
      sr.endV = sr.values[lastI];
    }
  }
  if (endLabels) {
    const placed = series.filter((sr) => sr.endY != null).sort((a, b) => a.endY - b.endY);
    const collide = placed.some((sr, i) => i > 0 && sr.endY - placed[i - 1].endY < 12);
    if (!collide) {
      for (const sr of placed) svg.append(text(sr.endX + 8, sr.endY + 4, opts.axisFmt(sr.endV), { class: 'end-label' }));
    }
  }
  for (const i of xLabelIndices(opts.labels, opts.perYear, pw)) {
    svg.append(text(m.l + i * band + (opts.perYear > 1 ? 0 : band / 2), H - 6, opts.yearOf(i), { 'text-anchor': opts.perYear > 1 ? 'start' : 'middle' }));
  }
  const cross = s('line', { class: 'crosshair', y1: m.t, y2: m.t + ph, visibility: 'hidden' });
  svg.append(cross);
  const hit = s('rect', { x: m.l, y: m.t, width: pw, height: ph, fill: 'transparent' });
  hit.addEventListener('pointermove', (evt) => {
    const rect = svg.getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(N - 1, Math.floor((px - m.l) / band)));
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    showTooltip(evt, opts.labels[i], series.map((sr) => ({
      label: sr.counts ? `${sr.name} (${fmtInt(sr.counts[i])})` : sr.name,
      value: opts.fmt(sr.values[i]),
      color: sr.color,
    })));
  });
  hit.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    hideTooltip();
  });
  svg.append(hit);
  container.append(svg);
  dataTable(container, ['Période', ...series.map((sr) => sr.name)], opts.labels.map((l, i) => [l, ...series.map((sr) => opts.fmt(sr.values[i]))]));
}

// ------------------------------------------------------------------ histogramme

export function histogram(container, h, opts) {
  container.replaceChildren();
  if (!h) {
    container.append(el('div', { class: 'empty', text: 'Pas assez de transactions avec un prix au m² pour cette sélection.' }));
    return;
  }
  const cKept = cssVar('--bar-b');
  const cEx = cssVar('--excluded');
  const legend = [{ label: 'Retenues', color: cKept }];
  if (h.nExcl) legend.push({ label: 'Écartées', color: cEx });
  header(container, opts.title, opts.sub, legend);
  const nb = h.kept.length;
  const W = Math.max(260, container.clientWidth || 440);
  const H = 150;
  const m = { l: 46, r: 8, t: 14, b: 22 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const tot = h.kept.map((k, i) => k + h.excl[i]);
  const ticks = niceTicks(0, Math.max(...tot) || 1);
  const top = ticks[ticks.length - 1];
  const band = pw / nb;
  const bw = Math.max(1, band - 1);
  const xOf = (lv) => m.l + ((lv - h.lo) / (h.hi - h.lo)) * pw;
  const y = (v) => m.t + ph - (v / top) * ph;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.title });
  const grid = s('g', { class: 'grid' });
  for (const t of ticks) {
    grid.append(s('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }));
    svg.append(text(m.l - 6, y(t) + 3.5, opts.axisCount(t), { 'text-anchor': 'end' }));
  }
  svg.append(grid);
  const g = s('g');
  for (let i = 0; i < nb; i++) {
    const x = m.l + i * band;
    if (h.kept[i]) g.append(s('rect', { x, y: y(h.kept[i]), width: bw, height: m.t + ph - y(h.kept[i]), fill: cKept, 'data-i': i }));
    if (h.excl[i]) {
      const y0 = y(h.kept[i]);
      const y1 = y(h.kept[i] + h.excl[i]);
      g.append(s('rect', { x, y: y1, width: bw, height: Math.max(1, y0 - y1 - (h.kept[i] ? 1 : 0)), fill: cEx, 'data-i': i }));
    }
  }
  svg.append(g);
  svg.append(s('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph }));
  // graduations logarithmiques 1-2-5
  for (let e = Math.floor(h.lo); e <= Math.ceil(h.hi); e++) {
    for (const mult of [1, 2, 5]) {
      const lv = e + Math.log10(mult);
      if (lv < h.lo || lv > h.hi) continue;
      const xv = xOf(lv);
      svg.append(s('line', { x1: xv, x2: xv, y1: m.t + ph, y2: m.t + ph + 3, stroke: cssVar('--axis') }));
      svg.append(text(xv, H - 6, opts.axisPrice(10 ** lv), { 'text-anchor': 'middle' }));
    }
  }
  for (const th of opts.thresholds || []) {
    if (th.value == null || !(th.value > 0)) continue;
    const lv = Math.log10(th.value);
    if (lv < h.lo || lv > h.hi) continue;
    const xv = xOf(lv);
    svg.append(s('line', { x1: xv, x2: xv, y1: m.t, y2: m.t + ph, stroke: cssVar('--text-secondary'), 'stroke-width': 1 }));
    svg.append(text(xv + (th.side === 'max' ? -3 : 3), m.t - 3, th.label, { class: 'band-label', 'text-anchor': th.side === 'max' ? 'end' : 'start' }));
  }
  const hit = s('rect', { x: m.l, y: m.t, width: pw, height: ph, fill: 'transparent' });
  hit.addEventListener('pointermove', (evt) => {
    const rect = svg.getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(nb - 1, Math.floor((px - m.l) / band)));
    g.querySelectorAll('rect').forEach((r) => r.setAttribute('opacity', +r.dataset.i === i ? 1 : 0.55));
    const a = 10 ** (h.lo + i * h.w);
    const b = 10 ** (h.lo + (i + 1) * h.w);
    const rows = [{ label: 'Retenues', value: fmtInt(h.kept[i]), color: cKept, box: true }];
    if (h.nExcl) rows.push({ label: 'Écartées', value: fmtInt(h.excl[i]), color: cEx, box: true });
    showTooltip(evt, `${opts.axisPrice(a)} – ${opts.axisPrice(b)} €/m²`, rows);
  });
  hit.addEventListener('pointerleave', () => {
    g.querySelectorAll('rect').forEach((r) => r.removeAttribute('opacity'));
    hideTooltip();
  });
  svg.append(hit);
  container.append(svg);
  const rows = [];
  for (let i = 0; i < nb; i++) {
    if (!h.kept[i] && !h.excl[i]) continue;
    rows.push([`${opts.axisPrice(10 ** (h.lo + i * h.w))} – ${opts.axisPrice(10 ** (h.lo + (i + 1) * h.w))}`, fmtInt(h.kept[i]), fmtInt(h.excl[i])]);
  }
  dataTable(container, ['Prix au m² (€)', 'Retenues', 'Écartées'], rows);
}

// ------------------------------------------------------------------ sparkline

export function sparkline(values, highlight, W = 200) {
  const H = 30;
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => Number.isFinite(v));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' });
  if (pts.length < 2) return svg;
  const lo = Math.min(...pts.map((p) => p[1]));
  const hi = Math.max(...pts.map((p) => p[1]));
  const x = (i) => 4 + (i / (values.length - 1)) * (W - 8);
  const y = (v) => H - 4 - ((v - lo) / (hi - lo || 1)) * (H - 8);
  svg.append(s('path', {
    d: pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i)},${y(v)}`).join(''),
    fill: 'none', stroke: cssVar('--axis'), 'stroke-width': 2, 'stroke-linejoin': 'round',
  }));
  for (const [i, v] of pts) {
    if (highlight(i)) svg.append(s('circle', { cx: x(i), cy: y(v), r: 2.5, fill: cssVar('--accent') }));
  }
  return svg;
}
