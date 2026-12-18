// Carte MapLibre : départements, communes (choroplèthes) et transactions (points)
import * as maplibregl from '../vendor/maplibre/maplibre-gl.js';

const IGN_STYLE = 'https://data.geopf.fr/annexes/ressources/vectorTiles/styles/PLAN.IGN/gris.json';
const ATTRIBUTION = 'Transactions : <a href="https://www.data.gouv.fr/fr/datasets/demandes-de-valeurs-foncieres/" target="_blank" rel="noopener">DVF (DGFiP)</a> · Géolocalisation : <a href="https://geoservices.ign.fr/" target="_blank" rel="noopener">IGN</a>, BAN · Contours : Etalab';
const FALLBACK_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'fond', type: 'background', paint: { 'background-color': '#eef0f2' } }],
};
const EMPTY = { type: 'FeatureCollection', features: [] };

async function loadStyle() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(IGN_STYLE, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch {
    return FALLBACK_STYLE;
  }
}

export class MapView {
  constructor(container, handlers) {
    this.container = container;
    this.h = handlers;
    this.ids = { deps: new Map(), communes: new Map() };
    this.codes = { deps: [], communes: [] };
    this.feats = { deps: [], communes: [] };
    this.hover = { deps: null, communes: null };
    this.statesSet = { deps: new Set(), communes: new Set() };
    this.selected = null;
  }

  async init() {
    const style = await loadStyle();
    this.map = new maplibregl.Map({
      container: this.container,
      style,
      center: [2.6, 46.6],
      zoom: 5,
      minZoom: 3,
      maxZoom: 18,
      attributionControl: { compact: true, customAttribution: ATTRIBUTION },
      dragRotate: false,
      pitchWithRotate: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    this.map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    await new Promise((res) => this.map.once('load', res));
    const firstSymbol = this.map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

    this.map.addSource('deps', { type: 'geojson', data: EMPTY });
    this.map.addSource('communes', { type: 'geojson', data: EMPTY });
    this.map.addSource('points', { type: 'geojson', data: EMPTY });

    const fillPaint = (base) => ({
      'fill-color': ['to-color', ['coalesce', ['feature-state', 'fill'], 'rgba(0,0,0,0)']],
      'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], Math.min(1, base + 0.15), base],
    });
    this.map.addLayer({ id: 'deps-fill', type: 'fill', source: 'deps', paint: fillPaint(0.82) }, firstSymbol);
    this.map.addLayer({ id: 'communes-fill', type: 'fill', source: 'communes', paint: fillPaint(0.78) }, firstSymbol);
    this.map.addLayer({
      id: 'deps-line', type: 'line', source: 'deps',
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 9, 1.6] },
    });
    this.map.addLayer({
      id: 'communes-line', type: 'line', source: 'communes',
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.3, 12, 1.2] },
    });
    this.map.addLayer({
      id: 'hover-line', type: 'line', source: 'communes',
      paint: {
        'line-color': '#191919',
        'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 1.5, 0],
      },
    });
    this.map.addLayer({
      id: 'deps-hover-line', type: 'line', source: 'deps',
      paint: {
        'line-color': '#191919',
        'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 1.5, ['boolean', ['feature-state', 'current'], false], 2, 0],
      },
    });
    this.map.addLayer({
      id: 'points', type: 'circle', source: 'points',
      paint: {
        'circle-color': ['get', 'col'],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 1.6, 10, 2.6, 13, 4, 16, 7],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0, 12, 0.8],
        'circle-opacity': 0.9,
      },
    });
    this.map.addLayer({
      id: 'selected-line', type: 'line', source: 'communes',
      paint: {
        'line-color': '#191919',
        'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 2.5, 0],
      },
    });

    this._bindHover('deps', 'deps-fill');
    this._bindHover('communes', 'communes-fill');
    this.map.on('mouseenter', 'points', () => { this.map.getCanvas().style.cursor = 'pointer'; });
    this.map.on('mouseleave', 'points', () => { this.map.getCanvas().style.cursor = ''; });
    this.map.on('click', (e) => this._click(e));
  }

  _bindHover(src, layer) {
    this.map.on('mousemove', layer, (e) => {
      if (this.map.queryRenderedFeatures(e.point, { layers: ['points'] }).length) {
        this._clearHover(src);
        this.h.onZoneLeave?.();
        return;
      }
      // une commune survolée masque le département qui la contient
      if (src === 'deps' && this.map.queryRenderedFeatures(e.point, { layers: ['communes-fill'] }).length) {
        this._clearHover(src);
        return;
      }
      const f = e.features[0];
      if (!f) return;
      if (this.hover[src] !== f.id) {
        this._clearHover(src);
        this.hover[src] = f.id;
        this.map.setFeatureState({ source: src, id: f.id }, { hover: true });
      }
      this.map.getCanvas().style.cursor = 'pointer';
      this.h.onZoneHover?.(src, this.codes[src][f.id], e.originalEvent);
    });
    this.map.on('mouseleave', layer, () => {
      this._clearHover(src);
      this.map.getCanvas().style.cursor = '';
      this.h.onZoneLeave?.();
    });
  }

  _clearHover(src) {
    if (this.hover[src] != null) this.map.setFeatureState({ source: src, id: this.hover[src] }, { hover: false });
    this.hover[src] = null;
  }

  _click(e) {
    const box = [[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]];
    const pts = this.map.getLayer('points') ? this.map.queryRenderedFeatures(box, { layers: ['points'] }) : [];
    if (pts.length) {
      this.h.onPointsClick?.(pts.map((f) => f.properties.i), e.lngLat);
      return;
    }
    const com = this.map.queryRenderedFeatures(e.point, { layers: ['communes-fill'] })[0];
    if (com) {
      this.h.onZoneClick?.('communes', this.codes.communes[com.id]);
      return;
    }
    const dep = this.map.queryRenderedFeatures(e.point, { layers: ['deps-fill'] })[0];
    if (dep) this.h.onZoneClick?.('deps', this.codes.deps[dep.id]);
  }

  _setGeo(src, geojson) {
    const codes = [];
    const ids = new Map();
    const features = geojson.features.map((f, i) => {
      codes.push(f.properties.code);
      ids.set(f.properties.code, i);
      return { ...f, id: i };
    });
    this.codes[src] = codes;
    this.ids[src] = ids;
    this.feats[src] = features;
    this.statesSet[src].clear();
    this.hover[src] = null;
    this.map.getSource(src).setData({ type: 'FeatureCollection', features });
  }

  setDeps(geojson) { this._setGeo('deps', geojson); }

  setCommunes(geojson) {
    this._setGeo('communes', geojson || EMPTY);
    this.selected = null;
  }

  /** colors : Map code -> couleur (ou null pour transparent). */
  setColors(src, colors) {
    for (const id of this.statesSet[src]) this.map.setFeatureState({ source: src, id }, { fill: null });
    this.statesSet[src].clear();
    for (const [code, col] of colors) {
      const id = this.ids[src].get(code);
      if (id == null || !col) continue;
      this.map.setFeatureState({ source: src, id }, { fill: col });
      this.statesSet[src].add(id);
    }
  }

  setFillOpacity(src, base) {
    this.map.setPaintProperty(`${src}-fill`, 'fill-opacity',
      ['case', ['boolean', ['feature-state', 'hover'], false], Math.min(1, base + 0.15), base]);
  }

  setCurrentDep(code) {
    if (this.currentDep != null) this.map.setFeatureState({ source: 'deps', id: this.currentDep }, { current: false });
    this.currentDep = code != null ? this.ids.deps.get(code) : null;
    if (this.currentDep != null) this.map.setFeatureState({ source: 'deps', id: this.currentDep }, { current: true });
  }

  setSelectedCommune(code) {
    if (this.selected != null) this.map.setFeatureState({ source: 'communes', id: this.selected }, { selected: false });
    this.selected = code != null ? this.ids.communes.get(code) ?? null : null;
    if (this.selected != null) this.map.setFeatureState({ source: 'communes', id: this.selected }, { selected: true });
  }

  setPoints(fc) {
    this.map.getSource('points').setData(fc || EMPTY);
  }

  setVisible(layer, on) {
    if (this.map.getLayer(layer)) this.map.setLayoutProperty(layer, 'visibility', on ? 'visible' : 'none');
  }

  fit(bbox, opts = {}) {
    if (!bbox) return;
    this.map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 40, duration: 700, maxZoom: 13, ...opts });
  }

  featureBBox(src, code) {
    const id = this.ids[src].get(code);
    if (id == null) return null;
    const f = this.feats[src][id];
    if (!f) return null;
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const walk = (c) => {
      if (typeof c[0] === 'number') {
        b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]);
        b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
      } else c.forEach(walk);
    };
    walk(f.geometry.coordinates);
    return b;
  }

  popup(lngLat, node) {
    this.closePopup();
    this._popup = new maplibregl.Popup({ maxWidth: '360px', closeOnClick: true }).setLngLat(lngLat).setDOMContent(node).addTo(this.map);
  }

  closePopup() {
    this._popup?.remove();
    this._popup = null;
  }

  resize() {
    this.map?.resize();
  }
}
