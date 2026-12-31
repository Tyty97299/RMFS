/** Geodesy helpers. Local tangent-plane physics uses metres and WGS84 mean radius. */
export const R_EARTH = 6371008.8;
export const M_TO_FT = 3.280839895;
export const FT_TO_M = 0.3048;
export const KT_TO_MS = 0.514444444;
export const NM_TO_M = 1852;
export const MS_TO_FPM = 196.850394;
export const G0 = 9.80665;

export const toRad = (d) => (d * Math.PI) / 180;
export const toDeg = (r) => (r * 180) / Math.PI;
export const wrap360 = (d) => ((d % 360) + 360) % 360;
export const wrap180 = (d) => {
  const x = wrap360(d);
  return x > 180 ? x - 360 : x;
};
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Destination point from (lat, lon) along bearing (deg true) for distance (m). */
export function destinationPoint(lat, lon, bearingDeg, distanceM) {
  const φ1 = toRad(lat);
  const λ1 = toRad(lon);
  const θ = toRad(bearingDeg);
  const δ = distanceM / R_EARTH;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: (φ2 * 180) / Math.PI, lon: (((λ2 * 180) / Math.PI + 540) % 360) - 180 };
}

/** Great-circle distance in metres. */
export function haversineM(lat1, lon1, lat2, lon2) {
  const φ1 = toRad(lat1), φ2 = toRad(lat2);
  const dφ = φ2 - φ1;
  const dλ = toRad(lon2 - lon1);
  const a = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}
export const haversineNm = (lat1, lon1, lat2, lon2) => haversineM(lat1, lon1, lat2, lon2) / NM_TO_M;

/** Initial great-circle bearing (deg true). */
export function initialBearing(lat1, lon1, lat2, lon2) {
  const φ1 = toRad(lat1), φ2 = toRad(lat2), dλ = toRad(lon2 - lon1);
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return wrap360(toDeg(Math.atan2(y, x)));
}

/** Local tangent plane (equirectangular) offsets relative to anchor {lat, lon}. */
export function latLonToLocal(lat, lon, anchor) {
  const north = toRad(lat - anchor.lat) * R_EARTH;
  const east = toRad(lon - anchor.lon) * R_EARTH * Math.cos(toRad(anchor.lat));
  return { n: north, e: east };
}
export function localToLatLon(n, e, anchor) {
  const lat = anchor.lat + toDeg(n / R_EARTH);
  const lon = anchor.lon + toDeg(e / (R_EARTH * Math.cos(toRad(anchor.lat))));
  return { lat, lon };
}

/** Points along a great circle between two coordinates. */
export function greatCirclePoints(lat1, lon1, lat2, lon2, count = 64) {
  const φ1 = toRad(lat1), λ1 = toRad(lon1), φ2 = toRad(lat2), λ2 = toRad(lon2);
  const d = 2 * Math.asin(Math.sqrt(Math.sin((φ2 - φ1) / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin((λ2 - λ1) / 2) ** 2));
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const f = i / count;
    if (d < 1e-9) {
      pts.push([lat1, lon1]);
      continue;
    }
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);
    pts.push([toDeg(Math.atan2(z, Math.sqrt(x * x + y * y))), toDeg(Math.atan2(y, x))]);
  }
  return pts;
}

export function formatLatLon(lat, lon) {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(3)}°${ns} ${Math.abs(lon).toFixed(3)}°${ew}`;
}

export function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return "—";
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

export function estimateFlightMinutes(distanceNm, cruiseKt = 460) {
  if (!Number.isFinite(distanceNm)) return 0;
  const cruise = Math.max(600, distanceNm - 35);
  return (cruise / cruiseKt) * 60 + 22;
}
