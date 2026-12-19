import { createMatcher, effectiveTolerance, autoTolerance, normalize } from './fuzzy.js';
import { haversine, bearing, compass, boundingBox, formatDistance, formatInt, formatKm, GridIndex } from './geo.js';
import {
  CATEGORIES,
  CATEGORY_BY_ID,
  TYPE_LABELS,
  OSM_MAX_RADIUS_KM,
  loadCommunes,
  indexByName,
  loadOsmPlaces,
  osmPlacesFor,
  markDuplicates,
  geocode,
} from './data.js';
import { MapView } from './map.js';

const PAGE_SIZE = 150;
const MAP_LIMIT = 2500;
const RADIUS_MIN = 0.1;
const RADIUS_MAX = 500;
const SETTINGS_KEY = 'villes:settings:v1';
// Les lieux OSM sont chargés sur un rayon plus large que nécessaire pour que
// l'agrandissement du rayon ou un léger déplacement n'exige pas de nouvelle requête.
const OSM_PREFETCH_MIN_KM = 25;
const OSM_PREFETCH_FACTOR = 1.5;

const DEFAULT_SETTINGS = {
  radiusKm: 10,
  mode: 'fuzzy',
  tolerance: 'auto',
  partial: true,
  phonetic: false,
  sort: 'relevance',
  dedupe: true,
  categories: CATEGORIES.filter((c) => c.defaultOn).map((c) => c.id),
  lastCenter: null,
};

const $ = (id) => document.getElementById(id);
const el = {
  startStatus: $('start-status'),
  btnLocate: $('btn-locate'),
  btnPick: $('btn-pick'),
  startInput: $('start-input'),
  suggestions: $('start-suggestions'),
  radiusRange: $('radius-range'),
  radiusInput: $('radius-input'),
  form: $('search-form'),
  query: $('query'),
  mode: $('mode'),
  fuzzyOptions: $('fuzzy-options'),
  tolAuto: $('tol-auto'),
  tolerance: $('tolerance'),
  tolValue: $('tol-value'),
  tolHint: $('tol-hint'),
  partial: $('partial'),
  phonetic: $('phonetic'),
  categories: $('categories'),
  dedupe: $('dedupe'),
  sort: $('sort'),
  summary: $('summary'),
  osmStatus: $('osm-status'),
  results: $('results'),
  btnMore: $('btn-more'),
  btnExport: $('btn-export'),
};

const state = {
  settings: loadSettings(),
  center: null,
  centerVersion: 0,
  locating: false,
  startWarning: null,
  communes: [],
  communesByName: new Map(),
  communeGrid: null,
  osm: { entry: null, request: null, error: null, progress: '', scheduled: false },
  results: [],
  matcher: null,
  shown: PAGE_SIZE,
  selectedId: null,
};

const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
    return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {
    /* stockage indisponible (navigation privée) : sans conséquence */
  }
}

function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const plural = (n, one, many) => `${formatInt(n)} ${n > 1 ? many : one}`;

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const colorFor = (item) => CATEGORY_BY_ID.get(item.category)?.color ?? '#6b7280';

function nearestCommune(item) {
  if (item.near === undefined) {
    const found = state.communeGrid?.nearest(item.lat, item.lon);
    item.near = found && found.distance < 15 ? found.item : null;
  }
  return item.near;
}

function placeContext(item) {
  if (item.source === 'communes') {
    const parts = [];
    if (item.depName) parts.push(`${item.depName} (${item.dep})`);
    if (item.cp) parts.push(item.cp);
    if (item.population) parts.push(`${formatInt(item.population)} hab.`);
    return parts.join(' · ');
  }
  const near = nearestCommune(item);
  return near ? `près de ${near.name} (${near.dep})` : '';
}

// ---------------------------------------------------------------------------
// Carte
// ---------------------------------------------------------------------------

const mapView = new MapView($('map'), {
  onPickStart: (latlng) => setCenter({ lat: latlng.lat, lon: latlng.lng, source: 'map' }),
  onPickingChange: (on) => {
    el.btnPick.setAttribute('aria-pressed', String(on));
    el.btnPick.classList.toggle('is-active', on);
    renderStartStatus();
  },
  onSelect: (result, { fromMap } = {}) => selectResult(result, { fromMap }),
  popupContent: (result) => popupContent(result),
});

function popupContent(r) {
  const it = r.item;
  const c = state.center;
  const cat = CATEGORY_BY_ID.get(it.category);
  const dir = c ? compass(bearing(c.lat, c.lon, it.lat, it.lon)) : '';
  const osmUrl = it.osmId
    ? `https://www.openstreetmap.org/node/${it.osmId}`
    : `https://www.openstreetmap.org/?mlat=${it.lat}&mlon=${it.lon}#map=14/${it.lat}/${it.lon}`;
  const gpUrl = `https://www.geoportail.gouv.fr/carte?c=${it.lon},${it.lat}&z=15&permalink=yes`;
  const routeUrl = c
    ? `https://www.openstreetmap.org/directions?route=${c.lat.toFixed(5)},${c.lon.toFixed(5)};${it.lat},${it.lon}`
    : null;
  const context = placeContext(it);

  const node = document.createElement('div');
  node.className = 'popup';
  node.innerHTML = `
    <strong class="popup-name">${escapeHtml(it.name)}</strong>
    <div class="popup-type"><span class="dot" style="background:${cat?.color}"></span>${escapeHtml(TYPE_LABELS[it.type] ?? it.type)}${it.source === 'osm' ? ' <span class="muted">(OSM)</span>' : ''}</div>
    ${context ? `<div class="popup-context">${escapeHtml(context)}</div>` : ''}
    <div class="popup-dist">${formatDistance(r.dist)} au ${dir} du point de départ</div>
    <div class="popup-links">
      <a href="${osmUrl}" target="_blank" rel="noopener">OpenStreetMap</a>
      <a href="${gpUrl}" target="_blank" rel="noopener">Géoportail</a>
      ${routeUrl ? `<a href="${routeUrl}" target="_blank" rel="noopener">Itinéraire</a>` : ''}
    </div>`;
  node.append(
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-small popup-start',
        onclick: () => {
          mapView.closePopup();
          setCenter({ lat: it.lat, lon: it.lon, source: 'place', label: it.name });
        },
      },
      'Partir de ce lieu',
    ),
  );
  return node;
}

// ---------------------------------------------------------------------------
// Point de départ
// ---------------------------------------------------------------------------

function setStartStatus(text, kind = '') {
  el.startStatus.className = `start-status ${kind ? `is-${kind}` : ''}`;
  el.startStatus.textContent = text;
}

function renderStartStatus() {
  const c = state.center;
  const warning = state.startWarning;
  if (mapView.picking) {
    setStartStatus('Cliquez sur la carte pour choisir le point de départ (Échap pour annuler).', 'info');
    return;
  }
  if (!c) {
    if (state.locating) {
      setStartStatus('Localisation en cours… Autorisez l’accès à votre position, ou choisissez un point de départ ci-dessous.', 'info');
    } else if (warning) {
      setStartStatus(`${warning} Choisissez un point de départ : adresse, commune ou clic sur la carte.`, 'warn');
    } else {
      setStartStatus('Aucun point de départ : localisez-vous ou choisissez un lieu.');
    }
    return;
  }
  const near = state.communeGrid?.nearest(c.lat, c.lon);
  const nearText = near && near.distance < 20 ? `près de ${near.item.name} (${near.item.dep})` : '';
  const labels = {
    geoloc: `Votre position${c.accuracy ? ` (précision ± ${formatDistance(c.accuracy / 1000)})` : ''}`,
    map: 'Point choisi sur la carte',
    address: c.label,
    place: c.label,
    saved: 'Dernier point utilisé',
  };
  el.startStatus.className = `start-status is-set ${warning ? 'is-warn' : ''}`;
  el.startStatus.replaceChildren(
    ...[
      h('strong', {}, labels[c.source] ?? 'Point de départ'),
      nearText && c.source !== 'address' ? h('span', {}, ` — ${nearText}`) : null,
      h('small', {}, `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`),
      state.locating ? h('span', { class: 'start-note' }, 'Localisation en cours…') : null,
      warning ? h('span', { class: 'start-warning' }, warning) : null,
    ].filter(Boolean),
  );
}

function setCenter({ lat, lon, source, accuracy, label }, { fit = true } = {}) {
  state.center = { lat, lon, source, accuracy, label };
  state.centerVersion++;
  state.startWarning = null;
  state.settings.lastCenter = { lat, lon };
  saveSettings();
  mapView.setStart(lat, lon, state.settings.radiusKm, { accuracy });
  if (fit) mapView.fitRadius(lat, lon, state.settings.radiusKm);
  renderStartStatus();
  state.selectedId = null;
  refresh({ osmDelay: 0 });
}

const GEO_ERRORS = {
  1: 'Géolocalisation refusée.',
  2: 'Position indisponible.',
  3: 'La géolocalisation a pris trop de temps.',
};

function locate({ initial = false } = {}) {
  const fallback = (message) => {
    state.locating = false;
    const last = state.settings.lastCenter;
    if (initial && !state.center && last) {
      setCenter({ lat: last.lat, lon: last.lon, source: 'saved' });
      state.startWarning = `${message} Choisissez un autre point si besoin.`;
    } else {
      state.startWarning = message;
    }
    renderStartStatus();
  };
  if (!('geolocation' in navigator)) return fallback('Votre navigateur ne permet pas la géolocalisation.');
  if (!window.isSecureContext) {
    return fallback('La géolocalisation exige une page en https ou sur localhost.');
  }
  el.btnLocate.disabled = true;
  state.locating = true;
  state.startWarning = null;
  renderStartStatus();
  const version = state.centerVersion;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      el.btnLocate.disabled = false;
      state.locating = false;
      // Ne pas écraser un point choisi par l'utilisateur pendant la demande automatique.
      if (initial && state.centerVersion !== version) return renderStartStatus();
      setCenter({
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        source: 'geoloc',
      });
    },
    (err) => {
      el.btnLocate.disabled = false;
      fallback(GEO_ERRORS[err.code] ?? 'Géolocalisation impossible.');
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 120000 },
  );
}

// --- Saisie d'adresse avec suggestions --------------------------------------

const suggest = { items: [], active: -1, controller: null };

function localCommuneSuggestions(text) {
  const matcher = createMatcher(text, { mode: 'fuzzy', tolerance: 'auto', partial: true, phonetic: false });
  return state.communes
    .map((c) => ({ c, m: matcher.test(c) }))
    .filter((x) => x.m)
    .sort((a, b) => a.m.score - b.m.score || b.c.population - a.c.population)
    .slice(0, 6)
    .map(({ c }) => ({ label: `${c.name} (${c.dep})`, context: c.depName, lat: c.lat, lon: c.lon, type: 'municipality' }));
}

const runSuggest = debounce(async (text) => {
  suggest.controller?.abort();
  if (text.trim().length < 3) return renderSuggestions([]);
  const controller = new AbortController();
  suggest.controller = controller;
  try {
    const items = await geocode(text, { signal: controller.signal, near: state.center });
    renderSuggestions(items.length ? items : localCommuneSuggestions(text));
  } catch (err) {
    if (err.name === 'AbortError') return;
    console.warn(err);
    renderSuggestions(localCommuneSuggestions(text));
  }
}, 250);

const SUGGEST_TYPES = { housenumber: 'Adresse', street: 'Voie', locality: 'Lieu-dit', municipality: 'Commune' };

function renderSuggestions(items) {
  suggest.items = items;
  suggest.active = -1;
  el.suggestions.replaceChildren(
    ...items.map((s, i) =>
      h(
        'li',
        {
          role: 'option',
          id: `sugg-${i}`,
          class: 'suggestion',
          onmousedown: (e) => {
            e.preventDefault();
            chooseSuggestion(i);
          },
        },
        h('span', { class: 'sugg-label' }, s.label),
        h('span', { class: 'sugg-meta' }, [SUGGEST_TYPES[s.type], s.context].filter(Boolean).join(' · ')),
      ),
    ),
  );
  const open = items.length > 0;
  el.suggestions.hidden = !open;
  el.startInput.setAttribute('aria-expanded', String(open));
}

function moveSuggestion(delta) {
  if (!suggest.items.length) return;
  suggest.active = (suggest.active + delta + suggest.items.length) % suggest.items.length;
  [...el.suggestions.children].forEach((li, i) => li.classList.toggle('is-active', i === suggest.active));
  el.startInput.setAttribute('aria-activedescendant', `sugg-${suggest.active}`);
}

function chooseSuggestion(i) {
  const s = suggest.items[i];
  if (!s) return;
  el.startInput.value = s.label;
  renderSuggestions([]);
  setCenter({ lat: s.lat, lon: s.lon, source: 'address', label: s.label });
}

// ---------------------------------------------------------------------------
// Lieux OpenStreetMap
// ---------------------------------------------------------------------------

function osmNeed() {
  const c = state.center;
  if (!c) return null;
  const places = osmPlacesFor(new Set(state.settings.categories));
  if (!places.length) return null;
  return { lat: c.lat, lon: c.lon, radius: Math.min(state.settings.radiusKm, OSM_MAX_RADIUS_KM), places };
}

const coversNeed = (have, need) =>
  have &&
  need.places.every((p) => have.places.includes(p)) &&
  haversine(have.lat, have.lon, need.lat, need.lon) + need.radius <= have.radius + 1e-6;

async function ensureOsm() {
  const need = osmNeed();
  state.osm.scheduled = false;
  if (!need) {
    state.osm.request?.controller.abort();
    state.osm.request = null;
    renderOsmStatus();
    return;
  }
  if (coversNeed(state.osm.entry, need)) return renderOsmStatus();
  if (state.osm.request && coversNeed(state.osm.request.target, need)) return;

  state.osm.request?.controller.abort();
  const controller = new AbortController();
  const target = {
    ...need,
    radius: Math.min(OSM_MAX_RADIUS_KM, Math.max(need.radius * OSM_PREFETCH_FACTOR, OSM_PREFETCH_MIN_KM)),
  };
  const request = { need, target, controller };
  state.osm.request = request;
  state.osm.error = null;
  state.osm.progress = '';
  renderOsmStatus();

  try {
    const entry = await loadOsmPlaces({
      lat: target.lat,
      lon: target.lon,
      radiusKm: target.radius,
      neededKm: need.radius,
      places: target.places,
      signal: controller.signal,
      onProgress: (msg) => {
        if (state.osm.request !== request) return;
        state.osm.progress = msg;
        renderOsmStatus();
      },
    });
    if (state.osm.request !== request) return;
    markDuplicates(entry.items, state.communesByName);
    state.osm.entry = entry;
    state.osm.request = null;
    refresh({ osm: false });
  } catch (err) {
    if (state.osm.request !== request) return;
    state.osm.request = null;
    if (err.name !== 'AbortError') {
      console.warn(err);
      state.osm.error = err.message;
    }
    renderOsmStatus();
  }
}

const debouncedOsm = debounce(ensureOsm, 700);
const scheduleOsm = () => {
  state.osm.scheduled = true;
  debouncedOsm();
};

function cancelOsm() {
  state.osm.request?.controller.abort();
  state.osm.request = null;
  renderOsmStatus();
}

function renderOsmStatus() {
  const s = state.osm;
  const box = el.osmStatus;
  const children = [];
  let kind = '';
  if (s.request) {
    kind = 'loading';
    children.push(
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      h(
        'span',
        {},
        `Chargement des hameaux et quartiers OpenStreetMap (rayon ${formatKm(s.request.target.radius)} km)… `,
        h('small', {}, `${s.progress || 'Connexion…'} Cela peut prendre jusqu’à une minute ; les communes sont déjà listées.`),
      ),
      h('button', { type: 'button', class: 'btn btn-small', onclick: cancelOsm }, 'Annuler'),
    );
  } else if (s.error) {
    kind = 'error';
    children.push(
      h('span', {}, `Lieux OpenStreetMap indisponibles : ${s.error}`),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => ensureOsm() }, 'Réessayer'),
    );
  } else if (s.scheduled && osmNeed() && !coversNeed(s.entry, osmNeed())) {
    kind = 'info';
    children.push(h('span', {}, 'Mise à jour des lieux OpenStreetMap…'));
  } else if (osmNeed() && !coversNeed(s.entry, osmNeed())) {
    kind = 'info';
    children.push(
      h('span', {}, 'Lieux OpenStreetMap non chargés pour cette zone.'),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => ensureOsm() }, 'Charger'),
    );
  } else if (osmNeed() && state.settings.radiusKm > OSM_MAX_RADIUS_KM) {
    kind = 'info';
    children.push(
      h('span', {}, `Hameaux, quartiers et lieux-dits OSM limités à ${OSM_MAX_RADIUS_KM} km ; au-delà, seules les communes sont listées.`),
    );
  }
  box.className = `osm-status ${kind ? `is-${kind}` : ''}`;
  box.replaceChildren(...children);
  box.hidden = children.length === 0;
}

// ---------------------------------------------------------------------------
// Recherche et résultats
// ---------------------------------------------------------------------------

function computeResults() {
  const c = state.center;
  const s = state.settings;
  const matcher = createMatcher(el.query.value, s);
  state.matcher = matcher;
  if (!c) return [];

  const R = s.radiusKm;
  const cats = new Set(s.categories);
  const box = boundingBox(c.lat, c.lon, R);
  const out = [];
  const consider = (it) => {
    if (!cats.has(it.category)) return;
    if (it.lat < box.minLat || it.lat > box.maxLat || it.lon < box.minLon || it.lon > box.maxLon) return;
    const dist = haversine(c.lat, c.lon, it.lat, it.lon);
    if (dist > R) return;
    const m = matcher.test(it);
    if (m) out.push({ item: it, dist, score: m.score, edits: m.edits, how: m.how });
  };
  for (const it of state.communes) consider(it);
  for (const it of state.osm.entry?.items ?? []) {
    if (s.dedupe && it.dupOf) continue;
    consider(it);
  }

  const sort = s.sort === 'relevance' && matcher.empty ? 'distance' : s.sort;
  const byDist = (a, b) => a.dist - b.dist;
  const sorters = {
    relevance: (a, b) => a.score - b.score || byDist(a, b),
    distance: byDist,
    name: (a, b) => collator.compare(a.item.name, b.item.name) || byDist(a, b),
    population: (a, b) => (b.item.population ?? -1) - (a.item.population ?? -1) || byDist(a, b),
  };
  return out.sort(sorters[sort] ?? byDist);
}

function refresh({ osm = true, osmDelay = 0 } = {}) {
  state.results = computeResults();
  state.shown = PAGE_SIZE;
  renderSummary();
  renderList();
  mapView.showResults(state.results.slice(0, MAP_LIMIT), colorFor);
  mapView.highlight(state.selectedId);
  el.btnExport.disabled = state.results.length === 0;
  if (osm) {
    if (osmDelay) scheduleOsm();
    else {
      debouncedOsm.cancel();
      ensureOsm();
    }
  }
  renderOsmStatus();
}

function renderSummary() {
  if (!state.communes.length) {
    el.summary.textContent = 'Chargement des communes…';
    return;
  }
  if (!state.center) {
    el.summary.textContent = 'Choisissez un point de départ pour lancer la recherche.';
    return;
  }
  const n = state.results.length;
  const m = state.matcher;
  const q = el.query.value.trim();
  const parts = [
    `${plural(n, 'lieu trouvé', 'lieux trouvés')} dans un rayon de ${formatKm(state.settings.radiusKm)} km`,
  ];
  if (q) parts[0] += ` pour « ${q} »`;
  if (q && state.settings.mode === 'fuzzy') parts.push(`tolérance : ${plural(m.tolerance, 'lettre', 'lettres')}`);
  if (n > MAP_LIMIT) parts.push(`carte : ${formatInt(MAP_LIMIT)} premiers résultats`);
  el.summary.textContent = parts.join(' · ');
}

function matchBadge(r) {
  if (r.how === 'phonetic') return h('span', { class: 'badge', title: 'Correspondance phonétique' }, '≈ son');
  if (r.edits > 0) {
    return h(
      'span',
      { class: 'badge', title: `Correspondance approximative : ${r.edits} caractère(s) de différence` },
      `≈ ${r.edits}`,
    );
  }
  return null;
}

function resultRow(r) {
  const it = r.item;
  const c = state.center;
  const typeLabel = TYPE_LABELS[it.type] ?? it.type;
  const context = placeContext(it);
  return h(
    'li',
    {},
    h(
      'button',
      {
        type: 'button',
        class: `result ${state.selectedId === it.id ? 'is-selected' : ''}`,
        'data-id': it.id,
        onclick: () => selectResult(r),
      },
      h('span', { class: 'dot', style: `background:${colorFor(it)}` }),
      h(
        'span',
        { class: 'result-main' },
        h('span', { class: 'result-name' }, it.name, matchBadge(r)),
        h('span', { class: 'result-meta' }, [typeLabel, context].filter(Boolean).join(' · ')),
      ),
      h(
        'span',
        { class: 'result-dist' },
        formatDistance(r.dist),
        h('small', {}, compass(bearing(c.lat, c.lon, it.lat, it.lon))),
      ),
    ),
  );
}

function renderList() {
  const shown = state.results.slice(0, state.shown);
  el.results.replaceChildren(...shown.map(resultRow));
  const remaining = state.results.length - shown.length;
  el.btnMore.hidden = remaining <= 0;
  el.btnMore.textContent = `Afficher plus (${formatInt(remaining)} restants)`;
}

function selectResult(r, { fromMap = false } = {}) {
  state.selectedId = r.item.id;
  const idx = state.results.indexOf(r);
  if (idx >= state.shown) {
    state.shown = Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE;
    renderList();
  }
  for (const btn of el.results.querySelectorAll('.result.is-selected')) btn.classList.remove('is-selected');
  const row = el.results.querySelector(`.result[data-id="${CSS.escape(r.item.id)}"]`);
  row?.classList.add('is-selected');
  if (fromMap) {
    mapView.highlight(r.item.id);
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } else {
    mapView.focus(r);
  }
}

function exportCsv() {
  const c = state.center;
  const header = ['nom', 'type', 'source', 'distance_km', 'direction', 'latitude', 'longitude', 'departement', 'code_postal', 'population', 'identifiant'];
  const lines = state.results.map(({ item: it, dist }) => [
    it.name,
    TYPE_LABELS[it.type] ?? it.type,
    it.source === 'osm' ? 'OpenStreetMap' : 'geo.api.gouv.fr',
    dist.toFixed(2).replace('.', ','),
    compass(bearing(c.lat, c.lon, it.lat, it.lon)),
    String(it.lat).replace('.', ','),
    String(it.lon).replace('.', ','),
    it.dep ?? nearestCommune(it)?.dep ?? '',
    it.cp ?? '',
    it.population ?? '',
    it.insee ?? `node/${it.osmId}`,
  ]);
  const csv = [header, ...lines]
    .map((row) => row.map((v) => (/[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(';'))
    .join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `lieux-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------
// Contrôles
// ---------------------------------------------------------------------------

function buildCategoryControls() {
  el.categories.replaceChildren(
    ...CATEGORIES.map((cat) =>
      h(
        'label',
        { class: 'check category' },
        h('input', { type: 'checkbox', value: cat.id, checked: state.settings.categories.includes(cat.id) }),
        h('span', { class: 'dot', style: `background:${cat.color}` }),
        h('span', {}, cat.label, ' ', h('small', {}, cat.hint)),
      ),
    ),
  );
}

function applySettingsToControls() {
  const s = state.settings;
  el.radiusRange.value = String(Math.min(100, Math.max(1, s.radiusKm)));
  el.radiusInput.value = String(s.radiusKm);
  el.mode.value = s.mode;
  el.tolAuto.checked = s.tolerance === 'auto';
  el.tolerance.value = String(s.tolerance === 'auto' ? 1 : s.tolerance);
  el.partial.checked = s.partial;
  el.phonetic.checked = s.phonetic;
  el.dedupe.checked = s.dedupe;
  el.sort.value = s.sort;
  updateToleranceUi();
}

function updateToleranceUi() {
  const s = state.settings;
  const fuzzy = s.mode === 'fuzzy';
  el.fuzzyOptions.disabled = !fuzzy;
  el.tolerance.disabled = !fuzzy || s.tolerance === 'auto';
  const q = el.query.value;
  const len = normalize(q).replace(/ /g, '').length;
  const wanted = s.tolerance === 'auto' ? autoTolerance(len) : Number(s.tolerance);
  const eff = effectiveTolerance(q, s.tolerance);
  el.tolValue.textContent = s.tolerance === 'auto' ? (len ? String(eff) : 'auto') : String(s.tolerance);
  if (!fuzzy) el.tolHint.textContent = 'Seule la recherche approximative tolère des fautes.';
  else if (!len) {
    el.tolHint.textContent =
      s.tolerance === 'auto'
        ? 'Auto : 0 faute jusqu’à 3 lettres, 1 jusqu’à 6, 2 jusqu’à 10, 3 au-delà.'
        : `Jusqu’à ${plural(Number(s.tolerance), 'lettre différente', 'lettres différentes')} (ajout, suppression, remplacement ou inversion).`;
  } else {
    el.tolHint.textContent =
      `${plural(eff, 'lettre différente acceptée', 'lettres différentes acceptées')} pour « ${q.trim()} »` +
      (eff < wanted ? ' (plafonnée à la moitié du texte recherché).' : '.');
  }
}

function setRadius(km, { fromRange = false } = {}) {
  const v = Math.round(Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, km)) * 10) / 10;
  state.settings.radiusKm = v;
  if (fromRange) el.radiusInput.value = String(v);
  else el.radiusRange.value = String(Math.min(100, Math.max(1, v)));
  mapView.setRadius(v);
  cancelAnimationFrame(radiusFrame);
  radiusFrame = requestAnimationFrame(() => refresh({ osmDelay: 700 }));
}
let radiusFrame = 0;

function onSettingsChanged({ osm = true } = {}) {
  saveSettings();
  updateToleranceUi();
  refresh({ osm });
}

function bindEvents() {
  el.btnLocate.addEventListener('click', () => locate());
  el.btnPick.addEventListener('click', () => mapView.setPicking(!mapView.picking));

  el.startInput.addEventListener('input', () => runSuggest(el.startInput.value));
  el.startInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSuggestion(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSuggestion(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (suggest.items.length) chooseSuggestion(Math.max(0, suggest.active));
      else runSuggest(el.startInput.value);
    } else if (e.key === 'Escape') {
      renderSuggestions([]);
    }
  });
  el.startInput.addEventListener('blur', () => setTimeout(() => renderSuggestions([]), 150));

  el.radiusRange.addEventListener('input', () => setRadius(Number(el.radiusRange.value), { fromRange: true }));
  el.radiusRange.addEventListener('change', () => {
    saveSettings();
    if (state.center) mapView.fitRadius(state.center.lat, state.center.lon, state.settings.radiusKm);
  });
  el.radiusInput.addEventListener('input', () => {
    const v = parseFloat(el.radiusInput.value.replace(',', '.'));
    if (Number.isFinite(v) && v >= RADIUS_MIN && v <= RADIUS_MAX) setRadius(v);
  });
  el.radiusInput.addEventListener('change', () => {
    const v = parseFloat(el.radiusInput.value.replace(',', '.'));
    setRadius(Number.isFinite(v) ? v : state.settings.radiusKm);
    el.radiusInput.value = String(state.settings.radiusKm);
    saveSettings();
    if (state.center) mapView.fitRadius(state.center.lat, state.center.lon, state.settings.radiusKm);
  });

  const onQuery = debounce(() => refresh({ osm: true }), 180);
  el.query.addEventListener('input', () => {
    updateToleranceUi();
    onQuery();
  });
  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    onQuery.cancel();
    refresh();
    if (state.results[0] && window.matchMedia('(max-width: 860px)').matches) {
      el.summary.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  el.mode.addEventListener('change', () => {
    state.settings.mode = el.mode.value;
    onSettingsChanged({ osm: false });
  });
  el.tolAuto.addEventListener('change', () => {
    state.settings.tolerance = el.tolAuto.checked ? 'auto' : Number(el.tolerance.value);
    onSettingsChanged({ osm: false });
  });
  el.tolerance.addEventListener('input', () => {
    state.settings.tolerance = Number(el.tolerance.value);
    onSettingsChanged({ osm: false });
  });
  el.partial.addEventListener('change', () => {
    state.settings.partial = el.partial.checked;
    onSettingsChanged({ osm: false });
  });
  el.phonetic.addEventListener('change', () => {
    state.settings.phonetic = el.phonetic.checked;
    onSettingsChanged({ osm: false });
  });
  el.dedupe.addEventListener('change', () => {
    state.settings.dedupe = el.dedupe.checked;
    onSettingsChanged({ osm: false });
  });
  el.sort.addEventListener('change', () => {
    state.settings.sort = el.sort.value;
    onSettingsChanged({ osm: false });
  });
  el.categories.addEventListener('change', () => {
    state.settings.categories = [...el.categories.querySelectorAll('input:checked')].map((i) => i.value);
    onSettingsChanged({ osm: true });
  });

  el.btnMore.addEventListener('click', () => {
    state.shown += PAGE_SIZE;
    renderList();
  });
  el.btnExport.addEventListener('click', exportCsv);

  window.addEventListener('resize', debounce(() => mapView.invalidateSize(), 150));
}

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------

async function init() {
  buildCategoryControls();
  applySettingsToControls();
  bindEvents();
  renderStartStatus();
  renderSummary();

  // La géolocalisation est demandée tout de suite, en parallèle du chargement des communes.
  locate({ initial: true });

  try {
    state.communes = await loadCommunes();
    state.communesByName = indexByName(state.communes);
    state.communeGrid = new GridIndex(state.communes);
    if (state.osm.entry) markDuplicates(state.osm.entry.items, state.communesByName);
  } catch (err) {
    console.error(err);
    el.summary.textContent = `Impossible de charger les communes : ${err.message}`;
    return;
  }
  renderStartStatus();
  refresh();
}

init();
