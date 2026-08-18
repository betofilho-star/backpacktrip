// =========================================================================
// geo.js — geolocalizzazione, distanze, deep link di navigazione,
// logica "dove devo andare adesso".
// =========================================================================

export function haversine(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some((v) => v === undefined || v === null || Number.isNaN(v))) return null;
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c; // meters
}

export function formatDistance(m) {
  if (m === null || m === undefined) return "—";
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}

export function estimateWalkMinutes(meters) {
  if (meters === null) return null;
  return Math.max(1, Math.round(meters / 80)); // ~4.8 km/h
}

let watchId = null;
let lastPosition = null;
const listeners = new Set();

export function getLastPosition() {
  return lastPosition;
}

export function onPosition(fn) {
  listeners.add(fn);
  if (lastPosition) fn(lastPosition);
  return () => listeners.delete(fn);
}

export function startWatch() {
  if (watchId !== null || !("geolocation" in navigator)) return;
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      lastPosition = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, ts: Date.now() };
      listeners.forEach((fn) => fn(lastPosition));
    },
    (err) => console.warn("Geolocation error", err),
    { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 }
  );
}

export function getPositionOnce() {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        lastPosition = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, ts: Date.now() };
        resolve(lastPosition);
      },
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}

/** Costruisce un deep link Google Maps. mode: transit|walking|driving|bicycling */
export function googleMapsLink({ lat, lng, name }, mode = "transit") {
  const dest = lat && lng ? `${lat},${lng}` : encodeURIComponent(name || "");
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=${mode}`;
}

export function googleMapsStationLink(stationName, mode = "transit") {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(stationName)}&travelmode=${mode}`;
}

/**
 * Determina la prossima attività non completata a partire da ora/data,
 * scandendo la città attiva (o quella la cui finestra di date comprende oggi).
 */
export function findActiveCity(trip, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const confirmed = trip.cities.filter((c) => c.status === "confirmed" && c.days.length);
  let active = confirmed.find((c) => {
    const start = c.arrival_date || c.days[0]?.date;
    const end = c.departure_date || c.days[c.days.length - 1]?.date;
    return start && end && today >= start && today <= end;
  });
  if (!active) {
    // fallback: prossima città futura, altrimenti l'ultima confermata
    active = confirmed.find((c) => (c.arrival_date || "") >= today) || confirmed[confirmed.length - 1] || confirmed[0];
  }
  return active || null;
}

export function findNextActivity(city, now = new Date()) {
  if (!city) return null;
  const todayStr = now.toISOString().slice(0, 10);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  for (const day of city.days) {
    if (day.date < todayStr) continue;
    for (const activity of day.activities) {
      if (activity.visited) continue;
      if (day.date === todayStr) {
        const [h, m] = (activity.time || "23:59").split(":").map(Number);
        if (h * 60 + m < nowMinutes - 60) continue; // skip if far in the past today (allow 1h grace)
      }
      return { day, activity };
    }
  }
  return null;
}

export function transportModeToGoogle(mode) {
  if (!mode) return "transit";
  const m = mode.toLowerCase();
  if (m.includes("piedi") || m.includes("walk")) return "walking";
  if (m.includes("bici") || m.includes("bike")) return "bicycling";
  if (m.includes("auto") || m.includes("car") || m.includes("taxi")) return "driving";
  return "transit";
}
