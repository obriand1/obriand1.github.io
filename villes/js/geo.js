const EARTH_RADIUS_KM = 6371.0088;
const toRad = (d) => (d * Math.PI) / 180;

/** Distance orthodromique en kilomètres. */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Cap initial de 1 vers 2, en degrés (0 = nord). */
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
export const compass = (deg) => COMPASS[Math.round(deg / 45) % 8];

/** Boîte englobante (un peu large) d'un cercle, pour un pré-filtrage rapide. */
export function boundingBox(lat, lon, radiusKm) {
  const dLat = radiusKm / 111.2;
  const dLon = radiusKm / (111.2 * Math.max(0.01, Math.cos(toRad(lat))));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLon: lon - dLon, maxLon: lon + dLon };
}

/** Le cercle (lat, lon, r) est-il entièrement contenu dans le cercle c ? */
export function circleContains(c, lat, lon, radiusKm) {
  return haversine(c.lat, c.lon, lat, lon) + radiusKm <= c.radius + 1e-6;
}

const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

export function formatDistance(km) {
  if (km < 1) return `${nf0.format(Math.round(km * 1000 / 10) * 10)} m`;
  if (km < 10) return `${nf1.format(km)} km`;
  return `${nf0.format(km)} km`;
}

export const formatInt = (n) => nf0.format(n);
export const formatKm = (km) => nf1.format(km);

/** Index spatial en grille pour retrouver la commune la plus proche d'un point. */
export class GridIndex {
  constructor(items, cellDeg = 0.1) {
    this.cell = cellDeg;
    this.cells = new Map();
    for (const it of items) {
      const key = this.key(it.lat, it.lon);
      let list = this.cells.get(key);
      if (!list) this.cells.set(key, (list = []));
      list.push(it);
    }
  }

  key(lat, lon) {
    return `${Math.floor(lat / this.cell)}:${Math.floor(lon / this.cell)}`;
  }

  nearest(lat, lon, maxRing = 4) {
    const ci = Math.floor(lat / this.cell);
    const cj = Math.floor(lon / this.cell);
    let best = null;
    let bestD = Infinity;
    for (let ring = 1; ring <= maxRing; ring++) {
      for (let i = ci - ring; i <= ci + ring; i++) {
        for (let j = cj - ring; j <= cj + ring; j++) {
          const list = this.cells.get(`${i}:${j}`);
          if (!list) continue;
          for (const it of list) {
            const d = haversine(lat, lon, it.lat, it.lon);
            if (d < bestD) {
              bestD = d;
              best = it;
            }
          }
        }
      }
      // Un résultat trouvé au rang r peut encore être battu au rang r + 1 : on fait un tour de plus.
      if (best && ring >= 2) break;
    }
    return best ? { item: best, distance: bestD } : null;
  }
}
