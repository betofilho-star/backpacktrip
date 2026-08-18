// =========================================================================
// db.js — livello di persistenza offline (IndexedDB)
// Un unico documento "trip" (schema.js) + uno store separato per i
// biglietti digitali (blob base64) + uno store per le impostazioni.
// =========================================================================

const DB_NAME = "europe-travel-companion";
const DB_VERSION = 1;
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("trips")) db.createObjectStore("trips", { keyPath: "id" });
      if (!db.objectStoreNames.contains("tickets")) db.createObjectStore("tickets", { keyPath: "id" });
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
      if (!db.objectStoreNames.contains("nearby_cache")) db.createObjectStore("nearby_cache", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(storeName, mode = "readonly") {
  return openDB().then((db) => db.transaction(storeName, mode).objectStore(storeName));
}

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const DB = {
  async getTrip(id) {
    const store = await tx("trips");
    return wrap(store.get(id));
  },
  async getActiveTripId() {
    const store = await tx("settings");
    const rec = await wrap(store.get("activeTripId"));
    return rec ? rec.value : null;
  },
  async setActiveTripId(id) {
    const store = await tx("settings", "readwrite");
    return wrap(store.put({ key: "activeTripId", value: id }));
  },
  async listTrips() {
    const store = await tx("trips");
    return wrap(store.getAll());
  },
  async saveTrip(tripDoc) {
    // tripDoc: { trip: {...} } — we store keyed by trip.id
    const record = { id: tripDoc.trip.id, ...tripDoc };
    const store = await tx("trips", "readwrite");
    await wrap(store.put(record));
    await DB.setActiveTripId(tripDoc.trip.id);
    return record;
  },
  async deleteTrip(id) {
    const store = await tx("trips", "readwrite");
    return wrap(store.delete(id));
  },

  async getSetting(key, fallback = null) {
    const store = await tx("settings");
    const rec = await wrap(store.get(key));
    return rec ? rec.value : fallback;
  },
  async setSetting(key, value) {
    const store = await tx("settings", "readwrite");
    return wrap(store.put({ key, value }));
  },

  async saveTicket(ticket) {
    // ticket: { id, category, filename, mimeType, dataUrl, cityId, dayDate, activityId, createdAt }
    const store = await tx("tickets", "readwrite");
    return wrap(store.put(ticket));
  },
  async getTicket(id) {
    const store = await tx("tickets");
    return wrap(store.get(id));
  },
  async listTickets() {
    const store = await tx("tickets");
    return wrap(store.getAll());
  },
  async deleteTicket(id) {
    const store = await tx("tickets", "readwrite");
    return wrap(store.delete(id));
  },

  async cacheNearby(key, value) {
    const store = await tx("nearby_cache", "readwrite");
    return wrap(store.put({ key, value, ts: Date.now() }));
  },
  async getCachedNearby(key, maxAgeMs = 1000 * 60 * 30) {
    const store = await tx("nearby_cache");
    const rec = await wrap(store.get(key));
    if (!rec) return null;
    if (Date.now() - rec.ts > maxAgeMs) return null;
    return rec.value;
  },
};
