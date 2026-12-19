import { normalize } from './fuzzy.js';
import { haversine, circleContains } from './geo.js';

// ---------------------------------------------------------------------------
// Catégories de lieux
// ---------------------------------------------------------------------------

export const CATEGORIES = [
  { id: 'commune', label: 'Communes', hint: 'données officielles', color: '#1d4ed8', defaultOn: true },
  { id: 'ville', label: 'Villes et villages', hint: 'OpenStreetMap', color: '#7c3aed', osm: ['city', 'town', 'village'], defaultOn: true },
  { id: 'hameau', label: 'Hameaux', hint: 'OpenStreetMap', color: '#059669', osm: ['hamlet'], defaultOn: true },
  { id: 'quartier', label: 'Quartiers', hint: 'OpenStreetMap', color: '#d97706', osm: ['suburb', 'quarter', 'neighbourhood'], defaultOn: true },
  { id: 'lieudit', label: 'Lieux-dits', hint: 'OpenStreetMap · volumineux', color: '#be185d', osm: ['locality'], defaultOn: false },
  { id: 'ecart', label: 'Écarts et fermes', hint: 'OpenStreetMap · volumineux', color: '#57534e', osm: ['isolated_dwelling', 'farm'], defaultOn: false },
];

export const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

const OSM_PLACE_TO_CATEGORY = new Map(CATEGORIES.flatMap((c) => (c.osm ?? []).map((p) => [p, c.id])));

export const TYPE_LABELS = {
  commune: 'Commune',
  arrondissement: 'Arrondissement municipal',
  city: 'Ville',
  town: 'Ville',
  village: 'Village',
  hamlet: 'Hameau',
  suburb: 'Quartier',
  quarter: 'Quartier',
  neighbourhood: 'Quartier',
  locality: 'Lieu-dit',
  isolated_dwelling: 'Écart',
  farm: 'Ferme',
};

/** Valeurs OSM `place` à interroger pour un ensemble de catégories. */
export function osmPlacesFor(categoryIds) {
  return CATEGORIES.filter((c) => c.osm && categoryIds.has(c.id)).flatMap((c) => c.osm);
}

// ---------------------------------------------------------------------------
// Communes (fichier local, avec repli sur l'API Découpage administratif)
// ---------------------------------------------------------------------------

export async function loadCommunes() {
  let rows;
  let departements = {};
  try {
    const res = await fetch('data/communes.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    rows = data.rows;
    departements = data.departements ?? {};
  } catch (err) {
    console.warn('Fichier local des communes indisponible, repli sur geo.api.gouv.fr', err);
    const fields = 'nom,code,centre,population,codeDepartement,codesPostaux';
    const res = await fetch(`https://geo.api.gouv.fr/communes?fields=${fields}&format=json`);
    if (!res.ok) throw new Error(`Chargement des communes impossible (HTTP ${res.status})`);
    rows = (await res.json())
      .filter((c) => c.centre)
      .map((c) => [
        c.nom,
        c.code,
        c.centre.coordinates[1],
        c.centre.coordinates[0],
        c.population ?? 0,
        c.codeDepartement ?? '',
        c.codesPostaux?.[0] ?? '',
        'commune',
      ]);
  }
  return rows.map(([name, insee, lat, lon, population, dep, cp, type]) => ({
    id: `insee:${insee}`,
    name,
    norm: normalize(name),
    lat,
    lon,
    population,
    dep,
    depName: departements[dep] ?? '',
    cp,
    insee,
    type,
    category: 'commune',
    source: 'communes',
  }));
}

/** Index nom normalisé → communes, pour repérer les doublons OSM. */
export function indexByName(communes) {
  const map = new Map();
  for (const c of communes) {
    let list = map.get(c.norm);
    if (!list) map.set(c.norm, (list = []));
    list.push(c);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Lieux OpenStreetMap via Overpass
// ---------------------------------------------------------------------------

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
// Délai avant de solliciter en parallèle le serveur suivant si le précédent tarde.
const HEDGE_DELAY_MS = 6000;
const REQUEST_TIMEOUT_MS = 150000;
export const OSM_MAX_RADIUS_KM = 100;

function overpassQuery(lat, lon, radiusKm, places) {
  const meters = Math.round(radiusKm * 1000);
  return (
    `[out:csv(::id,::lat,::lon,"name","place";false;"\\t")][timeout:120];` +
    `node["place"~"^(${places.join('|')})$"]["name"](around:${meters},${lat.toFixed(5)},${lon.toFixed(5)});` +
    `out;`
  );
}

function parseOverpassCsv(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [id, lat, lon, name, place] = line.split('\t');
    if (!name || !place) continue;
    rows.push([Number(id), Number(lat), Number(lon), name, place]);
  }
  return rows;
}

async function fetchOverpass(endpoint, query, signal) {
  const res = await fetch(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ data: query }),
    signal,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${new URL(endpoint).host} : HTTP ${res.status}`);
  // Certains serveurs renvoient une page d'erreur HTML avec un statut 200.
  if (!(res.headers.get('content-type') ?? '').includes('text/csv')) {
    const msg = text.match(/runtime error[^<]*/i)?.[0] ?? 'réponse inattendue';
    throw new Error(`${new URL(endpoint).host} : ${msg.trim()}`);
  }
  return parseOverpassCsv(text);
}

/**
 * Interroge les serveurs Overpass en « relais » : si un serveur ne répond pas
 * dans HEDGE_DELAY_MS, le suivant est sollicité en parallèle ; la première
 * réponse valide l'emporte et les autres requêtes sont annulées.
 */
function hedgedOverpass(query, outerSignal, onProgress) {
  return new Promise((resolve, reject) => {
    const controllers = [];
    const errors = [];
    let next = 0;
    let settled = false;
    let pending = 0;
    let hedgeTimer = null;
    let globalTimer = null;
    const active = new Set();
    const report = () =>
      onProgress?.(active.size ? `En attente de ${[...active].join(', ')}…` : 'Nouvel essai…');

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      clearTimeout(globalTimer);
      outerSignal?.removeEventListener('abort', onAbort);
      controllers.forEach((c) => c.abort());
      fn(value);
    };

    const launch = () => {
      if (settled || next >= OVERPASS_ENDPOINTS.length) return;
      const endpoint = OVERPASS_ENDPOINTS[next++];
      const host = new URL(endpoint).host;
      const ctrl = new AbortController();
      controllers.push(ctrl);
      pending++;
      active.add(host);
      report();
      fetchOverpass(endpoint, query, ctrl.signal).then(
        (rows) => finish(resolve, rows),
        (err) => {
          pending--;
          active.delete(host);
          if (settled) return;
          report();
          errors.push(err.message);
          if (next < OVERPASS_ENDPOINTS.length) {
            clearTimeout(hedgeTimer);
            launch();
            scheduleHedge();
          } else if (pending === 0) {
            finish(reject, new Error(`Tous les serveurs Overpass ont échoué (${errors.join(' ; ')})`));
          }
        },
      );
    };

    const scheduleHedge = () => {
      if (next >= OVERPASS_ENDPOINTS.length) return;
      hedgeTimer = setTimeout(() => {
        launch();
        scheduleHedge();
      }, HEDGE_DELAY_MS);
    };

    const onAbort = () => finish(reject, new DOMException('Requête annulée', 'AbortError'));
    if (outerSignal?.aborted) return onAbort();
    outerSignal?.addEventListener('abort', onAbort);
    globalTimer = setTimeout(
      () => finish(reject, new Error('Délai dépassé : les serveurs Overpass sont surchargés, réessayez plus tard ou réduisez le rayon.')),
      REQUEST_TIMEOUT_MS,
    );

    launch();
    scheduleHedge();
  });
}

function rowsToItems(rows) {
  return rows.map(([id, lat, lon, name, place]) => ({
    id: `osm:${id}`,
    osmId: id,
    name,
    norm: normalize(name),
    lat,
    lon,
    type: place,
    category: OSM_PLACE_TO_CATEGORY.get(place) ?? 'lieudit',
    source: 'osm',
  }));
}

// --- Cache (mémoire + IndexedDB) -------------------------------------------

const CACHE_TTL_MS = 14 * 24 * 3600 * 1000;
const CACHE_MAX_ENTRIES = 8;
const memoryCache = [];

function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB indisponible'));
    const req = indexedDB.open('villes-osm-cache', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta', { keyPath: 'key' });
      req.result.createObjectStore('rows');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const dbPromise = openDb().catch((err) => {
  console.warn('Cache persistant désactivé :', err);
  return null;
});

function idb(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

const covers = (entry, lat, lon, radiusKm, places) =>
  places.every((p) => entry.places.includes(p)) && circleContains(entry, lat, lon, radiusKm);

async function cacheLookup(lat, lon, radiusKm, places) {
  const now = Date.now();
  const mem = memoryCache.find((e) => now - e.ts < CACHE_TTL_MS && covers(e, lat, lon, radiusKm, places));
  if (mem) return mem;
  const db = await dbPromise;
  if (!db) return null;
  try {
    const metas = await idb(db, 'meta', 'readonly', (s) => s.getAll());
    const meta = metas
      .filter((m) => now - m.ts < CACHE_TTL_MS && covers(m, lat, lon, radiusKm, places))
      .sort((a, b) => a.radius - b.radius)[0];
    if (!meta) return null;
    const rows = await idb(db, 'rows', 'readonly', (s) => s.get(meta.key));
    if (!rows) return null;
    const entry = { ...meta, items: rowsToItems(rows) };
    rememberInMemory(entry);
    return entry;
  } catch (err) {
    console.warn('Lecture du cache impossible', err);
    return null;
  }
}

function rememberInMemory(entry) {
  memoryCache.unshift(entry);
  memoryCache.length = Math.min(memoryCache.length, 3);
}

async function cacheStore(meta, rows) {
  const db = await dbPromise;
  if (!db) return;
  try {
    const metas = await idb(db, 'meta', 'readonly', (s) => s.getAll());
    const now = Date.now();
    const obsolete = metas
      .sort((a, b) => b.ts - a.ts)
      .filter((m, i) => i >= CACHE_MAX_ENTRIES - 1 || now - m.ts >= CACHE_TTL_MS);
    for (const m of obsolete) {
      await idb(db, 'meta', 'readwrite', (s) => s.delete(m.key));
      await idb(db, 'rows', 'readwrite', (s) => s.delete(m.key));
    }
    await idb(db, 'rows', 'readwrite', (s) => s.put(rows, meta.key));
    await idb(db, 'meta', 'readwrite', (s) => s.put(meta));
  } catch (err) {
    console.warn('Écriture du cache impossible', err);
  }
}

/**
 * Lieux OSM (place=*) dans un cercle. Utilise le cache si un cercle déjà
 * chargé contient le cercle requis (neededKm) ; sinon interroge Overpass sur
 * radiusKm (éventuellement plus large, pour anticiper un agrandissement).
 * Retourne { lat, lon, radius, places, items, fromCache }.
 */
export async function loadOsmPlaces({ lat, lon, radiusKm, neededKm = radiusKm, places, signal, onProgress }) {
  const radius = Math.min(Math.max(radiusKm, 1), OSM_MAX_RADIUS_KM);
  const cached = await cacheLookup(lat, lon, Math.min(neededKm, radius), places);
  if (cached) return { ...cached, fromCache: true };

  const rows = await hedgedOverpass(overpassQuery(lat, lon, radius, places), signal, onProgress);
  const meta = {
    key: `${lat.toFixed(5)},${lon.toFixed(5)},${radius},${[...places].sort().join('|')}`,
    lat,
    lon,
    radius,
    places: [...places],
    ts: Date.now(),
  };
  const entry = { ...meta, items: rowsToItems(rows) };
  rememberInMemory(entry);
  cacheStore(meta, rows);
  return { ...entry, fromCache: false };
}

/** Marque les lieux OSM qui doublonnent une commune (même nom, à moins de 5 km). */
export function markDuplicates(osmItems, communesByName) {
  if (!communesByName.size) return;
  for (const it of osmItems) {
    if (it.category !== 'ville' || it.dupOf !== undefined) continue;
    const candidates = communesByName.get(it.norm);
    const dup = candidates?.find((c) => haversine(c.lat, c.lon, it.lat, it.lon) < 5);
    it.dupOf = dup ? dup.id : null;
  }
}

// ---------------------------------------------------------------------------
// Géocodage (Géoplateforme IGN) pour choisir un point de départ
// ---------------------------------------------------------------------------

export async function geocode(text, { signal, near } = {}) {
  const params = new URLSearchParams({ q: text, limit: '6', index: 'address', autocomplete: '1' });
  if (near) {
    params.set('lat', near.lat.toFixed(5));
    params.set('lon', near.lon.toFixed(5));
  }
  const res = await fetch(`https://data.geopf.fr/geocodage/search?${params}`, { signal });
  if (!res.ok) throw new Error(`Géocodage : HTTP ${res.status}`);
  const data = await res.json();
  return data.features.map((f) => ({
    label: f.properties.label,
    context: f.properties.context ?? '',
    type: f.properties.type,
    lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0],
  }));
}
