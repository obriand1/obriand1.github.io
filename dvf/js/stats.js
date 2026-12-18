// Filtrage des valeurs improbables et agrégations (vue département / commune)

export const REASONS = [
  '',
  'Nature de mutation exclue',
  'Valeur foncière hors bornes',
  'Prix au m² hors bornes',
  'Surface bâtie hors bornes',
  'Prix au m² extrême (percentile)',
];

/** Catégories servant au prix au m² d'un regroupement (pas de mélange bâti / terrain). */
export function pmCatsOf(cats) {
  return cats.length > 1 ? cats.filter((c) => c <= 3) : cats.filter((c) => c <= 3 || c === 5);
}

export function lookup(cats) {
  const m = new Uint8Array(8);
  for (const c of cats) m[c] = 1;
  return m;
}

function quantileSorted(a, q) {
  if (!a.length) return NaN;
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

export function median(buf, len) {
  if (!len) return NaN;
  const s = buf.subarray(0, len).sort();
  const h = len >> 1;
  return len % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/** Motif d'exclusion de chaque transaction (0 = conservée) selon les règles. */
export function computeReasons(D, rules, trimPct) {
  const n = D.n;
  const R = new Uint8Array(n);
  const nat = new Uint8Array(16);
  for (const x of rules.natures) nat[x] = 1;
  const cr = [];
  for (let c = 0; c <= 7; c++) cr[c] = rules.cats[String(c)] || {};
  const { v, pm2, sb, k, na } = D;
  for (let i = 0; i < n; i++) {
    if (!nat[na[i]]) { R[i] = 1; continue; }
    const r = cr[k[i]];
    const vi = v[i];
    if ((r.vmin != null && vi < r.vmin) || (r.vmax != null && vi > r.vmax)) { R[i] = 2; continue; }
    const p = pm2[i];
    if (p === p && ((r.pmin != null && p < r.pmin) || (r.pmax != null && p > r.pmax))) { R[i] = 3; continue; }
    const s = sb[i];
    if ((r.smin != null && s < r.smin) || (r.smax != null && s > r.smax)) { R[i] = 4; continue; }
  }
  if (trimPct > 0) {
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      if (R[i] || pm2[i] !== pm2[i]) continue;
      const key = k[i] * 256 + D.yi[i];
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(pm2[i]);
    }
    const bounds = new Map();
    for (const [key, vals] of groups) {
      const a = Float64Array.from(vals).sort();
      bounds.set(key, [quantileSorted(a, trimPct / 100), quantileSorted(a, 1 - trimPct / 100)]);
    }
    for (let i = 0; i < n; i++) {
      if (R[i] || pm2[i] !== pm2[i]) continue;
      const b = bounds.get(k[i] * 256 + D.yi[i]);
      if (pm2[i] < b[0] || pm2[i] > b[1]) R[i] = 5;
    }
  }
  return R;
}

/** Masque des transactions retenues : regroupement de catégories + (option) exclusion des improbables. */
export function keepMask(D, R, clean, catLk) {
  const keep = new Uint8Array(D.n);
  for (let i = 0; i < D.n; i++) keep[i] = catLk[D.k[i]] && (!clean || R[i] === 0) ? 1 : 0;
  return keep;
}

let scratchV = new Float64Array(0);
let scratchP = new Float64Array(0);
function scratch(n) {
  if (scratchV.length < n) {
    scratchV = new Float64Array(n);
    scratchP = new Float64Array(n);
  }
}

/** Indicateurs d'une zone (commune = indice ou -1 pour tout le département) sur une plage de lignes. */
export function zoneStats(D, keep, pmLk, range, commune = -1) {
  const [s, e] = range;
  scratch(e - s);
  let n = 0;
  let v = 0;
  let np = 0;
  for (let i = s; i < e; i++) {
    if (!keep[i] || (commune >= 0 && D.c[i] !== commune)) continue;
    const vi = D.v[i];
    scratchV[n++] = vi;
    v += vi;
    const p = D.pm2[i];
    if (pmLk[D.k[i]] && p === p) scratchP[np++] = p;
  }
  return { n, v, mv: median(scratchV, n), mp: median(scratchP, np), np };
}

/** Indicateurs par commune (tri par dénombrement pour des médianes exactes). */
export function communeStats(D, keep, pmLk, range, ncom) {
  const [s, e] = range;
  const cnt = new Uint32Array(ncom);
  const cntP = new Uint32Array(ncom);
  const sum = new Float64Array(ncom);
  for (let i = s; i < e; i++) {
    if (!keep[i]) continue;
    const c = D.c[i];
    cnt[c]++;
    sum[c] += D.v[i];
    if (pmLk[D.k[i]] && D.pm2[i] === D.pm2[i]) cntP[c]++;
  }
  const off = new Uint32Array(ncom + 1);
  const offP = new Uint32Array(ncom + 1);
  for (let c = 0; c < ncom; c++) {
    off[c + 1] = off[c] + cnt[c];
    offP[c + 1] = offP[c] + cntP[c];
  }
  const bufV = new Float64Array(off[ncom]);
  const bufP = new Float64Array(offP[ncom]);
  const posV = off.slice(0, ncom);
  const posP = offP.slice(0, ncom);
  for (let i = s; i < e; i++) {
    if (!keep[i]) continue;
    const c = D.c[i];
    bufV[posV[c]++] = D.v[i];
    if (pmLk[D.k[i]] && D.pm2[i] === D.pm2[i]) bufP[posP[c]++] = D.pm2[i];
  }
  const out = new Array(ncom);
  for (let c = 0; c < ncom; c++) {
    out[c] = {
      n: cnt[c],
      v: sum[c],
      mv: median(bufV.subarray(off[c], off[c + 1]), cnt[c]),
      mp: median(bufP.subarray(offP[c], offP[c + 1]), cntP[c]),
      np: cntP[c],
    };
  }
  return out;
}

export function bucketCount(step, ny) {
  return ny * (step === 'm' ? 12 : step === 'q' ? 4 : 1);
}

/** Séries temporelles : effectifs, montants, médiane du prix au m² par catégorie. */
export function timeSeries(D, keep, step, ny, commune, seriesCats) {
  const nb = bucketCount(step, ny);
  const div = step === 'm' ? 1 : step === 'q' ? 3 : 12;
  const n = new Float64Array(nb);
  const v = new Float64Array(nb);
  const per = seriesCats.map(() => Array.from({ length: nb }, () => []));
  const sIdx = new Int8Array(8).fill(-1);
  seriesCats.forEach((cats, j) => cats.forEach((c) => { sIdx[c] = j; }));
  for (let i = 0; i < D.n; i++) {
    if (!keep[i] || (commune >= 0 && D.c[i] !== commune)) continue;
    const b = (D.mi[i] / div) | 0;
    n[b]++;
    v[b] += D.v[i];
    const j = sIdx[D.k[i]];
    const p = D.pm2[i];
    if (j >= 0 && p === p) per[j][b].push(p);
  }
  const mp = per.map((arr) => arr.map((vals) => (vals.length ? median(Float64Array.from(vals), vals.length) : NaN)));
  const np = per.map((arr) => arr.map((vals) => vals.length));
  return { n: Array.from(n), v: Array.from(v), mp, np };
}

/** Histogramme (échelle log) des prix au m², en distinguant les transactions écartées. */
export function pm2Histogram(D, R, clean, pmLk, range, commune, nbins = 44) {
  const [s, e] = range;
  const vals = [];
  const excl = [];
  for (let i = s; i < e; i++) {
    if (!pmLk[D.k[i]] || (commune >= 0 && D.c[i] !== commune)) continue;
    const p = D.pm2[i];
    if (!(p > 0)) continue;
    vals.push(p);
    excl.push(clean && R[i] !== 0 ? 1 : 0);
  }
  if (vals.length < 5) return null;
  const sorted = Float64Array.from(vals).sort();
  let lo = Math.log10(Math.max(quantileSorted(sorted, 0.005) / 1.6, 0.01));
  let hi = Math.log10(quantileSorted(sorted, 0.995) * 1.6);
  if (hi - lo < 0.5) { lo -= 0.25; hi += 0.25; }
  const w = (hi - lo) / nbins;
  const kept = new Array(nbins).fill(0);
  const ex = new Array(nbins).fill(0);
  let below = 0;
  let above = 0;
  for (let i = 0; i < vals.length; i++) {
    const b = Math.floor((Math.log10(vals[i]) - lo) / w);
    if (b < 0) { below++; continue; }
    if (b >= nbins) { above++; continue; }
    if (excl[i]) ex[b]++; else kept[b]++;
  }
  return { lo, hi, w, kept, excl: ex, below, above, total: vals.length, nExcl: excl.reduce((a, b) => a + b, 0) };
}

// ------------------------------------------------------------------ agrégats pré-calculés (vue France)

export function rangeIndex(i, j, ny) {
  return i * ny - (i * (i - 1)) / 2 + (j - i);
}

/** Indicateurs d'une zone de france.json sur une plage d'années. */
export function preStats(F, zone, flavor, group, r) {
  const z = F.zones[zone]?.[flavor]?.[group];
  if (!z) return null;
  const y0 = F.years[0];
  const ny = F.years.length;
  const i = r[0] - y0;
  const j = r[1] - y0;
  let n = 0;
  let v = 0;
  for (let t = i; t <= j; t++) {
    n += z.y.n[t] || 0;
    v += z.y.v[t] || 0;
  }
  const ri = rangeIndex(i, j, ny);
  return { n, v, mv: z.r?.mv[ri] ?? NaN, mp: z.r?.mp[ri] ?? NaN };
}

export function preSeries(F, zone, flavor, group, step) {
  const z = F.zones[zone]?.[flavor]?.[group];
  if (!z) return null;
  const s = step === 'y' ? z.y : z.q;
  return { n: s.n, v: s.v, mp: s.mp || null };
}
