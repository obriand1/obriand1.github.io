// Chargement des données statiques (voir scripts/export.py pour le format)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch tolérant aux coupures : un hébergement mutualisé (o2switch) peut répondre
// 429/5xx sous charge ; on réessaie avec backoff avant d'abandonner.
async function fetchResilient(url, tries = 5) {
  let delay = 1000;
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(url);
    } catch (e) {
      if (attempt >= tries - 1) throw e;
      await sleep(delay);
      delay = Math.min(delay * 2, 8000);
      continue;
    }
    if ((r.status === 429 || r.status >= 500) && attempt < tries - 1) {
      try { r.body?.cancel(); } catch { /* corps déjà fermé */ }
      await sleep(delay);
      delay = Math.min(delay * 2, 8000);
      continue;
    }
    return r;
  }
}

const jsonCache = new Map();

export async function getJSON(url) {
  if (!jsonCache.has(url)) {
    jsonCache.set(url, fetchResilient(url).then((r) => {
      if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
      return r.json();
    }).catch((e) => { jsonCache.delete(url); throw e; }));
  }
  return jsonCache.get(url);
}

const TYPES = { f4: Float32Array, u4: Uint32Array, u2: Uint16Array, u1: Uint8Array };

export function parseBin(buf) {
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'DVF1') throw new Error('Format de fichier inattendu');
  const hlen = new DataView(buf).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hlen)));
  const start = 8 + hlen + ((4 - ((8 + hlen) % 4)) % 4);
  const cols = {};
  for (const [name, type, off] of header.cols) cols[name] = new TYPES[type](buf, start + off, header.n);
  return { n: header.n, cols, header };
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// Table jour (depuis le 01/01/2000) -> mois (0-11) et année
function dayTables(maxDay) {
  const month = new Uint8Array(maxDay + 1);
  const year = new Uint16Array(maxDay + 1);
  const epoch = Date.UTC(2000, 0, 1);
  for (let y = 2000, m = 0; ; m++) {
    if (m === 12) { m = 0; y++; }
    const s = Math.round((Date.UTC(y, m, 1) - epoch) / 86400000);
    if (s > maxDay) break;
    const e = Math.min(maxDay + 1, Math.round((Date.UTC(y, m + 1, 1) - epoch) / 86400000));
    month.fill(m, s, e);
    year.fill(y, s, e);
  }
  return { month, year };
}

const COLS = {
  x: Float32Array, y: Float32Array, v: Float32Array, sb: Float32Array, st: Float32Array, a: Uint32Array,
  d: Uint16Array, c: Uint16Array, k: Uint8Array, na: Uint8Array, p: Uint8Array, nl: Uint8Array, nd: Uint8Array, g: Uint8Array,
};

/**
 * Charge toutes les années d'un département et les concatène (lignes triées par date).
 * Retourne { dep, index, n, years, yi, mi, pm2, rowsByYear, ...colonnes }.
 */
export async function loadDep(dep, years, onProgress) {
  const base = `data/dep/${dep}`;
  const index = await getJSON(`${base}/index.json`);
  const avail = years.filter((y) => index.years[y] > 0);
  let done = 0;
  const parts = await pool(avail, 4, async (y) => {
    const r = await fetchResilient(`${base}/${y}.bin`);
    if (!r.ok) throw new Error(`${base}/${y}.bin : HTTP ${r.status}`);
    const p = parseBin(await r.arrayBuffer());
    onProgress?.(++done, avail.length);
    return { year: y, ...p };
  });
  const n = parts.reduce((s, p) => s + p.n, 0);
  const D = { dep, index, n, years, addr: new Map() };
  for (const [name, T] of Object.entries(COLS)) D[name] = new T(n);
  D.yi = new Uint8Array(n);       // indice d'année (dans meta.years)
  D.mi = new Int16Array(n);       // indice de mois global
  D.pm2 = new Float32Array(n);
  D.rowsByYear = new Map();       // année -> [début, fin)
  let off = 0;
  let maxDay = 0;
  for (const p of parts) {
    for (const name of Object.keys(COLS)) D[name].set(p.cols[name], off);
    D.yi.fill(years.indexOf(p.year), off, off + p.n);
    D.rowsByYear.set(p.year, [off, off + p.n]);
    for (let i = 0; i < p.n; i++) if (p.cols.d[i] > maxDay) maxDay = p.cols.d[i];
    off += p.n;
  }
  const t = dayTables(maxDay);
  const y0 = years[0];
  for (let i = 0; i < n; i++) {
    const d = D.d[i];
    D.mi[i] = (t.year[d] - y0) * 12 + t.month[d];
    const k = D.k[i];
    let pm2 = NaN;
    if ((k === 1 || k === 2 || k === 3) && D.sb[i] > 0) pm2 = D.v[i] / D.sb[i];
    else if (k === 5 && D.st[i] > 0) pm2 = D.v[i] / D.st[i];
    D.pm2[i] = pm2;
  }
  return D;
}

/** Plage de lignes [début, fin) couvrant les années r = [a, b]. */
export function rowRange(D, r) {
  let s = Infinity;
  let e = -Infinity;
  for (let y = r[0]; y <= r[1]; y++) {
    const rr = D.rowsByYear.get(y);
    if (!rr) continue;
    s = Math.min(s, rr[0]);
    e = Math.max(e, rr[1]);
  }
  return s === Infinity ? [0, 0] : [s, e];
}

/** Charge les adresses des années demandées (à la demande, pour les infobulles et tableaux). */
export async function ensureAddresses(D, yearsNeeded) {
  await Promise.all([...yearsNeeded].map(async (y) => {
    if (D.addr.has(y)) return;
    try {
      D.addr.set(y, await getJSON(`data/dep/${D.dep}/${y}.adr.json`));
    } catch {
      D.addr.set(y, []);
    }
  }));
}

export function addressOf(D, i) {
  const list = D.addr.get(D.years[D.yi[i]]);
  return list ? list[D.a[i]] || '' : null;
}
