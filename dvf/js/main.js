import { addressOf, ensureAddresses, getJSON, loadDep, rowRange } from './data.js';
import * as S from './stats.js';
import { barChart, hideTooltip, histogram, lineChart, niceStep, showTooltip, sparkline } from './charts.js';
import { MapView } from './map.js';
import {
  METRICS, el, fmtCompact, fmtDay, fmtEur, fmtEurCompact, fmtInt, fmtM2, fmtPct, fmtPm2,
  pctChange, periodLabel, yearsLabel,
} from './format.js';

const $ = (id) => document.getElementById(id);

// Palettes : séquentielle bleue (zones), divergente bleu ↔ rouge (évolutions), chaleur (points)
const SEQ = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#0f4a96'];
const DIV = ['#1757ac', '#519ced', '#b6d5f8', '#efefef', '#f9c9c8', '#ef7d7c', '#c42d2e'];
const HEAT = ['#fed976', '#feb24c', '#fd8d3c', '#f03b20', '#bd0026'];
const NA_FILL = '#dcdcdc';
const NODATA_FILL = '#f2f2f2';
const NO_PM2_POINT = '#8a8a8a';
const MAX_POINTS = 300000;
const FRANCE_BBOX = [-5.3, 41.3, 9.7, 51.2];
const GEO_LABELS = ['non localisée', 'centre de la commune', 'adresse (voie)', 'adresse', 'parcelle'];
const SERIES_CATS = { tous: [[1], [2], [3]], logements: [[1], [2]] };
const CAT_COLOR_VAR = { 1: '--series-1', 2: '--series-2', 3: '--series-3' };

const app = {
  meta: null,
  F: null,
  depsGeo: null,
  searchIndex: null,
  map: null,
  D: null,
  depGeo: null,
  R: null,
  rKey: '',
  loadToken: 0,
  view: null,
  state: null,
};

// ------------------------------------------------------------------ état et URL

function defaultState(meta) {
  const ys = meta.years;
  const last = ys[ys.length - 1];
  return {
    dep: null,
    com: null,
    group: 'logements',
    b: [last, last],
    a: [Math.max(ys[0], last - 1), Math.max(ys[0], last - 1)],
    metric: 'n',
    mode: 'value',
    step: 'q',
    clean: true,
    rules: structuredClone(meta.rules),
    trim: 0,
    layers: { zones: true, points: true, approx: false, color: 'pm2', period: 'b' },
    txExcluded: false,
  };
}

function readHash(st) {
  const p = new URLSearchParams(location.hash.slice(1));
  const ys = app.meta.years;
  const yr = (s) => {
    const m = /^(\d{4})(?:-(\d{4}))?$/.exec(s || '');
    if (!m) return null;
    const a = Math.max(ys[0], Math.min(+m[1], ys[ys.length - 1]));
    const b = Math.max(a, Math.min(+(m[2] || m[1]), ys[ys.length - 1]));
    return [a, b];
  };
  st.dep = p.get('dep') || null;
  st.com = p.get('com') || null;
  if (p.get('g') && app.meta.groups.some((g) => g.id === p.get('g'))) st.group = p.get('g');
  st.b = yr(p.get('b')) || st.b;
  st.a = yr(p.get('a')) || st.a;
  if (METRICS[p.get('m')]) st.metric = p.get('m');
  if (['value', 'delta'].includes(p.get('mode'))) st.mode = p.get('mode');
  if (['m', 'q', 'y'].includes(p.get('step'))) st.step = p.get('step');
  if (p.get('clean') === '0') st.clean = false;
  return st;
}

function hashOf(st) {
  const p = new URLSearchParams();
  if (st.dep) p.set('dep', st.dep);
  if (st.com) p.set('com', st.com);
  p.set('g', st.group);
  p.set('b', yearsLabel(st.b).replace('–', '-'));
  p.set('a', yearsLabel(st.a).replace('–', '-'));
  p.set('m', st.metric);
  p.set('mode', st.mode);
  p.set('step', st.step);
  if (!st.clean) p.set('clean', '0');
  return `#${p.toString()}`;
}

function writeHash(push) {
  const h = hashOf(app.state);
  if (h === location.hash) return;
  if (push) history.pushState(null, '', h);
  else history.replaceState(null, '', h);
}

// ------------------------------------------------------------------ utilitaires

const groupOf = (id) => app.meta.groups.find((g) => g.id === id);
const depName = (code) => app.meta.deps.find((d) => d.code === code)?.nom || code;
const hasPm2 = (group) => S.pmCatsOf(groupOf(group).cats).length > 0;
const catLabel = (k) => app.meta.categories[String(k)] || '';
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function rulesCustomized() {
  return app.state.trim > 0 || JSON.stringify(app.state.rules) !== JSON.stringify(app.meta.rules);
}

function setStatus(msg) {
  $('status').textContent = msg || '';
}

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function roundNice(v) {
  if (!Number.isFinite(v) || v === 0) return v;
  const p = 10 ** (Math.floor(Math.log10(Math.abs(v))) - 1);
  return Math.round(v / p) * p;
}

/** Classes de couleur : quantiles (valeurs) ou paliers symétriques (évolutions). */
function classify(values, mode, palette) {
  const vals = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!vals.length) return { breaks: [], colors: [], colorOf: () => null };
  if (mode === 'delta') {
    const abs = vals.map(Math.abs).sort((x, y) => x - y);
    const raw = Math.max(quantile(abs, 0.75), 1) / 3;
    const st = [1, 2, 2.5, 3, 4, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 75, 100].find((x) => x >= raw) || niceStep(raw);
    const breaks = [-3 * st, -2 * st, -st, st, 2 * st, 3 * st];
    const colorOf = (v) => {
      let i = 0;
      while (i < breaks.length && v >= breaks[i]) i++;
      return DIV[i];
    };
    return { breaks, colors: DIV, colorOf, delta: true };
  }
  const nCls = Math.min(palette.length, Math.max(1, new Set(vals).size));
  let breaks = [];
  for (let i = 1; i < nCls; i++) breaks.push(roundNice(quantile(vals, i / nCls)));
  breaks = [...new Set(breaks)].filter((b) => b > vals[0]);
  const colors = palette.length === breaks.length + 1 ? palette
    : breaks.length + 1 >= palette.length ? palette.slice(-(breaks.length + 1))
      : Array.from({ length: breaks.length + 1 }, (_, i) => palette[Math.round((i * (palette.length - 1)) / Math.max(1, breaks.length))]);
  const colorOf = (v) => {
    let i = 0;
    while (i < breaks.length && v >= breaks[i]) i++;
    return colors[i];
  };
  return { breaks, colors, colorOf };
}

function metricValue(st, metric) {
  if (!st) return NaN;
  const minN = app.meta.minCount;
  if (metric === 'n') return st.n;
  if (metric === 'v') return st.n ? st.v : NaN;
  if (metric === 'mv') return st.n >= minN ? st.mv : NaN;
  return (st.np ?? st.n) >= minN ? st.mp : NaN;
}

const spanYears = (r) => r[1] - r[0] + 1;

/** Nombre et montant sont des cumuls : si les deux périodes n'ont pas la même durée, on compare des moyennes annuelles. */
function perYearCompare(metric) {
  const st = app.state;
  return (metric === 'n' || metric === 'v') && spanYears(st.b) !== spanYears(st.a);
}

function periodDelta(vb, va, metric) {
  const st = app.state;
  return perYearCompare(metric) ? pctChange(vb / spanYears(st.b), va / spanYears(st.a)) : pctChange(vb, va);
}

function zoneDisplayValue(B, A, metric, mode) {
  const minN = app.meta.minCount;
  const vb = metricValue(B, metric);
  if (mode === 'value') return metric === 'n' ? vb : (B && B.n > 0 ? vb : NaN);
  if (!B || !A || B.n < minN || A.n < minN) return NaN;
  return periodDelta(vb, metricValue(A, metric), metric) ?? NaN;
}

// ------------------------------------------------------------------ initialisation

async function init() {
  try {
    [app.meta, app.F, app.depsGeo] = await Promise.all([
      getJSON('data/meta.json'), getJSON('data/france.json'), getJSON('data/geo/departements.geojson'),
    ]);
  } catch (e) {
    document.body.replaceChildren(el('div', { class: 'note', style: 'margin:40px' },
      'Données introuvables. Générez-les avec « python3 scripts/build.py », puis servez le dossier app/ avec un serveur web (et non en ouvrant index.html directement). ',
      el('br'), String(e)));
    return;
  }
  app.state = readHash(defaultState(app.meta));
  buildControls();
  app.map = new MapView($('map'), {
    onZoneHover: zoneTooltip,
    onZoneLeave: hideTooltip,
    onZoneClick: (src, code) => {
      if (src === 'deps') {
        if (!app.depsGeo.features.find((f) => f.properties.code === code)?.properties.dvf) return;
        if (code !== app.state.dep) selectDep(code, { push: true });
      } else if (code) selectCommune(code, { push: true });
    },
    onPointsClick: showPointsPopup,
  });
  await app.map.init();
  app.map.setDeps(app.depsGeo);
  window.addEventListener('popstate', () => navigateFromHash());
  let lastW = 0;
  new ResizeObserver(debounce((entries) => {
    const w = entries[0].contentRect.width;
    if (Math.abs(w - lastW) > 1 && app.view) renderPanel();
    lastW = w;
  }, 150)).observe($('panel'));
  await navigateFromHash(true);
}

async function navigateFromHash(first = false) {
  const st = readHash({ ...app.state });
  Object.assign(app.state, { group: st.group, b: st.b, a: st.a, metric: st.metric, mode: st.mode, step: st.step, clean: st.clean });
  syncControls();
  if (st.dep && app.meta.deps.some((d) => d.code === st.dep)) {
    if (st.dep !== app.state.dep || !app.D) await selectDep(st.dep, { fit: !st.com, push: false });
    if (st.com && st.com !== app.state.com) await selectCommune(st.com, { push: false });
    else {
      if (!st.com && app.state.com) { app.state.com = null; app.map.setSelectedCommune(null); }
      update();
    }
  } else {
    goFrance({ push: false, fit: first || app.state.dep != null });
  }
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ------------------------------------------------------------------ contrôles

function fillYears(sel) {
  sel.replaceChildren(...app.meta.years.map((y) => el('option', { value: y, text: y })));
}

function buildControls() {
  $('f-group').replaceChildren(...app.meta.groups.map((g) => el('option', { value: g.id, text: g.label })));
  ['f-b0', 'f-b1', 'f-a0', 'f-a1'].forEach((id) => fillYears($(id)));
  syncControls();

  $('f-group').addEventListener('change', (e) => {
    app.state.group = e.target.value;
    if (app.state.metric === 'mp' && !hasPm2(app.state.group)) app.state.metric = 'n';
    update();
  });
  const yearsChanged = (which, idx) => (e) => {
    const r = app.state[which];
    r[idx] = +e.target.value;
    if (r[0] > r[1]) r[idx === 0 ? 1 : 0] = r[idx];
    $('f-preset').value = '';
    update();
  };
  $('f-b0').addEventListener('change', yearsChanged('b', 0));
  $('f-b1').addEventListener('change', yearsChanged('b', 1));
  $('f-a0').addEventListener('change', yearsChanged('a', 0));
  $('f-a1').addEventListener('change', yearsChanged('a', 1));
  $('f-preset').addEventListener('change', (e) => {
    const ys = app.meta.years;
    const last = ys[ys.length - 1];
    const first = ys[0];
    const v = e.target.value;
    if (v === 'last') { app.state.b = [last, last]; app.state.a = [last - 1, last - 1]; }
    if (v === 'covid') { app.state.b = [last, last]; app.state.a = [Math.max(first, 2019), Math.max(first, 2019)]; }
    if (v === '3y') { app.state.b = [Math.max(first, last - 2), last]; app.state.a = [Math.max(first, last - 5), Math.max(first, last - 3)]; }
    if (v === 'all') { app.state.b = [first, last]; app.state.a = [first, first]; }
    update();
  });
  $('f-metric').addEventListener('change', (e) => { app.state.metric = e.target.value; update(); });
  document.querySelectorAll('.filters .seg button').forEach((b) => b.addEventListener('click', () => {
    app.state.mode = b.dataset.mode;
    update();
  }));
  document.querySelectorAll('#step button').forEach((b) => b.addEventListener('click', () => {
    app.state.step = b.dataset.step;
    update();
  }));
  const L = app.state.layers;
  $('l-zones').addEventListener('change', (e) => { L.zones = e.target.checked; update(); });
  $('l-points').addEventListener('change', (e) => { L.points = e.target.checked; update(); });
  $('l-approx').addEventListener('change', (e) => { L.approx = e.target.checked; update(); });
  $('l-color').addEventListener('change', (e) => { L.color = e.target.value; update(); });
  $('l-period').addEventListener('change', (e) => { L.period = e.target.value; update(); });
  $('tx-excluded').addEventListener('change', (e) => { app.state.txExcluded = e.target.checked; renderTransactions(); });
  $('btn-clean').addEventListener('click', openCleanDialog);
  $('btn-info').addEventListener('click', openInfoDialog);
  setupCleanDialog();
  setupSearch();
}

function syncControls() {
  const st = app.state;
  $('f-group').value = st.group;
  $('f-b0').value = st.b[0];
  $('f-b1').value = st.b[1];
  $('f-a0').value = st.a[0];
  $('f-a1').value = st.a[1];
  const mpOpt = $('f-metric').querySelector('option[value="mp"]');
  mpOpt.disabled = !hasPm2(st.group);
  $('f-metric').value = st.metric;
  document.querySelectorAll('.filters .seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === st.mode)));
  const france = !st.dep;
  if (france && st.step === 'm') st.step = 'q';
  document.querySelectorAll('#step button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.step === st.step));
    b.disabled = france && b.dataset.step === 'm';
    b.title = b.disabled ? 'Disponible à l\'échelle d\'un département' : '';
  });
  const custom = rulesCustomized();
  const chip = $('btn-clean');
  chip.classList.toggle('on', st.clean);
  chip.replaceChildren(el('span', { class: 'dot' }), st.clean ? `Écartées${custom ? ' (réglages personnalisés)' : ''}` : 'Conservées (données brutes)');
  $('l-zones-label').textContent = france ? 'Départements' : 'Communes';
  for (const id of ['l-points', 'l-approx', 'l-color', 'l-period']) $(id).disabled = france;
  $('l-points').closest('label').title = france ? 'Sélectionnez un département pour afficher les transactions' : '';
}

// ------------------------------------------------------------------ navigation

function goFrance({ push = true, fit = true } = {}) {
  app.loadToken++;
  app.state.dep = null;
  app.state.com = null;
  app.D = null;
  app.depGeo = null;
  app.R = null;
  app.map.setCommunes(null);
  app.map.setPoints(null);
  app.map.setCurrentDep(null);
  app.map.closePopup();
  setStatus('');
  if (fit) app.map.fit(FRANCE_BBOX, { padding: 20 });
  update(push);
}

async function selectDep(code, { fit = true, push = true } = {}) {
  const token = ++app.loadToken;
  app.state.dep = code;
  app.state.com = null;
  app.map.closePopup();
  $('panel').classList.add('loading');
  setStatus(`Chargement de ${depName(code)}…`);
  const depMeta = app.meta.deps.find((d) => d.code === code);
  if (fit && depMeta?.bbox) app.map.fit(depMeta.bbox);
  try {
    const [D, geo] = await Promise.all([
      loadDep(code, app.meta.years, (done, tot) => token === app.loadToken && setStatus(`Chargement de ${depName(code)}… ${done}/${tot} années`)),
      getJSON(`data/dep/${code}/communes.geojson`),
    ]);
    if (token !== app.loadToken) return;
    app.D = D;
    app.D.comIndex = new Map(D.index.communes.map((c, i) => [c[0], i]));
    app.depGeo = geo;
    app.R = null;
    app.map.setCommunes(geo);
    app.map.setCurrentDep(code);
    setStatus('');
  } catch (e) {
    if (token !== app.loadToken) return;
    setStatus(`Erreur de chargement : ${e.message}`);
    return;
  } finally {
    if (token === app.loadToken) $('panel').classList.remove('loading');
  }
  update(push);
}

async function selectCommune(code, { push = true } = {}) {
  const dep = code.startsWith('97') ? code.slice(0, 3) : code.slice(0, 2);
  if (app.state.dep !== dep || !app.D) await selectDep(dep, { fit: false, push: false });
  if (!app.D || !app.D.comIndex.has(code)) return;
  app.state.com = code;
  app.map.setSelectedCommune(code);
  const bb = app.map.featureBBox('communes', code);
  if (bb) app.map.fit(bb, { maxZoom: 14 });
  update(push);
}

// ------------------------------------------------------------------ calculs

function ensureReasons() {
  const D = app.D;
  const key = JSON.stringify([app.state.rules, app.state.trim]);
  if (app.R && app.rKey === key) return;
  app.R = S.computeReasons(D, app.state.rules, app.state.trim);
  app.rKey = key;
}

function computeFrance() {
  const st = app.state;
  const flavor = st.clean ? 'clean' : 'raw';
  const zones = new Map();
  for (const d of app.meta.deps) {
    zones.set(d.code, {
      name: `${d.nom} (${d.code})`,
      B: S.preStats(app.F, d.code, flavor, st.group, st.b),
      A: S.preStats(app.F, d.code, flavor, st.group, st.a),
    });
  }
  const step = st.step === 'm' ? 'q' : st.step;
  const series = S.preSeries(app.F, 'FR', flavor, st.group, step);
  const pmGroups = (SERIES_CATS[st.group] || [groupOf(st.group).cats]).map((cats) => {
    const gid = cats.length === 1 ? { 1: 'maisons', 2: 'appartements', 3: 'locaux', 4: 'dependances', 5: 'terrains', 6: 'multiples' }[cats[0]] : st.group;
    return { cats, gid };
  }).filter((x) => S.pmCatsOf(x.cats).length);
  const pmSeries = pmGroups.map(({ cats, gid }) => ({
    cats,
    values: S.preSeries(app.F, 'FR', flavor, gid, step)?.mp || [],
  }));
  const yearly = S.preSeries(app.F, 'FR', flavor, st.group, 'y');
  const zFR = app.F.zones.FR[flavor][st.group];
  return {
    level: 'france',
    title: 'France entière',
    zones,
    B: S.preStats(app.F, 'FR', flavor, st.group, st.b),
    A: S.preStats(app.F, 'FR', flavor, st.group, st.a),
    yearly: { n: yearly.n, v: yearly.v, mv: zFR.y.mv, mp: zFR.y.mp },
    series: { step, n: series.n, v: series.v, pm: pmSeries },
  };
}

function computeDep() {
  const st = app.state;
  const D = app.D;
  ensureReasons();
  const cats = groupOf(st.group).cats;
  const catLk = S.lookup(cats);
  const pmLk = S.lookup(S.pmCatsOf(cats));
  const keep = S.keepMask(D, app.R, st.clean, catLk);
  const rB = rowRange(D, st.b);
  const rA = rowRange(D, st.a);
  const ncom = D.index.communes.length;
  const comIdx = st.com ? D.comIndex.get(st.com) ?? -1 : -1;
  const cB = S.communeStats(D, keep, pmLk, rB, ncom);
  const cA = S.communeStats(D, keep, pmLk, rA, ncom);
  const zones = new Map();
  D.index.communes.forEach(([code, nom], i) => {
    if (cB[i].n || cA[i].n || app.map.ids.communes.has(code)) zones.set(code, { name: nom, B: cB[i], A: cA[i] });
  });
  const ny = app.meta.years.length;
  const seriesCats = (SERIES_CATS[st.group] || [cats]).map((c) => S.pmCatsOf(c)).filter((c) => c.length);
  const ts = S.timeSeries(D, keep, st.step, ny, comIdx, seriesCats);
  const tsY = S.timeSeries(D, keep, 'y', ny, comIdx, [S.pmCatsOf(cats)]);
  const B = S.zoneStats(D, keep, pmLk, rB, comIdx);
  const A = S.zoneStats(D, keep, pmLk, rA, comIdx);
  // médianes annuelles pour les sparklines (prix médian global)
  const yMv = app.meta.years.map((y) => {
    const s = S.zoneStats(D, keep, pmLk, rowRange(D, [y, y]), comIdx);
    return s.n >= app.meta.minCount ? s.mv : NaN;
  });
  // motifs d'exclusion (période analysée, périmètre, type de bien)
  const reasons = new Array(S.REASONS.length).fill(0);
  let considered = 0;
  for (let i = rB[0]; i < rB[1]; i++) {
    if (!catLk[D.k[i]] || (comIdx >= 0 && D.c[i] !== comIdx)) continue;
    considered++;
    reasons[app.R[i]]++;
  }
  return {
    level: st.com ? 'commune' : 'dep',
    title: st.com ? D.index.communes[comIdx]?.[1] : `${D.index.nom} (${D.dep})`,
    zones,
    keep,
    pmLk,
    catLk,
    rB,
    rA,
    comIdx,
    B,
    A,
    yearly: { n: tsY.n, v: tsY.v, mv: yMv, mp: tsY.mp[0] || [] },
    series: { step: st.step, n: ts.n, v: ts.v, pm: seriesCats.map((c, j) => ({ cats: c, values: ts.mp[j], counts: ts.np[j] })) },
    reasons,
    considered,
  };
}

// ------------------------------------------------------------------ rendu

function update(push = false) {
  syncControls();
  writeHash(push);
  if (!app.meta) return;
  app.view = app.state.dep && app.D ? computeDep() : app.state.dep ? null : computeFrance();
  if (!app.view) return;
  renderCrumbs();
  renderMap();
  renderPanel();
}

function renderCrumbs() {
  const c = $('crumbs');
  c.replaceChildren();
  const st = app.state;
  const link = (label, fn) => el('a', { href: '#', onclick: (e) => { e.preventDefault(); fn(); } }, label);
  if (!st.dep) {
    c.append(el('span', { class: 'current', text: 'France' }));
    return;
  }
  c.append(link('France', () => goFrance()), el('span', { class: 'sep', text: '›' }));
  if (!st.com) c.append(el('span', { class: 'current', text: depName(st.dep) }));
  else {
    c.append(link(depName(st.dep), () => {
      app.state.com = null;
      app.map.setSelectedCommune(null);
      const bb = app.meta.deps.find((d) => d.code === st.dep)?.bbox;
      if (bb) app.map.fit(bb);
      update(true);
    }), el('span', { class: 'sep', text: '›' }), el('span', { class: 'current', text: app.view.title }));
  }
}

function zoneLabelUnit() {
  return app.state.mode === 'delta' ? 'Évolution' : METRICS[app.state.metric].short;
}

function renderMap() {
  const st = app.state;
  const V = app.view;
  const src = V.level === 'france' ? 'deps' : 'communes';
  const vals = new Map();
  for (const [code, z] of V.zones) vals.set(code, zoneDisplayValue(z.B, z.A, st.metric, st.mode));
  const cls = classify([...vals.values()], st.mode, SEQ);
  const colors = new Map();
  let naCount = 0;
  for (const [code, v] of vals) {
    if (!Number.isFinite(v)) naCount++;
    colors.set(code, Number.isFinite(v) ? cls.colorOf(v) : NA_FILL);
  }
  cls.naCount = naCount;
  if (src === 'deps') {
    for (const f of app.depsGeo.features) if (!f.properties.dvf) colors.set(f.properties.code, NODATA_FILL);
    app.map.setColors('deps', st.layers.zones ? colors : new Map());
    app.map.setColors('communes', new Map());
  } else {
    app.map.setColors('deps', new Map());
    app.map.setColors('communes', st.layers.zones ? colors : new Map());
  }
  const showPoints = V.level !== 'france' && st.layers.points;
  app.map.setFillOpacity('communes', showPoints ? 0.35 : 0.78);
  app.map.setVisible('points', showPoints);
  let pointLegend = null;
  if (showPoints) pointLegend = renderPoints();
  else app.map.setPoints(null);
  renderLegend(cls, pointLegend);
}

function renderPoints() {
  const st = app.state;
  const V = app.view;
  const D = app.D;
  const range = st.layers.period === 'a' ? V.rA : V.rB;
  const byPm2 = st.layers.color === 'pm2';
  const idx = [];
  const vals = [];
  for (let i = range[0]; i < range[1]; i++) {
    if (!V.keep[i]) continue;
    const g = D.g[i];
    if (g === 0 || (g === 1 && !st.layers.approx)) continue;
    idx.push(i);
    const v = byPm2 ? (V.pmLk[D.k[i]] ? D.pm2[i] : NaN) : D.v[i];
    vals.push(v);
  }
  const cls = classify(vals, 'value', HEAT);
  const stride = Math.ceil(idx.length / MAX_POINTS);
  const features = [];
  for (let j = 0; j < idx.length; j += stride) {
    const i = idx[j];
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [D.x[i], D.y[i]] },
      properties: { i, col: Number.isFinite(vals[j]) ? cls.colorOf(vals[j]) : NO_PM2_POINT },
    });
  }
  app.map.setPoints({ type: 'FeatureCollection', features });
  const approxN = (() => {
    let n = 0;
    for (let i = range[0]; i < range[1]; i++) if (V.keep[i] && D.g[i] === 1) n++;
    return n;
  })();
  return { cls, n: idx.length, shown: features.length, byPm2, approxN, hasNoPm2: vals.some((v) => !Number.isFinite(v)) };
}

function legendRows(cls, fmt, opts = {}) {
  const rows = [];
  const { breaks, colors } = cls;
  if (!colors.length) return rows;
  for (let i = 0; i < colors.length; i++) {
    let label;
    if (breaks.length === 0) label = 'toutes valeurs';
    else if (i === 0) label = `< ${fmt(breaks[0])}`;
    else if (i === colors.length - 1) label = `≥ ${fmt(breaks[breaks.length - 1])}`;
    else label = `${fmt(breaks[i - 1])} – ${fmt(breaks[i])}`;
    if (cls.delta && i === Math.floor(colors.length / 2)) label = `stable (${fmt(breaks[i - 1])} à ${fmt(breaks[i])})`;
    rows.push(el('div', { class: 'legend-row' }, el('span', { class: `legend-swatch${opts.dot ? ' dot' : ''}`, style: `background:${colors[i]}` }), label));
  }
  return rows;
}

function renderLegend(cls, pts) {
  const st = app.state;
  const lg = $('legend');
  lg.replaceChildren();
  if (st.layers.zones) {
    const m = METRICS[st.metric];
    const title = st.mode === 'delta'
      ? `${m.short} : évolution ${yearsLabel(st.a)} → ${yearsLabel(st.b)}${perYearCompare(st.metric) ? ' (moyennes annuelles)' : ''}`
      : `${m.short} (${yearsLabel(st.b)})`;
    const fmt = st.mode === 'delta' ? fmtPct : st.metric === 'mp' ? (v) => fmtPm2(v).replace(' €/m²', '') : st.metric === 'n' ? fmtInt : (v) => fmtCompact(v);
    const block = el('div', { class: 'legend-block' }, el('div', { class: 'legend-title', text: title }), legendRows(cls, fmt));
    if (cls.naCount) block.append(el('div', { class: 'legend-row' }, el('span', { class: 'legend-swatch', style: `background:${NA_FILL}` }), st.metric === 'n' && st.mode === 'value' ? 'Aucune transaction' : `Effectif insuffisant (< ${app.meta.minCount})`));
    if (app.view.level === 'france') block.append(el('div', { class: 'legend-row' }, el('span', { class: 'legend-swatch', style: `background:${NODATA_FILL};border:1px solid #ccc` }), 'Hors DVF (Alsace-Moselle, Mayotte)'));
    lg.append(block);
  }
  if (pts) {
    const title = `Transactions ${yearsLabel(st.layers.period === 'a' ? st.a : st.b)} : ${pts.byPm2 ? 'prix au m²' : 'valeur foncière'}`;
    const fmt = pts.byPm2 ? (v) => fmtPm2(v).replace(' €/m²', '') : (v) => fmtCompact(v);
    const block = el('div', { class: 'legend-block' }, el('div', { class: 'legend-title', text: title }), legendRows(pts.cls, fmt, { dot: true }));
    if (pts.byPm2 && pts.hasNoPm2) block.append(el('div', { class: 'legend-row' }, el('span', { class: 'legend-swatch dot', style: `background:${NO_PM2_POINT}` }), 'sans prix au m² (terrain, dépendance…)'));
    block.append(el('div', { class: 'legend-row muted', text: `${pts.shown < pts.n ? `échantillon de ${fmtInt(pts.shown)} sur ` : ''}${fmtInt(pts.n)} points${pts.approxN && !st.layers.approx ? ` · ${fmtInt(pts.approxN)} non placés précisément (masqués)` : ''}` }));
    lg.append(block);
  }
}

function zoneTooltip(src, code, evt) {
  const V = app.view;
  if (!V) return;
  const st = app.state;
  if (src === 'deps' && V.level !== 'france') {
    const f = app.depsGeo.features.find((x) => x.properties.code === code);
    if (code !== st.dep) showTooltip(evt, `${f?.properties.nom || code} (${code})`, [{ label: f?.properties.dvf ? 'Cliquer pour afficher' : 'Hors DVF', value: '' }]);
    return;
  }
  const z = V.zones.get(code);
  const f = (src === 'deps' ? app.depsGeo : app.depGeo)?.features.find((x) => x.properties.code === code);
  const name = z?.name || (f ? `${f.properties.nom}` : code);
  if (src === 'deps' && f && !f.properties.dvf) {
    showTooltip(evt, name, [{ label: 'Pas de données DVF', value: '(Livre foncier / Mayotte)' }]);
    return;
  }
  const m = METRICS[st.metric];
  const rows = [
    { label: `${m.short} ${yearsLabel(st.b)}`, value: m.fmt(metricValue(z?.B, st.metric)) },
    { label: `${m.short} ${yearsLabel(st.a)}`, value: m.fmt(metricValue(z?.A, st.metric)) },
    { label: perYearCompare(st.metric) ? 'Évolution (moy. annuelle)' : 'Évolution', value: fmtPct(zoneDisplayValue(z?.B, z?.A, st.metric, 'delta')) },
  ];
  if (st.metric !== 'n') rows.push({ label: `Transactions ${yearsLabel(st.b)}`, value: fmtInt(z?.B?.n) });
  showTooltip(evt, name, rows);
}

function renderPanel() {
  const V = app.view;
  if (!V) return;
  const st = app.state;
  $('scope-title').textContent = V.title;
  $('scope-sub').textContent = `${groupOf(st.group).label} · ${yearsLabel(st.b)} comparé à ${yearsLabel(st.a)}`;
  renderNote();
  renderTiles();
  renderCharts();
  renderZonesTable();
  renderTransactions();
}

function renderNote() {
  const st = app.state;
  const notes = [];
  const inc = (app.meta.incomplete || []).filter((m) => {
    const y = +m.slice(0, 4);
    return (y >= st.b[0] && y <= st.b[1]) || (y >= st.a[0] && y <= st.a[1]);
  });
  if (inc.length) notes.push(`Données source probablement incomplètes pour : ${inc.join(', ')} – les comparaisons impliquant ces mois sont à interpréter avec prudence.`);
  if (app.view.level === 'france' && st.clean && rulesCustomized()) notes.push('Vue France : indicateurs calculés avec les seuils par défaut. Vos réglages personnalisés s\'appliquent à l\'échelle d\'un département.');
  if (app.view.level === 'france') notes.push('Cliquez sur un département pour afficher les transactions sur la carte et des statistiques par commune.');
  if (app.view.level !== 'france' && st.clean && app.view.considered) {
    const ex = app.view.considered - app.view.reasons[0];
    if (ex) notes.push(`${fmtInt(ex)} transaction(s) écartée(s) sur ${fmtInt(app.view.considered)} pour la période analysée (${((100 * ex) / app.view.considered).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %).`);
  }
  const n = $('scope-note');
  n.hidden = !notes.length;
  n.replaceChildren(...notes.flatMap((t, i) => (i ? [el('br'), t] : [t])));
}

function renderTiles() {
  const V = app.view;
  const st = app.state;
  const minN = app.meta.minCount;
  const ys = app.meta.years;
  const inB = (i) => ys[i] >= st.b[0] && ys[i] <= st.b[1];
  const pm2Ok = hasPm2(st.group);
  const defs = [
    { key: 'n', label: 'Transactions', fmt: fmtInt, spark: V.yearly.n },
    { key: 'v', label: 'Montant total', fmt: fmtEurCompact, spark: V.yearly.v },
    { key: 'mv', label: 'Prix médian', fmt: fmtEur, spark: V.yearly.mv },
    { key: 'mp', label: groupOf(st.group).cats.length === 1 && groupOf(st.group).cats[0] === 5 ? 'Prix médian au m² de terrain' : 'Prix médian au m²', fmt: fmtPm2, spark: V.yearly.mp, off: !pm2Ok },
  ];
  const tiles = $('tiles');
  tiles.replaceChildren();
  const w = Math.max(120, Math.floor((tiles.clientWidth || 460) / 2) - 26);
  for (const d of defs) {
    const vb = metricValue(V.B, d.key);
    const va = metricValue(V.A, d.key);
    const delta = periodDelta(vb, va, d.key);
    const perYr = perYearCompare(d.key);
    const t = el('div', { class: 'tile' }, el('span', { class: 'tile-label', text: d.label }));
    if (d.off) {
      t.append(el('span', { class: 'tile-value', text: '—' }), el('span', { class: 'tile-delta', text: 'non pertinent pour ce type de bien' }));
    } else {
      t.append(el('span', { class: 'tile-value', text: d.fmt(vb), title: d.fmt(vb) }));
      const small = (d.key === 'mv' || d.key === 'mp') && V.B && V.B.n < minN;
      t.append(el('span', { class: 'tile-delta' },
        small ? 'effectif insuffisant' : el('strong', { text: `${delta == null ? '—' : `${delta > 0 ? '▲' : delta < 0 ? '▼' : ''} ${fmtPct(delta)}`}` }),
        small ? '' : perYr
          ? ` vs ${yearsLabel(st.a)} en moyenne annuelle (${d.fmt(vb / spanYears(st.b))} contre ${d.fmt(va / spanYears(st.a))} par an)`
          : ` vs ${yearsLabel(st.a)} (${d.fmt(va)})`));
      t.append(sparkline(d.spark.map((x) => (Number.isFinite(x) && x !== null ? x : NaN)), inB, w));
    }
    tiles.append(t);
  }
}

function seriesLabels(step) {
  const ny = app.meta.years.length;
  const y0 = app.meta.years[0];
  const nb = S.bucketCount(step, ny);
  return Array.from({ length: nb }, (_, i) => periodLabel(step, i, y0));
}

function bucketYear(step, i) {
  return app.meta.years[0] + Math.floor(i / (step === 'm' ? 12 : step === 'q' ? 4 : 1));
}

function renderCharts() {
  const V = app.view;
  const st = app.state;
  const step = V.series.step;
  const labels = seriesLabels(step);
  const perYear = step === 'm' ? 12 : step === 'q' ? 4 : 1;
  const yearOf = (i) => String(bucketYear(step, i));
  const cls = labels.map((_, i) => {
    const y = bucketYear(step, i);
    if (y >= st.b[0] && y <= st.b[1]) return 'b';
    if (y >= st.a[0] && y <= st.a[1]) return 'a';
    return '';
  });
  const legend = [
    { label: `Période analysée (${yearsLabel(st.b)})`, color: cssVar('--bar-b') },
    { label: `Comparaison (${yearsLabel(st.a)})`, color: cssVar('--bar-a') },
  ];
  const stepName = { m: 'par mois', q: 'par trimestre', y: 'par année' }[step];
  barChart($('chart-n'), {
    title: `Nombre de transactions ${stepName}`, short: 'Transactions', labels, values: V.series.n.map((x) => x ?? 0), cls,
    fmt: fmtInt, axisFmt: fmtCompact, perYear, yearOf, legend,
  });
  barChart($('chart-v'), {
    title: `Montant total des transactions ${stepName}`, short: 'Montant', labels, values: V.series.v.map((x) => x ?? 0), cls,
    fmt: fmtEurCompact, axisFmt: fmtCompact, perYear, yearOf, legend,
  });
  const bands = [];
  const bandOf = (r, label, fill) => {
    const from = (r[0] - app.meta.years[0]) * perYear;
    const to = (r[1] - app.meta.years[0] + 1) * perYear - 1;
    bands.push({ from, to, label, fill });
  };
  bandOf(st.a, 'comparaison', cssVar('--band-a'));
  bandOf(st.b, 'analysée', cssVar('--band-b'));
  const pmTitle = groupOf(st.group).cats.length === 1 && groupOf(st.group).cats[0] === 5 ? 'Prix médian au m² de terrain' : 'Prix médian au m²';
  lineChart($('chart-p'), {
    title: `${pmTitle} ${stepName}`,
    sub: V.level === 'france' ? null : `Médiane calculée sur au moins 1 transaction ; survolez pour voir l'effectif.`,
    labels,
    series: V.series.pm.map((p, j) => ({
      name: p.cats.length === 1 ? catLabel(p.cats[0]) : groupOf(st.group).label,
      values: p.values.map((x) => (x == null ? NaN : x)),
      counts: p.counts,
      color: cssVar(CAT_COLOR_VAR[p.cats.length === 1 ? p.cats[0] : 0] || '--series-1') || cssVar(`--series-${j + 1}`),
    })),
    fmt: fmtPm2, axisFmt: fmtCompact, perYear, yearOf, bands,
  });

  const distCard = $('card-dist');
  distCard.hidden = V.level === 'france' || !hasPm2(st.group);
  if (!distCard.hidden) {
    const h = S.pm2Histogram(app.D, app.R, st.clean, V.pmLk, V.rB, V.comIdx);
    const cats = S.pmCatsOf(groupOf(st.group).cats);
    const thresholds = [];
    if (cats.length === 1 && st.clean) {
      const r = st.rules.cats[String(cats[0])] || {};
      thresholds.push({ value: r.pmin, label: 'seuil min', side: 'min' }, { value: r.pmax, label: 'seuil max', side: 'max' });
    }
    histogram($('chart-dist'), h, {
      title: `${groupOf(st.group).label} · ${yearsLabel(st.b)}`,
      sub: h ? `${fmtInt(h.total)} transactions avec prix au m²${h.below || h.above ? ` · ${fmtInt(h.below + h.above)} hors de l'axe` : ''}` : null,
      axisCount: fmtCompact,
      axisPrice: (v) => fmtCompact(v < 10 ? +v.toPrecision(2) : roundNice(v)),
      thresholds,
    });
  }
}

// ------------------------------------------------------------------ tableaux

function sortableTable(container, columns, rows, { onRowClick, selected, sortKey }) {
  const state = container._sort || { key: sortKey || columns[1].key, dir: -1 };
  container._sort = state;
  const draw = () => {
    const col = columns.find((c) => c.key === state.key) || columns[1];
    const sorted = [...rows].sort((r1, r2) => {
      const a = r1.sort[col.key];
      const b = r2.sort[col.key];
      const an = a == null || (typeof a === 'number' && !Number.isFinite(a));
      const bn = b == null || (typeof b === 'number' && !Number.isFinite(b));
      if (an && bn) return 0;
      if (an) return 1;
      if (bn) return -1;
      return (typeof a === 'string' ? a.localeCompare(b, 'fr') : a - b) * state.dir;
    });
    const thead = el('thead', {}, el('tr', {}, columns.map((c) => el('th', {
      class: c.left ? 'left' : null,
      'aria-sort': c.key === state.key ? (state.dir > 0 ? 'ascending' : 'descending') : null,
      onclick: () => {
        if (state.key === c.key) state.dir = -state.dir;
        else { state.key = c.key; state.dir = c.left ? 1 : -1; }
        draw();
      },
    }, c.label))));
    const tbody = el('tbody');
    for (const r of sorted) {
      const tr = el('tr', { class: [onRowClick ? 'clickable' : '', r.key === selected ? 'selected' : ''].join(' ').trim() || null });
      if (onRowClick) tr.addEventListener('click', () => onRowClick(r.key));
      for (const c of columns) tr.append(el('td', { class: c.left ? 'left' : null, text: r.cells[c.key] }));
      tbody.append(tr);
    }
    container.replaceChildren(el('table', {}, thead, tbody));
  };
  draw();
}

function renderZonesTable() {
  const V = app.view;
  const st = app.state;
  $('zones-title').textContent = V.level === 'france' ? 'Départements' : 'Communes';
  const m = METRICS;
  const rows = [];
  for (const [code, z] of V.zones) {
    if (!z.B?.n && !z.A?.n) continue;
    const dn = zoneDisplayValue(z.B, z.A, 'n', 'delta');
    const dp = zoneDisplayValue(z.B, z.A, 'mp', 'delta');
    const mp = metricValue(z.B, 'mp');
    rows.push({
      key: code,
      sort: { name: z.name, n: z.B?.n ?? 0, dn, v: z.B?.v ?? 0, mp, dp },
      cells: {
        name: z.name, n: fmtInt(z.B?.n), dn: fmtPct(dn), v: m.v.fmt(z.B?.v), mp: fmtPm2(mp), dp: fmtPct(dp),
      },
    });
  }
  const cols = [
    { key: 'name', label: V.level === 'france' ? 'Département' : 'Commune', left: true },
    { key: 'n', label: `Transactions ${yearsLabel(st.b)}` },
    { key: 'dn', label: perYearCompare('n') ? 'Évol./an' : 'Évol.' },
    { key: 'v', label: 'Montant' },
  ];
  if (hasPm2(st.group)) cols.push({ key: 'mp', label: 'Prix m² méd.' }, { key: 'dp', label: 'Évol.' });
  const container = $('zones-table');
  if (container._level !== V.level) { container._sort = null; container._level = V.level; }
  sortableTable(container, cols, rows, {
    selected: st.com,
    onRowClick: (code) => (V.level === 'france' ? selectDep(code, { push: true }) : selectCommune(code, { push: true })),
  });
}

const TX_PAGE = 200;

async function renderTransactions() {
  const V = app.view;
  const card = $('card-tx');
  card.hidden = !V || V.level === 'france';
  if (card.hidden) return;
  const st = app.state;
  const D = app.D;
  const rows = [];
  for (let i = V.rB[1] - 1; i >= V.rB[0]; i--) {
    if (!V.catLk[D.k[i]] || (V.comIdx >= 0 && D.c[i] !== V.comIdx)) continue;
    const excluded = st.clean && app.R[i] !== 0;
    if (excluded && !st.txExcluded) continue;
    rows.push(i);
  }
  const container = $('tx-table');
  const token = (container._token = (container._token || 0) + 1);
  const limit = container._limitFor === rows.length ? container._limit || TX_PAGE : TX_PAGE;
  container._limitFor = rows.length;
  container._limit = limit;
  const shown = rows.slice(0, limit);
  await ensureAddresses(D, new Set(shown.map((i) => D.years[D.yi[i]])));
  if (token !== container._token) return;
  const tbl = el('table');
  tbl.append(el('thead', {}, el('tr', {},
    ['Date', 'Commune', 'Adresse', 'Type', 'Nature', 'Valeur', 'Surface', 'Prix m²', 'Pièces', 'Terrain', 'Localisation', ...(st.txExcluded ? ['Motif'] : [])]
      .map((h, j) => el('th', { class: j <= 4 ? 'left' : null, text: h })))));
  const tb = el('tbody');
  for (const i of shown) {
    const excluded = st.clean && app.R[i] !== 0;
    const tr = el('tr', { class: `clickable${excluded ? ' excluded' : ''}` },
      el('td', { class: 'left', text: fmtDay(D.d[i]) }),
      el('td', { class: 'left', text: D.index.communes[D.c[i]]?.[1] || '' }),
      el('td', { class: 'addr', text: addressOf(D, i) || '—', title: addressOf(D, i) || '' }),
      el('td', { class: 'left', text: catLabel(D.k[i]) + (D.k[i] === 6 ? ` (${D.nl[i]})` : '') }),
      el('td', { class: 'left', text: app.meta.natures[D.na[i]] || '?' }),
      el('td', { text: fmtEur(D.v[i]) }),
      el('td', { text: fmtM2(D.sb[i]) }),
      el('td', { text: Number.isFinite(D.pm2[i]) ? fmtPm2(D.pm2[i]) : '—' }),
      el('td', { text: D.p[i] ? String(D.p[i]) : '—' }),
      el('td', { text: fmtM2(D.st[i]) }),
      el('td', { class: 'left', text: GEO_LABELS[D.g[i]] }),
      ...(st.txExcluded ? [el('td', { class: 'left reason', text: excluded ? S.REASONS[app.R[i]] : '' })] : []));
    tr.addEventListener('click', () => {
      if (D.g[i] > 0) {
        app.map.map.flyTo({ center: [D.x[i], D.y[i]], zoom: Math.max(app.map.map.getZoom(), 16) });
        showPointsPopup([i], { lng: D.x[i], lat: D.y[i] });
      }
    });
    tb.append(tr);
  }
  tbl.append(tb);
  const parts = [tbl];
  if (!rows.length) parts.splice(0, 1, el('div', { class: 'empty muted small', text: 'Aucune transaction pour cette sélection.' }));
  const info = el('div', { class: 'muted small more' }, `${fmtInt(Math.min(limit, rows.length))} sur ${fmtInt(rows.length)} transactions (${yearsLabel(st.b)}, les plus récentes d'abord). `);
  if (rows.length > limit) {
    info.append(el('button', {
      class: 'btn', type: 'button', text: `Afficher ${fmtInt(Math.min(TX_PAGE, rows.length - limit))} de plus`,
      onclick: () => { container._limit = limit + TX_PAGE; renderTransactions(); },
    }));
  }
  container.replaceChildren(...parts);
  container.after(info);
  container.parentElement.querySelectorAll('.more').forEach((m) => m !== info && m.remove());
}

async function showPointsPopup(indices, lngLat) {
  const D = app.D;
  if (!D) return;
  const uniq = [...new Set(indices)].sort((a, b) => D.d[b] - D.d[a]);
  const shown = uniq.slice(0, 40);
  await ensureAddresses(D, new Set(shown.map((i) => D.years[D.yi[i]])));
  const list = el('ul', { class: 'popup-list' });
  for (const i of shown) {
    const meta = [fmtDay(D.d[i]), app.meta.natures[D.na[i]]];
    if (D.sb[i] > 0) meta.push(fmtM2(D.sb[i]));
    if (Number.isFinite(D.pm2[i])) meta.push(fmtPm2(D.pm2[i]));
    if (D.p[i]) meta.push(`${D.p[i]} pièce${D.p[i] > 1 ? 's' : ''}`);
    if (D.st[i] > 0) meta.push(`terrain ${fmtM2(D.st[i])}`);
    const excluded = app.state.clean && app.R[i] !== 0;
    list.append(el('li', {},
      el('div', {}, el('span', { class: 'popup-value', text: fmtEur(D.v[i]) }), ' · ', catLabel(D.k[i]) + (D.k[i] === 6 ? ` (${D.nl[i]} biens)` : ''),
        excluded ? [' ', el('span', { class: 'tag warn', text: S.REASONS[app.R[i]] })] : null),
      el('div', { class: 'popup-meta', text: meta.join(' · ') }),
      el('div', { class: 'popup-meta', text: `${addressOf(D, i) || 'adresse inconnue'} – ${D.index.communes[D.c[i]]?.[1] || ''}` }),
      el('div', {}, el('span', { class: 'tag', text: `localisée : ${GEO_LABELS[D.g[i]]}` }))));
  }
  const head = el('div', { class: 'popup-head', text: uniq.length > 1 ? `${uniq.length} transactions à cet endroit` : 'Transaction' });
  const node = el('div', {}, head, list);
  if (uniq.length > shown.length) node.append(el('div', { class: 'popup-meta', text: `… et ${uniq.length - shown.length} autres` }));
  app.map.popup(lngLat, node);
}

// ------------------------------------------------------------------ dialogue « valeurs improbables »

const RULE_FIELDS = [
  ['vmin', 'Valeur min (€)'], ['vmax', 'Valeur max (€)'],
  ['pmin', 'Prix m² min'], ['pmax', 'Prix m² max'],
  ['smin', 'Surface min'], ['smax', 'Surface max'],
];
const RULE_APPLIES = { pmin: [1, 2, 3, 5], pmax: [1, 2, 3, 5], smin: [1, 2, 3], smax: [1, 2, 3] };

function setupCleanDialog() {
  const nat = $('c-natures');
  nat.replaceChildren(...app.meta.natures.map((n, i) => el('label', {}, el('input', { type: 'checkbox', value: i, name: 'nat' }), n)));
  const tbl = $('c-rules');
  tbl.replaceChildren(
    el('thead', {}, el('tr', {}, el('th', { class: 'left', text: 'Type' }), RULE_FIELDS.map(([, l]) => el('th', { text: l })))),
    el('tbody', {}, Object.keys(app.meta.categories).map((c) => el('tr', {},
      el('td', { class: 'left', text: app.meta.categories[c] }),
      RULE_FIELDS.map(([f]) => el('td', {}, el('input', {
        type: 'number', min: 0, step: 'any', 'data-cat': c, 'data-field': f,
        disabled: RULE_APPLIES[f] && !RULE_APPLIES[f].includes(+c) ? true : null,
        'aria-label': `${app.meta.categories[c]} – ${RULE_FIELDS.find((x) => x[0] === f)[1]}`,
      })))))),
  );
  $('c-reset').addEventListener('click', () => fillCleanDialog(app.meta.rules, 0, true));
  $('dlg-clean').addEventListener('close', () => {
    if ($('dlg-clean').returnValue !== 'apply') return;
    const rules = { natures: [...nat.querySelectorAll('input:checked')].map((x) => +x.value), cats: {} };
    for (const c of Object.keys(app.meta.categories)) {
      rules.cats[c] = {};
      for (const [f] of RULE_FIELDS) {
        const inp = tbl.querySelector(`input[data-cat="${c}"][data-field="${f}"]`);
        rules.cats[c][f] = inp.disabled || inp.value === '' ? null : +inp.value;
      }
    }
    app.state.rules = rules;
    app.state.clean = $('c-on').checked;
    app.state.trim = +$('c-trim').value;
    update();
  });
}

function fillCleanDialog(rules, trim, on) {
  $('c-on').checked = on;
  $('c-trim').value = String(trim);
  $('c-natures').querySelectorAll('input').forEach((x) => { x.checked = rules.natures.includes(+x.value); });
  $('c-rules').querySelectorAll('input').forEach((inp) => {
    const v = rules.cats[inp.dataset.cat]?.[inp.dataset.field];
    inp.value = v == null || inp.disabled ? '' : v;
  });
}

function openCleanDialog() {
  fillCleanDialog(app.state.rules, app.state.trim, app.state.clean);
  const sum = $('c-summary');
  sum.replaceChildren();
  const V = app.view;
  if (V && V.level !== 'france' && V.considered) {
    const items = S.REASONS.map((r, i) => [r, V.reasons[i]]).filter(([r, n]) => r && n);
    sum.append(el('div', { class: 'muted', text: `Avec les réglages actuels, sur ${fmtInt(V.considered)} transactions (${groupOf(app.state.group).label.toLowerCase()}, ${yearsLabel(app.state.b)}, ${V.title}) :` }));
    if (!items.length) sum.append(el('div', { text: 'aucune n\'est écartée.' }));
    for (const [r, n] of items) sum.append(el('div', { text: `${r} : ${fmtInt(n)}` }));
  }
  $('dlg-clean').showModal();
}

// ------------------------------------------------------------------ à propos

function openInfoDialog() {
  const m = app.meta;
  const tot = Object.values(m.geo).reduce((a, b) => a + b, 0);
  const pct = (k) => `${((100 * (m.geo[k] || 0)) / Math.max(tot, 1)).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
  const body = $('info-body');
  body.replaceChildren(
    el('p', {}, `Données « Demandes de valeurs foncières » (DVF, DGFiP) de ${m.years[0]} à ${m.years[m.years.length - 1]}, soit ${fmtInt(tot)} mutations. Générées le ${new Date(m.generated).toLocaleString('fr-FR')}.`),
    el('h3', { text: 'Mutations' }),
    el('p', {}, 'Les lignes DVF (une par lot, parcelle et nature de culture) sont regroupées en mutations (date, nature, valeur foncière, département). Locaux et surfaces de terrain sont dédoublonnés. Une mutation est classée « Maison » ou « Appartement » si elle ne porte que sur un seul logement (dépendances éventuelles comprises), « Local d\'activité » si elle ne contient que des locaux, « Terrain » sans aucun local, « Biens multiples » sinon. Le prix au m² rapporte la valeur foncière à la surface réelle bâtie (à la surface de terrain pour les terrains).'),
    el('h3', { text: 'Localisation' }),
    el('p', {}, `Chaque mutation est placée au centre de sa parcelle cadastrale principale (géocodeur IGN Géoplateforme) : ${pct('parcelle')} ; à défaut à son adresse (BAN) : ${pct('adresse')} ; sinon au centre de sa commune : ${pct('commune')}. Ces dernières sont masquées par défaut sur la carte mais comptées dans toutes les statistiques. Les communes fusionnées depuis ${m.years[0]} sont rattachées à leur commune actuelle.`),
    el('h3', { text: 'Valeurs improbables' }),
    el('p', {}, 'Sont écartées par défaut : les échanges et expropriations, et pour chaque type de bien les valeurs, prix au m² et surfaces hors des seuils réglables (bouton « Valeurs improbables »). Les médianes nécessitent au moins ' + m.minCount + ' transactions.'),
    el('h3', { text: 'Limites' }),
    el('p', {}, 'DVF ne couvre pas l\'Alsace-Moselle (Livre foncier) ni Mayotte. ' + ((m.incomplete || []).length ? `Mois probablement incomplets dans les fichiers fournis : ${m.incomplete.join(', ')}.` : '')),
  );
  $('dlg-info').showModal();
}

// ------------------------------------------------------------------ recherche

function normalize(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-']/g, ' ');
}

function setupSearch() {
  const input = $('search');
  const list = $('search-results');
  let items = [];
  let active = -1;
  const load = async () => {
    if (app.searchIndex) return;
    const raw = await getJSON('data/communes.json');
    app.searchIndex = raw.map(([code, nom, dep]) => ({ code, nom, dep, key: normalize(nom) }));
  };
  const choose = (it) => {
    list.hidden = true;
    input.value = '';
    input.blur();
    if (it.type === 'dep') selectDep(it.code, { push: true });
    else selectCommune(it.code, { push: true });
  };
  const render = () => {
    list.replaceChildren(...items.map((it, i) => el('li', {
      role: 'option', 'aria-selected': String(i === active),
      onmousedown: (e) => { e.preventDefault(); choose(it); },
    }, el('span', { text: it.nom }), el('span', { class: 'dep', text: it.type === 'dep' ? `département ${it.code}` : `${depName(it.dep)} (${it.code})` }))));
    list.hidden = !items.length;
  };
  input.addEventListener('focus', load);
  input.addEventListener('input', async () => {
    await load();
    const q = normalize(input.value.trim());
    active = -1;
    if (q.length < 2) { items = []; render(); return; }
    const deps = app.meta.deps.filter((d) => normalize(d.nom).startsWith(q) || d.code.toLowerCase() === q)
      .map((d) => ({ type: 'dep', code: d.code, nom: d.nom }));
    const starts = [];
    const contains = [];
    for (const c of app.searchIndex) {
      if (c.key.startsWith(q) || c.code === q) starts.push(c);
      else if (c.key.includes(q)) contains.push(c);
      if (starts.length > 30) break;
    }
    starts.sort((a, b) => a.key.length - b.key.length);
    items = [...deps, ...starts, ...contains].slice(0, 12).map((c) => (c.type ? c : { type: 'com', ...c }));
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); render(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    if (e.key === 'Enter' && items.length) { choose(items[Math.max(0, active)]); e.preventDefault(); }
    if (e.key === 'Escape') { list.hidden = true; }
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
}

init();
