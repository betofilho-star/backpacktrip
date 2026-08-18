// =========================================================================
// importExport.js — import JSON/CSV/XLSX, validazione, merge città,
// esportazione dell'intero viaggio.
// =========================================================================
import { validateImport, newId } from "./schema.js";

/** Legge un File come testo */
function readAsText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsText(file);
  });
}

/** Parser CSV minimale (supporta virgolette, virgole, newline dentro celle) */
export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c === "\r") { /* ignore */ }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).filter((r) => r.some((c) => c !== "")).map((r) => {
    const obj = {};
    headers.forEach((h, i) => (obj[h] = (r[i] || "").trim()));
    return obj;
  });
}

/** Converte righe "flat" (CSV/XLSX) nello schema trip.cities[] */
export function flatRowsToCities(rows) {
  const citiesById = new Map();
  for (const r of rows) {
    const cityId = (r.city_id || r.city || "città").toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (!citiesById.has(cityId)) {
      citiesById.set(cityId, {
        id: cityId,
        city: r.city || cityId,
        country: r.country || "",
        status: "confirmed",
        arrival_date: null,
        departure_date: null,
        hotel: r.hotel_name ? {
          name: r.hotel_name,
          address: r.hotel_address || "",
          latitude: parseFloat(r.hotel_lat) || null,
          longitude: parseFloat(r.hotel_lng) || null,
        } : null,
        transfer_out: null,
        days: [],
      });
    }
    const city = citiesById.get(cityId);
    if (!r.date) continue;
    let day = city.days.find((d) => d.date === r.date);
    if (!day) { day = { date: r.date, activities: [] }; city.days.push(day); }
    day.activities.push({
      id: newId("act"),
      time: r.time || "",
      name: r.name || "Attività",
      latitude: parseFloat(r.lat) || null,
      longitude: parseFloat(r.lng) || null,
      address: r.address || "",
      duration_minutes: parseInt(r.duration_minutes) || null,
      ticket: r.ticket_required === "true" || r.ticket_price ? {
        required: r.ticket_required === "true" || !!r.ticket_price,
        price: parseFloat(r.ticket_price) || 0,
        notes: r.ticket_notes || "",
      } : null,
      transport: r.transport_mode ? {
        mode: r.transport_mode, line: r.transport_line || "",
        from: r.transport_from || "", to: r.transport_to || "",
      } : null,
      description: r.description || "",
      tips: r.tips ? r.tips.split("|").map((t) => t.trim()).filter(Boolean) : [],
      visited: false,
      ticket_id: null,
    });
  }
  for (const city of citiesById.values()) {
    city.days.sort((a, b) => a.date.localeCompare(b.date));
    city.arrival_date = city.days[0]?.date || null;
    city.departure_date = city.days[city.days.length - 1]?.date || null;
  }
  return Array.from(citiesById.values());
}

let sheetJsLoadPromise = null;
function loadSheetJS() {
  if (window.XLSX) return Promise.resolve();
  if (sheetJsLoadPromise) return sheetJsLoadPromise;
  sheetJsLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Impossibile caricare il modulo XLSX (serve connessione internet la prima volta)."));
    document.head.appendChild(s);
  });
  return sheetJsLoadPromise;
}

/**
 * Determina il tipo di file e restituisce { cities, errors, summary }
 * pronto per la schermata di validazione.
 */
export async function parseImportFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".json")) {
    const text = await readAsText(file);
    let obj;
    try { obj = JSON.parse(text); } catch (e) { return { ok: false, errors: ["File JSON non valido: " + e.message] }; }
    return validateImport(obj);
  }
  if (name.endsWith(".csv")) {
    const text = await readAsText(file);
    const rows = parseCSV(text);
    const cities = flatRowsToCities(rows);
    return validateImport({ cities });
  }
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    await loadSheetJS();
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, { type: "array" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = window.XLSX.utils.sheet_to_json(sheet, { defval: "" });
    const cities = flatRowsToCities(rows);
    return validateImport({ cities });
  }
  return { ok: false, errors: ["Formato file non supportato. Usa JSON, CSV o XLSX."] };
}

/** Applica le città validate al trip corrente secondo la strategia scelta */
export function applyCitiesToTrip(trip, newCities, strategy = "merge") {
  for (const nc of newCities) {
    const idx = trip.cities.findIndex((c) => c.id === nc.id);
    if (idx === -1) {
      trip.cities.push(nc);
      continue;
    }
    if (strategy === "replace") {
      trip.cities[idx] = nc;
    } else if (strategy === "copy") {
      nc.id = nc.id + "-copy-" + Date.now().toString(36);
      nc.city = nc.city + " (copia)";
      trip.cities.push(nc);
    } else {
      // merge: unisci i giorni per data, aggiungi attività senza duplicare hotel/status esistenti
      const existing = trip.cities[idx];
      existing.status = "confirmed";
      if (nc.hotel) existing.hotel = nc.hotel;
      if (nc.transfer_out) existing.transfer_out = nc.transfer_out;
      if (nc.arrival_date) existing.arrival_date = nc.arrival_date;
      if (nc.departure_date) existing.departure_date = nc.departure_date;
      for (const day of nc.days) {
        const existingDay = existing.days.find((d) => d.date === day.date);
        if (existingDay) existingDay.activities.push(...day.activities);
        else existing.days.push(day);
      }
      existing.days.sort((a, b) => a.date.localeCompare(b.date));
    }
  }
  return trip;
}

export function exportTripAsFile(tripDoc) {
  const blob = new Blob([JSON.stringify(tripDoc, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${tripDoc.trip.id || "viaggio"}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
