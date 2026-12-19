import { boundingBox } from './geo.js';

const L = window.L;
const FRANCE_VIEW = { center: [46.6, 2.4], zoom: 6 };

function wmtsIgn(layer, format, maxZoom) {
  return L.tileLayer(
    'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
      `&LAYER=${layer}&STYLE=normal&TILEMATRIXSET=PM&FORMAT=${format}` +
      '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
    {
      maxZoom,
      attribution: '<a href="https://www.ign.fr/" target="_blank" rel="noopener">IGN</a>-F / Géoplateforme',
    },
  );
}

/**
 * Carte Leaflet : point de départ (déplaçable), cercle de recherche et
 * résultats dessinés sur un calque canvas.
 *
 * handlers : { onPickStart(latlng), onSelect(result), popupContent(result) }
 */
export class MapView {
  constructor(element, handlers) {
    this.handlers = handlers;
    this.map = L.map(element, { zoomControl: false }).setView(FRANCE_VIEW.center, FRANCE_VIEW.zoom);
    L.control.zoom({ position: 'topright', zoomInTitle: 'Zoomer', zoomOutTitle: 'Dézoomer' }).addTo(this.map);

    const bases = {
      'Plan IGN': wmtsIgn('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'image/png', 19),
      OpenStreetMap: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a>',
      }),
      'Photographies aériennes': wmtsIgn('ORTHOIMAGERY.ORTHOPHOTOS', 'image/jpeg', 19),
    };
    bases['Plan IGN'].addTo(this.map);
    L.control.layers(bases, null, { position: 'topright' }).addTo(this.map);
    L.control.scale({ imperial: false, position: 'bottomright' }).addTo(this.map);

    this.renderer = L.canvas({ padding: 0.4, tolerance: 5 });
    this.resultsLayer = L.layerGroup().addTo(this.map);
    this.markers = new Map();
    this.selectedId = null;
    this.startMarker = null;
    this.radiusCircle = null;
    this.accuracyCircle = null;
    this.picking = false;

    this.map.on('click', (e) => {
      if (!this.picking) return;
      this.setPicking(false);
      this.handlers.onPickStart(e.latlng);
    });
    // En mode choix, un clic sur un résultat définit le départ au lieu d'ouvrir sa fiche.
    this.map.on('popupopen', (e) => {
      if (this.picking) this.map.closePopup(e.popup);
    });
    // Clic droit, ou appui long sur écran tactile.
    this.map.on('contextmenu', (e) => this.handlers.onPickStart(e.latlng));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.picking) this.setPicking(false);
    });
  }

  setPicking(on) {
    if (on) this.map.closePopup();
    this.picking = on;
    this.map.getContainer().classList.toggle('is-picking', on);
    this.handlers.onPickingChange?.(on);
  }

  setStart(lat, lon, radiusKm, { accuracy } = {}) {
    const latlng = [lat, lon];
    if (!this.startMarker) {
      this.startMarker = L.marker(latlng, {
        draggable: true,
        autoPan: true,
        zIndexOffset: 1000,
        title: 'Point de départ (déplaçable)',
        icon: L.divIcon({ className: 'start-icon', html: '<span></span>', iconSize: [30, 42], iconAnchor: [15, 40] }),
      }).addTo(this.map);
      this.startMarker.on('dragend', () => this.handlers.onPickStart(this.startMarker.getLatLng()));
    } else {
      this.startMarker.setLatLng(latlng);
    }

    if (!this.radiusCircle) {
      this.radiusCircle = L.circle(latlng, {
        radius: radiusKm * 1000,
        interactive: false,
        color: '#dc2626',
        weight: 2,
        dashArray: '6 6',
        fillColor: '#dc2626',
        fillOpacity: 0.04,
      }).addTo(this.map);
    } else {
      this.radiusCircle.setLatLng(latlng).setRadius(radiusKm * 1000);
    }

    if (this.accuracyCircle) {
      this.accuracyCircle.remove();
      this.accuracyCircle = null;
    }
    if (accuracy && accuracy > 15) {
      this.accuracyCircle = L.circle(latlng, {
        radius: accuracy,
        interactive: false,
        stroke: false,
        fillColor: '#2563eb',
        fillOpacity: 0.18,
      }).addTo(this.map);
    }
  }

  setRadius(radiusKm) {
    this.radiusCircle?.setRadius(radiusKm * 1000);
  }

  fitRadius(lat, lon, radiusKm) {
    const b = boundingBox(lat, lon, radiusKm);
    this.map.fitBounds(
      [
        [b.minLat, b.minLon],
        [b.maxLat, b.maxLon],
      ],
      { padding: [24, 24], maxZoom: 15 },
    );
  }

  showResults(results, colorFor) {
    this.resultsLayer.clearLayers();
    this.markers.clear();
    // Les plus pertinents sont dessinés en dernier, donc au-dessus.
    for (let i = results.length - 1; i >= 0; i--) {
      const r = results[i];
      const marker = L.circleMarker([r.item.lat, r.item.lon], {
        renderer: this.renderer,
        radius: 6,
        color: '#ffffff',
        weight: 1.5,
        fillColor: colorFor(r.item),
        fillOpacity: 0.92,
      });
      marker.baseColor = colorFor(r.item);
      marker.bindTooltip(r.item.name, { direction: 'top', offset: [0, -6] });
      marker.bindPopup(() => this.handlers.popupContent(r), { maxWidth: 300 });
      marker.on('click', (e) => {
        // L'ouverture de la fiche stoppe la propagation : la carte ne reçoit pas ce clic.
        if (this.picking) {
          this.setPicking(false);
          this.handlers.onPickStart(e.latlng);
          return;
        }
        this.handlers.onSelect(r, { fromMap: true });
      });
      marker.addTo(this.resultsLayer);
      this.markers.set(r.item.id, marker);
    }
    if (this.selectedId && !this.markers.has(this.selectedId)) this.selectedId = null;
    this.highlight(this.selectedId);
  }

  highlight(id) {
    const prev = this.selectedId && this.markers.get(this.selectedId);
    if (prev) prev.setStyle({ radius: 6, color: '#ffffff', weight: 1.5 });
    this.selectedId = id;
    const marker = id && this.markers.get(id);
    if (marker) {
      marker.setStyle({ radius: 9, color: '#111827', weight: 3 });
      marker.bringToFront();
    }
  }

  focus(result) {
    const marker = this.markers.get(result.item.id);
    this.highlight(result.item.id);
    const zoom = Math.max(this.map.getZoom(), 13);
    this.map.flyTo([result.item.lat, result.item.lon], zoom, { duration: 0.6 });
    if (!marker) return;
    // flyTo ne déclenche pas toujours « moveend » si la vue ne change pas.
    let opened = false;
    const open = () => {
      if (opened) return;
      opened = true;
      marker.openPopup();
    };
    this.map.once('moveend', open);
    setTimeout(open, 900);
  }

  closePopup() {
    this.map.closePopup();
  }

  invalidateSize() {
    this.map.invalidateSize();
  }
}
