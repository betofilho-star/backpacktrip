import { DB } from "./db.js";
import { defaultTrip, newId, validateImport, ensureBudget } from "./schema.js";
import * as Geo from "./geo.js";
import { fetchWeather, weatherDescription, rainChanceAt } from "./weather.js";
import { parseImportFile, applyCitiesToTrip, exportTripAsFile } from "./importExport.js";
import * as Sync from "./sync.js";

// ============================================================= STATE =====
const state = {
  trip: null,
  theme: "dark",
  activeCityId: null,
  weather: null,
  weatherCityId: null,
  pendingImport: null,
  importStrategies: {},
  autoGuide: false,
  notifiedActivityIds: new Set(),
  arrivalPromptShownFor: null,
  nearbyFilter: "ristoranti",
  nearbyResults: null,
  mapFilter: "all",
  leafletMap: null,
  syncConfig: null,
  syncCode: null,
  syncStatus: "disconnected", // disconnected | connecting | connected | error
  lastPushedSignature: null,
};

const CITY_COLORS = { berlin: "#C9A227", prague: "#4C8C82", vienna: "#8E7BC9" };
const CATEGORY_ICONS = { aerei: "✈️", treni: "🚆", trasporti_pubblici: "🚇", musei: "🏛️", attrazioni: "🎟️", tour: "🧭" };

const BUDGET_CATEGORIES = {
  alloggio: { label: "Alloggio", icon: "🏨", color: "#C9A227" },
  trasporti: { label: "Trasporti", icon: "🚆", color: "#4C8C82" },
  cibo: { label: "Cibo & bevande", icon: "🍽️", color: "#8E7BC9" },
  attivita: { label: "Attività & biglietti", icon: "🎟️", color: "#B4483D" },
  shopping: { label: "Shopping", icon: "🛍️", color: "#5B8DEF" },
  altro: { label: "Altro", icon: "💶", color: "#9AA0A8" },
};
const PAYERS = { io: "Io", partner: "Partner", insieme: "Condiviso" };

// ============================================================= INIT ======
async function init() {
  state.theme = await DB.getSetting("theme", "dark");
  document.documentElement.setAttribute("data-theme", state.theme);

  let activeId = await DB.getActiveTripId();
  let record = activeId ? await DB.getTrip(activeId) : null;
  if (!record) {
    record = defaultTrip();
    await DB.saveTrip(record);
  }
  state.trip = record.trip;
  ensureBudget(state.trip); // migrazione: garantisce trip.budget anche su viaggi salvati prima di questa versione

  state.syncConfig = await DB.getSetting("syncConfig", null);
  state.syncCode = await DB.getSetting("syncCode", null);
  if (state.syncConfig && state.syncCode) {
    startSync(state.syncCode, { silent: true });
  }

  Geo.startWatch();
  Geo.onPosition(() => { if (location.hash === "#/today") softRerender(); checkAutoGuide(); });

  window.addEventListener("hashchange", () => render());
  document.body.addEventListener("click", onAppClick);
  document.body.addEventListener("submit", onAppSubmit);
  document.body.addEventListener("change", onAppChange);

  if (!location.hash) location.hash = "#/home";
  render();
  setInterval(checkAutoGuide, 30000);
}

function softRerender() {
  // lightweight refresh of "today" distance/time chips without full re-render disruption
  if (location.hash === "#/today") render();
}

// ============================================================= ROUTER ====
function render() {
  const hash = location.hash || "#/home";
  const [route, ...parts] = hash.split("/").filter(Boolean); // "#","home"
  const seg = hash.replace(/^#\//, "").split("/");
  const app = document.getElementById("app");

  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", hash.startsWith(b.dataset.route));
  });

  let html = "";
  switch (seg[0]) {
    case "home": html = viewHome(); break;
    case "city": html = viewCity(seg[1]); break;
    case "today": html = viewToday(); break;
    case "map": html = viewMap(); break;
    case "tickets": html = viewTickets(); break;
    case "nearby": html = viewNearby(); break;
    case "budget": html = viewBudget(); break;
    case "import": html = viewImport(); break;
    case "add-city": html = viewAddCity(); break;
    case "add-activity": html = viewAddActivity(seg[1], seg[2]); break;
    case "settings": html = viewSettings(); break;
    default: html = viewHome();
  }
  app.innerHTML = html;

  if (seg[0] === "map") initLeafletMap();
  if (seg[0] === "nearby") maybeLoadNearby();
  if (seg[0] === "today") loadWeatherForToday();
  if (seg[0] === "tickets") renderTicketsList();
}

function nav(route) { location.hash = route; }

// ============================================================= HELPERS ===
function fmtDate(d) {
  if (!d) return "da definire";
  const dt = new Date(d + "T00:00:00");
  return dt.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
}
function fmtDateShort(d) {
  if (!d) return "—";
  const dt = new Date(d + "T00:00:00");
  return dt.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit" });
}
function toast(msg) {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
function closeModal() { document.getElementById("modal-root").innerHTML = ""; }
function openModal(innerHtml, opts = {}) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal-sheet ${opts.centered ? "centered" : ""}" data-stop>
      <div class="modal-handle"></div>
      ${innerHtml}
    </div>
  </div>`;
}
async function persist() {
  await DB.saveTrip({ trip: state.trip });
  schedulePush();
}
async function persistLocalOnly() {
  await DB.saveTrip({ trip: state.trip });
}

// ============================================================= SYNC ======
let pushTimer = null;
function schedulePush() {
  if (!state.syncCode || state.syncStatus !== "connected") return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const sig = JSON.stringify(state.trip);
    if (sig === state.lastPushedSignature) return;
    state.lastPushedSignature = sig;
    try { await Sync.push(state.trip); } catch (e) { console.warn("push fallito", e); }
  }, 1200);
}

function handleRemoteUpdate(remoteTrip) {
  const sig = JSON.stringify(remoteTrip);
  if (sig === state.lastPushedSignature) return; // eco del nostro stesso invio
  state.lastPushedSignature = sig;
  state.trip = remoteTrip;
  ensureBudget(state.trip);
  persistLocalOnly();
  toast("Viaggio aggiornato da un altro dispositivo");
  render();
}

async function startSync(code, opts = {}) {
  if (!state.syncConfig) { if (!opts.silent) toast("Configura prima Firebase in Impostazioni"); return; }
  state.syncStatus = "connecting";
  if (!opts.silent) render();
  try {
    const handle = await Sync.connect(state.syncConfig, code, {
      onRemoteUpdate: handleRemoteUpdate,
      onStatus: (s) => { state.syncStatus = s; if (location.hash === "#/settings") render(); },
    });
    state.syncCode = code;
    await DB.setSetting("syncCode", code);
    const exists = await handle.exists();
    if (!exists) {
      // nessun viaggio condiviso con questo codice: questo dispositivo diventa l'origine
      await Sync.push(state.trip);
      state.lastPushedSignature = JSON.stringify(state.trip);
    }
    if (!opts.silent) toast("Sincronizzazione attiva — codice " + code);
  } catch (e) {
    console.error(e);
    state.syncStatus = "error";
    toast("Errore di connessione: " + e.message);
  }
  render();
}

function stopSync() {
  Sync.disconnect();
  state.syncCode = null;
  state.syncStatus = "disconnected";
  DB.setSetting("syncCode", null);
  render();
}

function syncStatusLabel(s) {
  return { disconnected: "Non connesso", connecting: "Connessione…", connected: "● Connesso — sincronizzato in tempo reale", error: "Errore di connessione" }[s] || s;
}

function findCity(id) { return state.trip.cities.find((c) => c.id === id); }
function findActivity(actId) {
  for (const c of state.trip.cities) for (const d of c.days) {
    const a = d.activities.find((x) => x.id === actId);
    if (a) return { city: c, day: d, activity: a };
  }
  return null;
}

// ============================================================= HOME ======
function viewHome() {
  const trip = state.trip;
  const activeCity = Geo.findActiveCity(trip);
  const nextInfo = activeCity ? Geo.findNextActivity(activeCity) : null;

  const stops = [];
  stops.push({ type: "endpoint", label: trip.start_location + " / partenza" });
  trip.cities.forEach((c) => {
    stops.push({ type: "city", city: c, isActive: activeCity && c.id === activeCity.id });
  });
  stops.push({ type: "endpoint", label: "Ritorno a " + trip.start_location });

  const railHtml = stops.map((s) => {
    if (s.type === "endpoint") {
      return `<div class="rail-stop"><div class="rail-dot"></div><div class="rail-label mono">${s.label}</div></div>`;
    }
    const c = s.city;
    const done = c.days.length && c.days.every((d) => d.activities.every((a) => a.visited));
    const cls = ["rail-stop", "is-city"];
    if (s.isActive) cls.push("is-active");
    if (done) cls.push("is-done");
    if (c.status === "placeholder") cls.push("is-placeholder");
    return `<div class="${cls.join(" ")}">
      <div class="rail-dot"></div>
      <button class="rail-city-btn" data-action="nav" data-route="#/city/${c.id}">
        <div>
          <div class="rail-city-name">${c.city}</div>
          <div class="rail-city-dates">${c.status === "placeholder" ? "Date da definire" : fmtDateShort(c.arrival_date) + " – " + fmtDateShort(c.departure_date)}</div>
        </div>
        <span class="rail-city-badge ${c.status}">${c.status === "placeholder" ? "Da importare" : "Confermato"}</span>
      </button>
      ${c.transfer_out ? `<div class="rail-transfer">↳ ${c.transfer_out.mode || "trasferimento"}${c.transfer_out.arrival_station ? " verso " + c.transfer_out.arrival_station : ""} · ${fmtDateShort(c.transfer_out.date)}${c.transfer_out.departure_time ? " " + c.transfer_out.departure_time : ""}</div>` : ""}
    </div>`;
  }).join("");

  const hotel = activeCity?.hotel;

  return `
  <div class="topbar">
    <div><div class="eyebrow">Il mio viaggio</div><h1 class="display">${trip.name}</h1></div>
    <button class="icon-btn" data-action="nav" data-route="#/settings" aria-label="Impostazioni">⚙︎</button>
  </div>

  <div class="section">
    <button class="btn-primary-big" data-action="nav" data-route="#/today">
      <span class="btn-icon">🧭</span>
      <span>DOVE DEVO ANDARE ADESSO?
        <small>${nextInfo ? nextInfo.activity.name + " · " + (nextInfo.activity.time || "") : (activeCity ? "Nessuna tappa in programma" : "Nessuna città attiva")}</small>
      </span>
      <span class="arrow">›</span>
    </button>
    <button class="btn-secondary-big" data-action="hotel-nav" ${hotel ? "" : "disabled"}>
      <span class="btn-icon">🏨</span>
      <span>Torna in hotel${hotel ? " — " + hotel.name : ""}</span>
    </button>
    <button class="btn-tertiary-big" data-action="nav" data-route="#/tickets">
      <span class="btn-icon">🎟️</span><span>Mostra biglietto</span>
    </button>
  </div>

  <div class="section">
    <div class="section-title">Itinerario</div>
    <div class="railline">${railHtml}</div>
  </div>

  <div class="section">
    <div class="section-title">Importa &amp; pianifica</div>
    <button class="btn-secondary-big" data-action="nav" data-route="#/import">
      <span class="btn-icon">📥</span><span>Importa itinerario (JSON · CSV · XLSX)</span>
    </button>
    <button class="btn-secondary-big" data-action="nav" data-route="#/add-city">
      <span class="btn-icon">➕</span><span>Aggiungi città manualmente</span>
    </button>
  </div>
  `;
}

// ============================================================= CITY ======
function viewCity(cityId) {
  const city = findCity(cityId);
  if (!city) return emptyState("Città non trovata", "Torna alla home.");

  if (city.status === "placeholder" || !city.days.length) {
    return `
    ${backTopbar(city.city, city.country)}
    <div class="section">
      <div class="empty-state card">
        <div class="display">Itinerario da importare</div>
        <p>Non ci sono ancora attività per ${city.city}. Chiedi al tuo assistente IA di generare il file secondo lo schema di Europe Travel Companion, oppure aggiungile manualmente.</p>
        <div class="fab-row" style="margin-top:14px;">
          <button class="btn-submit" data-action="nav" data-route="#/import">Importa itinerario</button>
        </div>
        <button class="btn-outline" style="margin-top:10px;" data-action="nav" data-route="#/add-city">Aggiungi giorni manualmente</button>
      </div>
      ${transferCard(city)}
    </div>`;
  }

  const daysHtml = city.days.map((day) => `
    <div class="day-heading">${fmtDate(day.date)} <span class="date-mono mono">${day.date}</span></div>
    ${day.activities.map((a) => activityRow(a, city, day)).join("")}
    <button class="btn-tertiary-big" data-action="nav" data-route="#/add-activity/${city.id}/${day.date}">
      <span class="btn-icon">➕</span><span>Aggiungi attività</span>
    </button>
  `).join("");

  return `
    ${backTopbar(city.city, city.country)}
    <div class="section">
      ${city.hotel ? hotelCard(city.hotel) : ""}
    </div>
    <div class="section">
      <div class="section-title">Programma</div>
      ${daysHtml}
    </div>
    <div class="section">
      <div class="section-title">Partenza da ${city.city}</div>
      ${transferCard(city)}
    </div>
  `;
}

function backTopbar(title, subtitle) {
  return `<div class="topbar">
    <button class="icon-btn" data-action="nav" data-route="#/home" aria-label="Indietro">‹</button>
    <div style="text-align:right;"><div class="eyebrow">${subtitle || ""}</div><h1 class="display">${title}</h1></div>
  </div>`;
}

function hotelCard(hotel) {
  return `<div class="card" style="margin-bottom:10px;">
    <div class="section-title" style="margin-bottom:6px;">Hotel</div>
    <div style="font-weight:600;">${hotel.name}</div>
    <div style="color:var(--text-tertiary);font-size:13px;margin-top:2px;">${hotel.address || ""}</div>
    ${hotel.latitude ? `<button class="btn-outline" style="margin-top:10px;" data-action="maps" data-lat="${hotel.latitude}" data-lng="${hotel.longitude}" data-name="${escapeAttr(hotel.name)}" data-mode="transit">Naviga verso l'hotel</button>` : ""}
  </div>`;
}
function transferCard(city) {
  const t = city.transfer_out;
  if (!t || (!t.mode && !t.arrival_station && !t.date)) {
    return `<div class="card">
      <div class="section-title" style="margin-bottom:6px;">Trasferimento in uscita</div>
      <p style="color:var(--text-tertiary);font-size:13px;margin:4px 0 10px;">Nessun trasferimento impostato per lasciare ${city.city}.</p>
      <button class="btn-outline" data-action="edit-transfer" data-city="${city.id}">➕ Aggiungi trasferimento</button>
    </div>`;
  }
  return `<div class="card">
    <div class="section-title" style="margin-bottom:6px;">Trasferimento in uscita</div>
    <div style="font-weight:600;">${t.from_station || city.city} → ${t.arrival_station || "?"}</div>
    <div class="mono" style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;">
      ${t.mode || ""} ${t.train_number ? "· Treno " + t.train_number : ""}${t.departure_time ? " · Partenza " + t.departure_time : ""}${t.date ? " · " + fmtDateShort(t.date) : ""}
    </div>
    ${t.carriage ? `<div class="mono" style="font-size:12.5px;color:var(--text-tertiary);">Carrozza ${t.carriage} · Posto ${t.seat || "—"}</div>` : ""}
    <div class="fab-row" style="margin-top:10px;">
      ${t.from_station ? `<button class="btn-outline" data-action="maps-station" data-station="${escapeAttr(t.from_station)}">Portami alla stazione</button>` : ""}
      <button class="btn-outline" data-action="edit-transfer" data-city="${city.id}">Modifica</button>
    </div>
  </div>`;
}

function editTransferModal(cityId) {
  const city = findCity(cityId);
  const t = city.transfer_out || {};
  openModal(`
    <h3 class="display">Trasferimento da ${city.city}</h3>
    <form data-form="edit-transfer" data-city="${cityId}">
      <div class="field"><label>Mezzo</label><input type="text" name="mode" value="${escapeAttr(t.mode)}" placeholder="Treno / Aereo / Bus"/></div>
      <div class="row-2">
        <div class="field"><label>Data</label><input type="date" name="date" value="${t.date || ""}"/></div>
        <div class="field"><label>Orario partenza</label><input type="time" name="departure_time" value="${t.departure_time || ""}"/></div>
      </div>
      <div class="field"><label>Stazione/aeroporto di partenza</label><input type="text" name="from_station" value="${escapeAttr(t.from_station)}"/></div>
      <div class="field"><label>Stazione/aeroporto di arrivo</label><input type="text" name="arrival_station" value="${escapeAttr(t.arrival_station)}"/></div>
      <div class="row-2">
        <div class="field"><label>Numero treno/volo</label><input type="text" name="train_number" value="${escapeAttr(t.train_number)}"/></div>
        <div class="field"><label>Durata (min)</label><input type="number" name="duration_minutes" value="${t.duration_minutes || ""}"/></div>
      </div>
      <div class="row-2">
        <div class="field"><label>Carrozza</label><input type="text" name="carriage" value="${escapeAttr(t.carriage)}"/></div>
        <div class="field"><label>Posto</label><input type="text" name="seat" value="${escapeAttr(t.seat)}"/></div>
      </div>
      <button class="btn-submit" type="submit">Salva trasferimento</button>
      ${city.transfer_out ? `<button class="btn-outline" style="margin-top:10px;" type="button" data-action="delete-transfer" data-city="${cityId}">Elimina trasferimento</button>` : ""}
    </form>
  `, { centered: true });
}

function activityRow(a, city, day) {
  const chips = [];
  if (a.transport) chips.push(`<span class="chip">${a.transport.mode}${a.transport.line ? " " + a.transport.line : ""}</span>`);
  if (a.ticket && a.ticket.required) chips.push(`<span class="chip">🎟 €${a.ticket.price ?? "?"}</span>`);
  if (a.duration_minutes) chips.push(`<span class="chip">${a.duration_minutes} min</span>`);
  if (a.visited) chips.push(`<span class="chip ok">✓ visitata</span>`);
  return `<div class="activity ${a.visited ? "is-visited" : ""}" data-action="open-activity" data-id="${a.id}">
    <div class="activity-time mono">${a.time || "—"}</div>
    <div class="activity-body">
      <div class="activity-name">${a.name}</div>
      <div class="activity-meta">${chips.join("")}</div>
    </div>
  </div>`;
}

function escapeAttr(s) { return (s || "").replace(/"/g, "&quot;"); }
function emptyState(title, sub) { return `<div class="section"><div class="empty-state"><div class="display">${title}</div><p>${sub}</p></div></div>`; }

// ============================================================= TODAY =====
function viewToday() {
  const trip = state.trip;
  const city = Geo.findActiveCity(trip);
  const now = new Date();

  if (!city) return `${backTopbar("Oggi", "")}${emptyState("Nessuna città attiva", "Importa o aggiungi un itinerario per iniziare.")}`;

  const next = Geo.findNextActivity(city, now);
  const pos = Geo.getLastPosition();
  let distance = null, mode = "transit", googleLink = "#";
  if (next && next.activity.latitude && pos) {
    distance = Geo.haversine(pos.lat, pos.lng, next.activity.latitude, next.activity.longitude);
  }
  if (next) {
    mode = Geo.transportModeToGoogle(next.activity.transport?.mode);
    googleLink = Geo.googleMapsLink({ lat: next.activity.latitude, lng: next.activity.longitude, name: next.activity.name }, mode);
  }

  const w = state.weatherCityId === city.id ? state.weather : null;
  const currentTemp = w?.current?.temperature_2m;
  const currentCode = w?.current?.weather_code;

  let rainWarning = "";
  if (next && w) {
    const [h] = (next.activity.time || "").split(":").map(Number);
    if (!Number.isNaN(h)) {
      const chance = rainChanceAt(w, next.day.date, h);
      if (chance !== null && chance >= 50) {
        rainWarning = `<div class="chip warn" style="margin-top:10px;display:inline-flex;">☔ Pioggia probabile (${chance}%) durante "${next.activity.name}"</div>`;
      }
    }
  }

  return `
  ${backTopbar("Oggi", city.city)}
  <div class="section">
    <div class="weather-strip card">
      <div class="weather-temp mono">${currentTemp !== undefined ? Math.round(currentTemp) + "°" : "—"}</div>
      <div>
        <div class="weather-desc">${currentCode !== undefined ? weatherDescription(currentCode) : "Meteo non disponibile offline"}</div>
        <div class="weather-desc" style="font-family:var(--font-mono);font-size:11px;">${city.city} · ${now.toLocaleDateString("it-IT")}</div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="stat-grid">
      <div class="stat"><div class="stat-label">Hotel</div><div class="stat-value" style="font-size:14px;">${city.hotel?.name || "—"}</div></div>
      <div class="stat"><div class="stat-label">Giorno</div><div class="stat-value" style="font-size:14px;">${fmtDate(next ? next.day.date : now.toISOString().slice(0,10))}</div></div>
    </div>
  </div>

  <div class="section">
    <div class="section-title">Prossima tappa</div>
    ${next ? `
    <div class="next-activity-card">
      <div class="eyebrow mono">${next.activity.time || "orario libero"}</div>
      <div class="next-activity-name">${next.activity.name}</div>
      <div class="route-line">
        <span>📍 ${distance !== null ? Geo.formatDistance(distance) : "posizione non disponibile"}</span>
        <span>·</span>
        <span>🚶 ${distance !== null ? Geo.estimateWalkMinutes(distance) + " min a piedi" : "—"}</span>
      </div>
      ${next.activity.transport ? `<div class="route-line"><b>${next.activity.transport.mode}</b> ${next.activity.transport.line || ""} · ${next.activity.transport.from || "?"} → ${next.activity.transport.to || "?"}</div>` : ""}
      ${rainWarning}
      <button class="btn-go" data-action="maps" data-lat="${next.activity.latitude || ""}" data-lng="${next.activity.longitude || ""}" data-name="${escapeAttr(next.activity.name)}" data-mode="${mode}">PORTAMI LÌ</button>
      <div class="fab-row" style="margin-top:10px;">
        <button class="btn-outline" data-action="open-activity" data-id="${next.activity.id}">Dettagli</button>
        <button class="btn-outline" data-action="mark-visited" data-id="${next.activity.id}">✓ Segna visitata</button>
      </div>
    </div>` : `<div class="card"><p style="color:var(--text-tertiary);margin:0;">Tutte le attività di oggi sono completate. 🎉</p></div>`}
  </div>

  <div class="section">
    <label class="checkbox-row card">
      <input type="checkbox" data-action="toggle-autoguide" ${state.autoGuide ? "checked" : ""}/>
      <span><b>Guida automatica</b><br><span style="color:var(--text-tertiary);font-size:12.5px;">Avvisa quando è ora di partire e rileva l'arrivo via GPS</span></span>
    </label>
  </div>
  `;
}

async function loadWeatherForToday() {
  const city = Geo.findActiveCity(state.trip);
  if (!city || !city.hotel?.latitude) return;
  if (state.weatherCityId === city.id && state.weather) return;
  const data = await fetchWeather(city.hotel.latitude, city.hotel.longitude);
  if (data) {
    state.weather = data;
    state.weatherCityId = city.id;
    if (location.hash === "#/today") render();
  }
}

// ============================================================= MAP =======
function viewMap() {
  const trip = state.trip;
  const chips = [{ id: "all", label: "Tutto il viaggio" }, ...trip.cities.filter((c) => c.days.length).map((c) => ({ id: c.id, label: c.city }))];
  return `
  ${backTopbar("Mappa", "")}
  <div class="section">
    <div class="filter-row">
      ${chips.map((c) => `<button class="filter-chip ${state.mapFilter === c.id ? "active" : ""}" data-action="map-filter" data-id="${c.id}">${c.label}</button>`).join("")}
    </div>
    <div id="leaflet-map"></div>
  </div>`;
}

function initLeafletMap() {
  const el = document.getElementById("leaflet-map");
  if (!el || !window.L) return;
  const map = L.map(el, { zoomControl: true }).setView([50.5, 12.5], 5);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  }).addTo(map);
  state.leafletMap = map;

  const bounds = [];
  const cities = state.trip.cities.filter((c) => state.mapFilter === "all" || c.id === state.mapFilter);
  cities.forEach((c) => {
    const color = CITY_COLORS[c.id] || "#C9A227";
    if (c.hotel?.latitude) {
      const m = L.circleMarker([c.hotel.latitude, c.hotel.longitude], { radius: 8, color, fillColor: color, fillOpacity: 1, weight: 2 }).addTo(map);
      m.bindPopup(`<b>${c.hotel.name}</b><br>Hotel`);
      bounds.push([c.hotel.latitude, c.hotel.longitude]);
    }
    c.days.forEach((day) => {
      day.activities.forEach((a) => {
        if (!a.latitude) return;
        const m = L.circleMarker([a.latitude, a.longitude], {
          radius: 6, color, fillColor: a.visited ? "#4C8C82" : color, fillOpacity: .85, weight: 1.5,
        }).addTo(map);
        m.bindPopup(`<b>${a.name}</b><br>${a.time || ""} · ${day.date}`);
        bounds.push([a.latitude, a.longitude]);
      });
    });
  });
  const pos = Geo.getLastPosition();
  if (pos) {
    L.circleMarker([pos.lat, pos.lng], { radius: 7, color: "#fff", fillColor: "#2b6cff", fillOpacity: 1, weight: 2 }).addTo(map).bindPopup("Sei qui");
    bounds.push([pos.lat, pos.lng]);
  }
  if (bounds.length) map.fitBounds(bounds, { padding: [30, 30] });
}

// ============================================================= TICKETS ===
function viewTickets() {
  return `
  ${backTopbar("Biglietti", "I miei biglietti")}
  <div class="section">
    <button class="btn-primary-big" data-action="open-upload-ticket" style="font-size:15px;padding:14px;">
      <span class="btn-icon">＋</span><span>Carica biglietto</span>
    </button>
  </div>
  <div class="section" id="tickets-list">
    <div class="empty-state">Caricamento…</div>
  </div>`;
}

async function renderTicketsList() {
  const container = document.getElementById("tickets-list");
  if (!container) return;
  const tickets = await DB.listTickets();
  if (!tickets.length) {
    container.innerHTML = `<div class="empty-state">Nessun biglietto caricato. Aggiungi PDF, immagini o QR code e associali a un'attività: appariranno automaticamente all'arrivo.</div>`;
    return;
  }
  const byCategory = {};
  tickets.forEach((t) => { (byCategory[t.category] = byCategory[t.category] || []).push(t); });
  container.innerHTML = Object.entries(byCategory).map(([cat, list]) => `
    <div class="section-title">${CATEGORY_ICONS[cat] || "🎫"} ${cat.replace("_", " ")}</div>
    ${list.map((t) => `
      <div class="ticket-card" data-action="open-ticket" data-id="${t.id}">
        ${t.mimeType?.startsWith("image") ? `<img class="ticket-thumb" src="${t.dataUrl}"/>` : `<div class="ticket-thumb" style="display:flex;align-items:center;justify-content:center;">📄</div>`}
        <div style="flex:1;min-width:0;">
          <div class="ticket-cat">${t.category.replace("_", " ")}</div>
          <div style="font-weight:600;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${t.filename}</div>
          <div style="font-size:11.5px;color:var(--text-tertiary);">${t.linkedActivityName || "Non associato"}</div>
        </div>
      </div>
    `).join("")}
  `).join("");
}

// ============================================================= BUDGET ====
function fmtMoney(n, currency) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  try { return new Intl.NumberFormat("it-IT", { style: "currency", currency: currency || "EUR" }).format(n); }
  catch { return `${n.toFixed(2)} ${currency || "EUR"}`; }
}

function viewBudget() {
  const budget = ensureBudget(state.trip);
  const expenses = budget.expenses.slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const spent = expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const total = budget.total;
  const remaining = total !== null ? total - spent : null;
  const pct = total ? Math.min(100, Math.round((spent / total) * 100)) : 0;
  const over = total !== null && spent > total;

  // per categoria
  const byCat = {};
  expenses.forEach((e) => { byCat[e.category] = (byCat[e.category] || 0) + (Number(e.amount) || 0); });
  const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([cat, amt]) => {
    const info = BUDGET_CATEGORIES[cat] || BUDGET_CATEGORIES.altro;
    const pctCat = spent ? Math.round((amt / spent) * 100) : 0;
    return `<div class="budget-cat-row">
      <div class="budget-cat-label">${info.icon} ${info.label}</div>
      <div class="budget-cat-bar"><div class="budget-cat-fill" style="width:${pctCat}%;background:${info.color};"></div></div>
      <div class="budget-cat-amt mono">${fmtMoney(amt, budget.currency)}</div>
    </div>`;
  }).join("") || `<p style="color:var(--text-tertiary);font-size:13px;">Nessuna spesa registrata.</p>`;

  // per città
  const byCity = {};
  expenses.forEach((e) => {
    const key = e.city_id || "_none";
    byCity[key] = (byCity[key] || 0) + (Number(e.amount) || 0);
  });
  const cityRows = Object.entries(byCity).sort((a, b) => b[1] - a[1]).map(([cid, amt]) => {
    const city = cid !== "_none" ? findCity(cid) : null;
    return `<div class="budget-cat-row">
      <div class="budget-cat-label">${city ? city.city : "Non assegnata"}</div>
      <div class="budget-cat-bar"><div class="budget-cat-fill" style="width:${spent ? Math.round((amt / spent) * 100) : 0}%;background:var(--accent);"></div></div>
      <div class="budget-cat-amt mono">${fmtMoney(amt, budget.currency)}</div>
    </div>`;
  }).join("");

  // chi ha pagato / split
  const byPayer = {};
  expenses.forEach((e) => { const p = e.paid_by || "insieme"; byPayer[p] = (byPayer[p] || 0) + (Number(e.amount) || 0); });
  const io = byPayer.io || 0, partner = byPayer.partner || 0;
  let splitHtml = "";
  if (io || partner) {
    const diff = (io - partner) / 2;
    const settleText = Math.abs(diff) < 0.01
      ? "Siete pari."
      : diff > 0
        ? `Partner ti deve ${fmtMoney(diff, budget.currency)}.`
        : `Devi a Partner ${fmtMoney(-diff, budget.currency)}.`;
    splitHtml = `<div class="section">
      <div class="section-title">Chi ha pagato</div>
      <div class="card">
        <div class="budget-split-row"><span>Io</span><span class="mono">${fmtMoney(io, budget.currency)}</span></div>
        <div class="budget-split-row"><span>Partner</span><span class="mono">${fmtMoney(partner, budget.currency)}</span></div>
        ${byPayer.insieme ? `<div class="budget-split-row"><span>Condiviso</span><span class="mono">${fmtMoney(byPayer.insieme, budget.currency)}</span></div>` : ""}
        <div class="budget-settle">${settleText}</div>
      </div>
    </div>`;
  }

  // spese con biglietti non ancora importati
  const importableCount = countImportableTicketExpenses();

  const listHtml = expenses.length ? expenses.map((e) => {
    const info = BUDGET_CATEGORIES[e.category] || BUDGET_CATEGORIES.altro;
    const city = e.city_id ? findCity(e.city_id) : null;
    return `<div class="expense-row" data-action="open-expense" data-id="${e.id}">
      <div class="expense-icon">${info.icon}</div>
      <div class="expense-body">
        <div class="expense-desc">${e.description || info.label}</div>
        <div class="expense-meta">${fmtDateShort(e.date)}${city ? " · " + city.city : ""}${e.paid_by ? " · " + (PAYERS[e.paid_by] || e.paid_by) : ""}</div>
      </div>
      <div class="expense-amt mono">${fmtMoney(e.amount, e.currency || budget.currency)}</div>
    </div>`;
  }).join("") : `<div class="empty-state">Nessuna spesa ancora. Aggiungi la prima spesa o importa i costi dei biglietti già inseriti.</div>`;

  return `
  ${backTopbar("Budget", state.trip.name)}
  <div class="section">
    <div class="card budget-summary ${over ? "is-over" : ""}">
      <div class="budget-summary-top">
        <div>
          <div class="eyebrow">Speso finora</div>
          <div class="display" style="font-size:26px;">${fmtMoney(spent, budget.currency)}</div>
        </div>
        <button class="link-btn" data-action="edit-budget-total">${total !== null ? "Modifica budget" : "Imposta budget"}</button>
      </div>
      ${total !== null ? `
        <div class="budget-progress"><div class="budget-progress-fill ${over ? "over" : ""}" style="width:${pct}%;"></div></div>
        <div class="budget-summary-bottom mono">
          <span>${pct}% di ${fmtMoney(total, budget.currency)}</span>
          <span>${over ? "Sforato di " + fmtMoney(spent - total, budget.currency) : fmtMoney(remaining, budget.currency) + " rimanenti"}</span>
        </div>
      ` : `<p style="color:var(--text-tertiary);font-size:13px;margin:10px 0 0;">Imposta un budget totale per tenere traccia di quanto ti manca.</p>`}
    </div>
  </div>

  <div class="section">
    <div class="section-title">Per categoria</div>
    <div class="card">${catRows}</div>
  </div>

  ${cityRows ? `<div class="section">
    <div class="section-title">Per città</div>
    <div class="card">${cityRows}</div>
  </div>` : ""}

  ${splitHtml}

  <div class="section">
    <div class="section-title">Spese</div>
    <button class="btn-primary-big" style="font-size:15px;padding:14px;" data-action="open-add-expense">
      <span class="btn-icon">＋</span><span>Aggiungi spesa</span>
    </button>
    ${importableCount ? `<button class="btn-tertiary-big" data-action="import-ticket-expenses">
      <span class="btn-icon">🎟️</span><span>Importa ${importableCount} cost${importableCount > 1 ? "i" : "o"} da biglietti già inseriti</span>
    </button>` : ""}
    <div style="margin-top:12px;">${listHtml}</div>
  </div>`;
}

function countImportableTicketExpenses() {
  let n = 0;
  for (const c of state.trip.cities) for (const d of c.days) for (const a of d.activities) {
    if (a.ticket && a.ticket.required && a.ticket.price && !a.budget_expense_id) n++;
  }
  return n;
}

function importTicketExpenses() {
  const budget = ensureBudget(state.trip);
  let n = 0;
  for (const c of state.trip.cities) for (const d of c.days) for (const a of d.activities) {
    if (a.ticket && a.ticket.required && a.ticket.price && !a.budget_expense_id) {
      const exp = {
        id: newId("exp"), description: a.name, category: "attivita",
        amount: Number(a.ticket.price) || 0, currency: budget.currency,
        city_id: c.id, date: d.date, paid_by: "insieme", source_activity_id: a.id,
      };
      budget.expenses.push(exp);
      a.budget_expense_id = exp.id;
      n++;
    }
  }
  return n;
}

function expenseFormModal(expense) {
  const budget = ensureBudget(state.trip);
  const e = expense || { category: "altro", currency: budget.currency, date: new Date().toISOString().slice(0, 10), paid_by: "insieme" };
  const cityOptions = state.trip.cities.map((c) => `<option value="${c.id}" ${e.city_id === c.id ? "selected" : ""}>${c.city}</option>`).join("");
  openModal(`
    <h3 class="display">${expense ? "Modifica spesa" : "Nuova spesa"}</h3>
    <form data-form="save-expense" data-id="${expense ? expense.id : ""}">
      <div class="field"><label>Descrizione</label><input type="text" name="description" value="${escapeAttr(e.description)}" placeholder="es. Cena al ristorante" required/></div>
      <div class="row-2">
        <div class="field"><label>Importo</label><input type="number" step="0.01" min="0" name="amount" value="${e.amount ?? ""}" required/></div>
        <div class="field"><label>Valuta</label><input type="text" name="currency" value="${e.currency || budget.currency}" maxlength="3"/></div>
      </div>
      <div class="field"><label>Categoria</label>
        <select name="category">${Object.entries(BUDGET_CATEGORIES).map(([k, v]) => `<option value="${k}" ${e.category === k ? "selected" : ""}>${v.icon} ${v.label}</option>`).join("")}</select>
      </div>
      <div class="row-2">
        <div class="field"><label>Data</label><input type="date" name="date" value="${e.date || ""}"/></div>
        <div class="field"><label>Pagato da</label>
          <select name="paid_by">${Object.entries(PAYERS).map(([k, v]) => `<option value="${k}" ${e.paid_by === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        </div>
      </div>
      <div class="field"><label>Città (opzionale)</label><select name="city_id"><option value="">—</option>${cityOptions}</select></div>
      <button class="btn-submit" type="submit">${expense ? "Salva modifiche" : "Aggiungi spesa"}</button>
      ${expense ? `<button class="btn-outline" style="margin-top:10px;" type="button" data-action="delete-expense" data-id="${expense.id}">🗑 Elimina spesa</button>` : ""}
    </form>
  `, { centered: true });
}

function editBudgetTotalModal() {
  const budget = ensureBudget(state.trip);
  openModal(`
    <h3 class="display">Budget totale</h3>
    <form data-form="save-budget-total">
      <div class="row-2">
        <div class="field"><label>Importo totale</label><input type="number" step="0.01" min="0" name="total" value="${budget.total ?? ""}" placeholder="es. 2000"/></div>
        <div class="field"><label>Valuta</label><input type="text" name="currency" value="${budget.currency}" maxlength="3"/></div>
      </div>
      <p style="font-size:12px;color:var(--text-tertiary);margin-top:-6px;">Lascia vuoto l'importo per rimuovere il limite di budget.</p>
      <button class="btn-submit" type="submit">Salva</button>
    </form>
  `, { centered: true });
}

// ============================================================= NEARBY ====
const NEARBY_CATEGORIES = {
  ristoranti: { tag: "amenity=restaurant", icon: "🍽️" },
  street_food: { tag: "amenity=fast_food", icon: "🌭" },
  caffe: { tag: "amenity=cafe", icon: "☕" },
  bar: { tag: "amenity=bar", icon: "🍸" },
  supermercati: { tag: "shop=supermarket", icon: "🛒" },
  farmacie: { tag: "amenity=pharmacy", icon: "💊" },
  bagni: { tag: "amenity=toilets", icon: "🚻" },
  atm: { tag: "amenity=atm", icon: "🏧" },
};

function viewNearby() {
  return `
  ${backTopbar("Vicino a me", "")}
  <div class="section">
    <div class="filter-row">
      ${Object.keys(NEARBY_CATEGORIES).map((k) => `<button class="filter-chip ${state.nearbyFilter === k ? "active" : ""}" data-action="nearby-filter" data-id="${k}">${NEARBY_CATEGORIES[k].icon} ${k.replace("_", " ")}</button>`).join("")}
    </div>
    <div class="fab-row" style="margin-bottom:12px;">
      ${["500", "1000", "2000"].map((r) => `<button class="filter-chip ${state.nearbyRadius === r || (!state.nearbyRadius && r === "1000") ? "active" : ""}" data-action="nearby-radius" data-id="${r}">${r === "1000" ? "1 km" : r === "2000" ? "2 km" : "500 m"}</button>`).join("")}
    </div>
    <div id="nearby-list"><div class="empty-state">Ricerca in corso…</div></div>
  </div>
  <div class="section">
    <button class="btn-secondary-big" data-action="where-to-eat">
      <span class="btn-icon">🍴</span><span>Dove mangio? (suggerimento lungo il percorso)</span>
    </button>
  </div>`;
}

async function maybeLoadNearby() {
  const pos = await Geo.getPositionOnce();
  const list = document.getElementById("nearby-list");
  if (!pos) { if (list) list.innerHTML = `<div class="empty-state">Posizione non disponibile. Attiva il GPS e riprova.</div>`; return; }
  const cat = state.nearbyFilter;
  const radius = state.nearbyRadius || "1000";
  const cacheKey = `${cat}:${radius}:${pos.lat.toFixed(3)}:${pos.lng.toFixed(3)}`;
  let results = await DB.getCachedNearby(cacheKey);
  if (!results) {
    results = await queryOverpass(pos, radius, NEARBY_CATEGORIES[cat].tag);
    if (results) await DB.cacheNearby(cacheKey, results);
  }
  state.nearbyResults = results;
  if (!list) return;
  if (!results || !results.length) {
    list.innerHTML = `<div class="empty-state">Nessun risultato trovato entro ${radius === "1000" ? "1 km" : radius === "2000" ? "2 km" : "500 m"} (o sei offline).</div>`;
    return;
  }
  list.innerHTML = results.slice(0, 25).map((p) => {
    const d = Geo.haversine(pos.lat, pos.lng, p.lat, p.lng);
    return `<div class="place-card">
      <div>
        <div class="place-name">${p.name}</div>
        <div class="place-meta">${Geo.formatDistance(d)} · ${Geo.estimateWalkMinutes(d)} min a piedi</div>
      </div>
      <div class="place-actions">
        <button class="mini-btn primary" data-action="maps" data-lat="${p.lat}" data-lng="${p.lng}" data-name="${escapeAttr(p.name)}" data-mode="walking">Naviga</button>
      </div>
    </div>`;
  }).join("");
}

async function queryOverpass(pos, radius, tag) {
  const [key, value] = tag.split("=");
  const query = `[out:json][timeout:15];node[${key}=${value}](around:${radius},${pos.lat},${pos.lng});out body 30;`;
  try {
    const res = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST", body: "data=" + encodeURIComponent(query),
    });
    if (!res.ok) throw new Error("overpass error");
    const data = await res.json();
    return data.elements.filter((e) => e.tags?.name).map((e) => ({ name: e.tags.name, lat: e.lat, lng: e.lon }));
  } catch (e) {
    console.warn("Overpass non disponibile", e);
    return null;
  }
}

// ============================================================= IMPORT ====
function viewImport() {
  return `
  ${backTopbar("Importa itinerario", "")}
  <div class="section">
    <div class="dropzone">
      <div style="font-size:32px;margin-bottom:8px;">📥</div>
      <p>Trascina qui oppure scegli un file <b>JSON</b>, <b>CSV</b> o <b>XLSX</b> generato secondo lo schema dell'app.</p>
      <label class="btn-submit" style="display:inline-block;cursor:pointer;">
        Scegli file
        <input type="file" id="import-file" accept=".json,.csv,.xlsx,.xls" data-action="import-file-selected" />
      </label>
    </div>
  </div>
  <div class="section">
    <div class="section-title">Importa da assistente IA</div>
    <div class="card">
      <p style="margin-top:0;">Chiedi al tuo assistente IA (es. ChatGPT): <i>"Organizza Praga e crea il file per Europe Travel Companion"</i>. Poi carica qui il file .json generato.</p>
      <div class="fab-row">
        <a class="btn-outline" style="text-align:center;" href="data/esempio-praga.json" download>Esempio JSON</a>
        <a class="btn-outline" style="text-align:center;" href="data/template.csv" download>Template CSV</a>
      </div>
    </div>
  </div>
  <div class="section">
    <div class="section-title">Esporta viaggio</div>
    <button class="btn-secondary-big" data-action="export-trip">
      <span class="btn-icon">📤</span><span>Esporta viaggio (JSON completo)</span>
    </button>
  </div>`;
}

async function handleImportFile(file) {
  toast("Lettura del file…");
  const result = await parseImportFile(file);
  if (!result.ok) {
    openModal(`<h3 class="display">Import non riuscito</h3>
      <p style="color:var(--rain);">${result.errors.join("<br>")}</p>
      <button class="btn-outline" data-action="close-modal">Chiudi</button>`, { centered: true });
    return;
  }
  state.pendingImport = result;
  showImportValidation(result);
}

function showImportValidation(result) {
  state.importStrategies = {};
  result.cities.forEach((c) => { state.importStrategies[c.id] = "merge"; });
  openModal(renderImportValidationHtml(result), { centered: true });
}

function renderImportValidationHtml(result) {
  const strategyLabels = { merge: "Unisci", replace: "Sostituisci", copy: "Crea copia" };
  const rows = result.summary.map((s, i) => {
    const cityId = result.cities[i].id;
    const existing = state.trip.cities.find((c) => cityId === c.id);
    return `<div class="import-summary-row" style="flex-direction:column;align-items:stretch;gap:8px;">
      <div><b>${s.city}</b><br><span style="color:var(--text-tertiary);font-size:12px;">${s.days} giorni · ${s.activities} attività · Hotel: ${s.hotel}</span></div>
      ${existing ? `
        <div class="fab-row" style="flex-wrap:wrap;">
          ${Object.entries(strategyLabels).map(([key, label]) => `
            <button type="button" class="filter-chip ${state.importStrategies[cityId] === key ? "active" : ""}" data-action="set-import-strategy" data-city="${cityId}" data-strategy="${key}">${label}</button>
          `).join("")}
        </div>` : `<span class="chip ok">Nuova città</span>`}
    </div>`;
  }).join("");
  return `
    <h3 class="display">Stai importando</h3>
    ${rows}
    <div class="fab-row" style="margin-top:16px;">
      <button class="btn-submit" data-action="confirm-import">Importa</button>
      <button class="btn-outline" data-action="close-modal">Annulla</button>
    </div>
  `;
}

async function confirmImport() {
  const result = state.pendingImport;
  if (!result) return;
  for (const c of result.cities) {
    applyCitiesToTrip(state.trip, [c], state.importStrategies?.[c.id] || "merge");
  }
  await persist();
  closeModal();
  toast("Itinerario importato ✓");
  nav("#/home");
}

// ============================================================= ADD CITY ==
function viewAddCity() {
  return `
  ${backTopbar("Aggiungi città", "")}
  <div class="section">
    <form data-form="add-city">
      <div class="field"><label>Nome città</label><input type="text" name="city" required placeholder="es. Praga"/></div>
      <div class="field"><label>Paese</label><input type="text" name="country" placeholder="es. Repubblica Ceca"/></div>
      <div class="row-2">
        <div class="field"><label>Arrivo</label><input type="date" name="arrival_date"/></div>
        <div class="field"><label>Partenza</label><input type="date" name="departure_date"/></div>
      </div>
      <div class="field"><label>Hotel — nome</label><input type="text" name="hotel_name"/></div>
      <div class="field"><label>Hotel — indirizzo</label><input type="text" name="hotel_address"/></div>
      <div class="row-2">
        <div class="field"><label>Hotel — lat</label><input type="text" name="hotel_lat" inputmode="decimal"/></div>
        <div class="field"><label>Hotel — lng</label><input type="text" name="hotel_lng" inputmode="decimal"/></div>
      </div>
      <button class="btn-submit" type="submit">Aggiungi città</button>
    </form>
  </div>`;
}

function viewAddActivity(cityId, date) {
  const city = findCity(cityId);
  if (!city) return emptyState("Città non trovata", "");
  return `
  ${backTopbar("Aggiungi attività", city.city + " · " + date)}
  <div class="section">
    <form data-form="add-activity" data-city="${cityId}" data-date="${date}">
      <div class="field"><label>Nome attività</label><input type="text" name="name" required/></div>
      <div class="row-2">
        <div class="field"><label>Orario</label><input type="time" name="time"/></div>
        <div class="field"><label>Durata (min)</label><input type="number" name="duration_minutes"/></div>
      </div>
      <div class="field"><label>Indirizzo</label><input type="text" name="address"/></div>
      <div class="row-2">
        <div class="field"><label>Latitudine</label><input type="text" name="latitude" inputmode="decimal"/></div>
        <div class="field"><label>Longitudine</label><input type="text" name="longitude" inputmode="decimal"/></div>
      </div>
      <label class="checkbox-row" style="margin-bottom:10px;"><input type="checkbox" name="ticket_required"/> Biglietto richiesto</label>
      <div class="field"><label>Prezzo biglietto (€)</label><input type="number" name="ticket_price" step="0.5"/></div>
      <div class="row-2">
        <div class="field"><label>Trasporto — mezzo</label><input type="text" name="transport_mode" placeholder="U-Bahn / A piedi"/></div>
        <div class="field"><label>Linea</label><input type="text" name="transport_line"/></div>
      </div>
      <div class="row-2">
        <div class="field"><label>Fermata partenza</label><input type="text" name="transport_from"/></div>
        <div class="field"><label>Fermata arrivo</label><input type="text" name="transport_to"/></div>
      </div>
      <div class="field"><label>Note / descrizione</label><textarea name="description"></textarea></div>
      <button class="btn-submit" type="submit">Aggiungi attività</button>
    </form>
  </div>`;
}

// ============================================================= SETTINGS ==
function viewSettings() {
  const cfg = state.syncConfig || {};
  return `
  ${backTopbar("Impostazioni", "")}
  <div class="section">
    <div class="card">
      <div class="checkbox-row"><label style="display:flex;align-items:center;gap:8px;width:100%;justify-content:space-between;">
        <span>Modalità scura</span>
        <input type="checkbox" data-action="toggle-theme" ${state.theme === "dark" ? "checked" : ""}/>
      </label></div>
    </div>
  </div>
  <div class="section">
    <button class="btn-secondary-big" data-action="export-trip"><span class="btn-icon">📤</span><span>Esporta viaggio (JSON)</span></button>
    <button class="btn-secondary-big" data-action="nav" data-route="#/import"><span class="btn-icon">📥</span><span>Importa itinerario</span></button>
  </div>

  <div class="section">
    <div class="section-title">Sincronizzazione tra dispositivi</div>
    <div class="card">
      <p style="margin-top:0;font-size:13px;color:var(--text-secondary);">
        Collega un progetto Firebase gratuito (istruzioni nel README) per condividere il viaggio in tempo reale tra due o più telefoni. Finché non lo configuri, l'app resta offline sul singolo dispositivo.
      </p>
      <div class="field"><label>API Key</label><input type="text" id="sync-apiKey" value="${escapeAttr(cfg.apiKey)}"/></div>
      <div class="field"><label>Auth Domain</label><input type="text" id="sync-authDomain" value="${escapeAttr(cfg.authDomain)}" placeholder="tuoprogetto.firebaseapp.com"/></div>
      <div class="field"><label>Project ID</label><input type="text" id="sync-projectId" value="${escapeAttr(cfg.projectId)}"/></div>
      <div class="field"><label>App ID</label><input type="text" id="sync-appId" value="${escapeAttr(cfg.appId)}"/></div>
      <button class="btn-outline" data-action="save-sync-config">Salva configurazione</button>
    </div>

    <div class="card" style="margin-top:10px;">
      <div class="field"><label>Codice viaggio condiviso</label>
        <input type="text" id="sync-code" value="${escapeAttr(state.syncCode)}" placeholder="es. 7F3KQ9" style="text-transform:uppercase;"/>
      </div>
      <p style="font-size:12px;color:var(--text-tertiary);margin-top:-6px;">
        Crea un codice sul primo telefono, poi inserisci lo <b>stesso identico codice</b> sul secondo telefono e premi Connetti: da quel momento entrambi vedono lo stesso viaggio. Collegarsi a un codice già esistente sostituisce il viaggio locale con quello condiviso.
      </p>
      <div class="fab-row">
        <button class="btn-outline" data-action="generate-sync-code">Genera codice</button>
        <button class="btn-submit" data-action="connect-sync">Connetti</button>
      </div>
      ${state.syncCode ? `
        <div class="chip ${state.syncStatus === "connected" ? "ok" : state.syncStatus === "error" ? "warn" : ""}" style="margin-top:12px;">${syncStatusLabel(state.syncStatus)}</div>
        <button class="btn-outline" style="margin-top:10px;" data-action="disconnect-sync">Disconnetti</button>
      ` : ""}
    </div>
  </div>

  <div class="section">
    <div class="section-title">Info</div>
    <div class="card" style="font-size:13px;color:var(--text-secondary);">
      Europe Travel Companion funziona offline: itinerari, hotel e biglietti restano salvati sul dispositivo. Meteo, mappa, "vicino a me" e la sincronizzazione tra telefoni richiedono connessione.
    </div>
  </div>`;
}

// ============================================================= AUTO-GUIDE / GEOFENCING ===
async function checkAutoGuide() {
  if (!state.autoGuide) return;
  const city = Geo.findActiveCity(state.trip);
  if (!city) return;
  const next = Geo.findNextActivity(city);
  if (!next || !next.activity.latitude) return;
  const pos = Geo.getLastPosition();
  if (!pos) return;
  const d = Geo.haversine(pos.lat, pos.lng, next.activity.latitude, next.activity.longitude);
  if (d !== null && d <= 150 && state.arrivalPromptShownFor !== next.activity.id) {
    state.arrivalPromptShownFor = next.activity.id;
    promptArrival(next.activity);
  }
  // departure reminder
  if (next.day.date === new Date().toISOString().slice(0, 10) && next.activity.time) {
    const [h, m] = next.activity.time.split(":").map(Number);
    const target = new Date(); target.setHours(h, m, 0, 0);
    const minsUntil = (target - new Date()) / 60000;
    const walkMin = d !== null ? Geo.estimateWalkMinutes(d) : 15;
    if (minsUntil > 0 && minsUntil <= walkMin + 5 && !state.notifiedActivityIds.has(next.activity.id)) {
      state.notifiedActivityIds.add(next.activity.id);
      notify(`Tra ${Math.round(minsUntil)} minuti devi partire per ${next.activity.name}`);
    }
  }
}

function notify(msg) {
  toast(msg);
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("Europe Travel Companion", { body: msg, icon: "icons/icon-192.png" });
  } else if ("Notification" in window && Notification.permission !== "denied") {
    Notification.requestPermission();
  }
}

function promptArrival(activity) {
  openModal(`
    <h3 class="display">Sei arrivato a ${activity.name}?</h3>
    <p style="color:var(--text-secondary);">${activity.description || ""}</p>
    <div class="fab-row">
      <button class="btn-submit" data-action="confirm-arrival" data-id="${activity.id}">Sì, sono arrivato</button>
      <button class="btn-outline" data-action="close-modal">Non ancora</button>
    </div>
  `, { centered: true });
}

// ============================================================= ACTIVITY MODAL ===
function openActivityDetail(id) {
  const found = findActivity(id);
  if (!found) return;
  const { activity, city } = found;
  openModal(`
    <div class="eyebrow mono">${activity.time || ""}</div>
    <h3 class="display">${activity.name}</h3>
    ${activity.description ? `<p>${activity.description}</p>` : ""}
    ${activity.tips?.length ? `<ul>${activity.tips.map((t) => `<li>${t}</li>`).join("")}</ul>` : ""}
    <div class="stat-grid" style="margin:14px 0;">
      <div class="stat"><div class="stat-label">Durata</div><div class="stat-value">${activity.duration_minutes ? activity.duration_minutes + " min" : "—"}</div></div>
      <div class="stat"><div class="stat-label">Biglietto</div><div class="stat-value">${activity.ticket?.required ? "€" + (activity.ticket.price ?? "?") : "Non richiesto"}</div></div>
    </div>
    ${activity.transport ? `<p class="mono" style="font-size:13px;color:var(--text-secondary);">${activity.transport.mode} ${activity.transport.line || ""} · ${activity.transport.from || "?"} → ${activity.transport.to || "?"}</p>` : ""}
    <div class="fab-row" style="margin-top:12px;">
      <button class="btn-submit" data-action="maps" data-lat="${activity.latitude || ""}" data-lng="${activity.longitude || ""}" data-name="${escapeAttr(activity.name)}" data-mode="${Geo.transportModeToGoogle(activity.transport?.mode)}">Portami lì</button>
      <button class="btn-outline" data-action="mark-visited" data-id="${activity.id}">${activity.visited ? "Segna da visitare" : "✓ Visitata"}</button>
    </div>
    <div class="fab-row" style="margin-top:10px;">
      <button class="btn-outline" data-action="edit-activity" data-id="${activity.id}">✎ Modifica</button>
      <button class="btn-outline" style="color:var(--rain);border-color:var(--rain);" data-action="delete-activity" data-id="${activity.id}">🗑 Elimina</button>
    </div>
    ${activity.ticket_id ? `<button class="btn-outline" style="margin-top:10px;" data-action="open-ticket" data-id="${activity.ticket_id}">Mostra biglietto</button>` : ""}
  `);
}

// ============================================================= EDIT/DELETE ACTIVITY ===
function editActivityModal(id) {
  const found = findActivity(id);
  if (!found) return;
  const { activity, city, day } = found;
  openModal(`
    <h3 class="display">Modifica attività</h3>
    <form data-form="edit-activity" data-city="${city.id}" data-id="${activity.id}">
      <div class="field"><label>Nome attività</label><input type="text" name="name" required value="${escapeAttr(activity.name)}"/></div>
      <div class="row-2">
        <div class="field"><label>Data</label><input type="date" name="date" value="${day.date}"/></div>
        <div class="field"><label>Orario</label><input type="time" name="time" value="${activity.time || ""}"/></div>
      </div>
      <div class="field"><label>Durata (min)</label><input type="number" name="duration_minutes" value="${activity.duration_minutes || ""}"/></div>
      <div class="field"><label>Indirizzo</label><input type="text" name="address" value="${escapeAttr(activity.address)}"/></div>
      <div class="row-2">
        <div class="field"><label>Latitudine</label><input type="text" name="latitude" inputmode="decimal" value="${activity.latitude ?? ""}"/></div>
        <div class="field"><label>Longitudine</label><input type="text" name="longitude" inputmode="decimal" value="${activity.longitude ?? ""}"/></div>
      </div>
      <label class="checkbox-row" style="margin-bottom:10px;"><input type="checkbox" name="ticket_required" ${activity.ticket?.required ? "checked" : ""}/> Biglietto richiesto</label>
      <div class="field"><label>Prezzo biglietto (€)</label><input type="number" name="ticket_price" step="0.5" value="${activity.ticket?.price ?? ""}"/></div>
      <div class="row-2">
        <div class="field"><label>Trasporto — mezzo</label><input type="text" name="transport_mode" value="${escapeAttr(activity.transport?.mode)}"/></div>
        <div class="field"><label>Linea</label><input type="text" name="transport_line" value="${escapeAttr(activity.transport?.line)}"/></div>
      </div>
      <div class="row-2">
        <div class="field"><label>Fermata partenza</label><input type="text" name="transport_from" value="${escapeAttr(activity.transport?.from)}"/></div>
        <div class="field"><label>Fermata arrivo</label><input type="text" name="transport_to" value="${escapeAttr(activity.transport?.to)}"/></div>
      </div>
      <div class="field"><label>Note / descrizione</label><textarea name="description">${activity.description || ""}</textarea></div>
      <button class="btn-submit" type="submit">Salva modifiche</button>
    </form>
  `, { centered: true });
}

function confirmDeleteActivity(id) {
  const found = findActivity(id);
  if (!found) return;
  openModal(`
    <h3 class="display">Eliminare "${found.activity.name}"?</h3>
    <p style="color:var(--text-secondary);">Questa azione non può essere annullata.</p>
    <div class="fab-row">
      <button class="btn-outline" style="color:var(--rain);border-color:var(--rain);" data-action="confirm-delete-activity" data-id="${id}">Elimina</button>
      <button class="btn-outline" data-action="close-modal">Annulla</button>
    </div>
  `, { centered: true });
}

async function deleteActivity(id) {
  const found = findActivity(id);
  if (!found) return;
  const { city, day, activity } = found;
  day.activities = day.activities.filter((a) => a.id !== activity.id);
  if (!day.activities.length) city.days = city.days.filter((d) => d !== day);
  await persist();
  closeModal();
  toast("Attività eliminata");
  render();
}


function openUploadTicketModal() {
  const acts = [];
  state.trip.cities.forEach((c) => c.days.forEach((d) => d.activities.forEach((a) => acts.push({ id: a.id, label: `${c.city} · ${d.date} · ${a.name}` }))));
  openModal(`
    <h3 class="display">Carica biglietto</h3>
    <form data-form="upload-ticket">
      <div class="field"><label>Categoria</label>
        <select name="category">
          ${Object.keys(CATEGORY_ICONS).map((k) => `<option value="${k}">${CATEGORY_ICONS[k]} ${k.replace("_"," ")}</option>`).join("")}
        </select>
      </div>
      <div class="field"><label>File (PDF, immagine, screenshot)</label><input type="file" name="file" accept="application/pdf,image/*" required/></div>
      <div class="field"><label>Associa ad attività (opzionale)</label>
        <select name="activity_id"><option value="">— Nessuna —</option>
          ${acts.map((a) => `<option value="${a.id}">${a.label}</option>`).join("")}
        </select>
      </div>
      <button class="btn-submit" type="submit">Salva biglietto</button>
    </form>
  `, { centered: true });
}

function openTicketDetail(id) {
  DB.getTicket(id).then((t) => {
    if (!t) return;
    openModal(`
      <h3 class="display">${t.filename}</h3>
      ${t.mimeType?.startsWith("image") ? `<img src="${t.dataUrl}" style="width:100%;border-radius:12px;"/>` : `<a class="btn-submit" style="display:block;text-align:center;" href="${t.dataUrl}" download="${t.filename}">Apri / scarica PDF</a>`}
      <button class="btn-outline" style="margin-top:10px;" data-action="delete-ticket" data-id="${t.id}">Elimina biglietto</button>
    `);
  });
}

// ============================================================= EVENT HANDLERS ===
async function onAppClick(e) {
  const backdrop = e.target.closest(".modal-backdrop");
  if (backdrop && e.target === backdrop) { closeModal(); return; }

  // Non far chiudere il modale quando si tocca un pulsante "Salva/Invia" di un form:
  // deve gestirlo solo onAppSubmit, non risalire fino allo sfondo del modale.
  const submitBtn = e.target.closest('button[type="submit"], input[type="submit"]');
  if (submitBtn && submitBtn.closest("form") && !submitBtn.dataset.action) return;

  const el = e.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;

  if (action === "nav") { nav(el.dataset.route); return; }
  if (action === "close-modal") { closeModal(); return; }

  if (action === "maps") {
    const lat = parseFloat(el.dataset.lat), lng = parseFloat(el.dataset.lng);
    const url = Geo.googleMapsLink({ lat: isNaN(lat) ? null : lat, lng: isNaN(lng) ? null : lng, name: el.dataset.name }, el.dataset.mode || "transit");
    window.open(url, "_blank");
    return;
  }
  if (action === "maps-station") { window.open(Geo.googleMapsStationLink(el.dataset.station), "_blank"); return; }
  if (action === "hotel-nav") {
    const city = Geo.findActiveCity(state.trip);
    if (city?.hotel?.latitude) window.open(Geo.googleMapsLink({ lat: city.hotel.latitude, lng: city.hotel.longitude, name: city.hotel.name }, "transit"), "_blank");
    return;
  }

  if (action === "open-activity") { openActivityDetail(el.dataset.id); return; }
  if (action === "edit-activity") { editActivityModal(el.dataset.id); return; }
  if (action === "delete-activity") { confirmDeleteActivity(el.dataset.id); return; }
  if (action === "confirm-delete-activity") { await deleteActivity(el.dataset.id); return; }
  if (action === "edit-transfer") { editTransferModal(el.dataset.city); return; }
  if (action === "delete-transfer") {
    const city = findCity(el.dataset.city);
    if (city) { city.transfer_out = null; await persist(); closeModal(); toast("Trasferimento eliminato"); render(); }
    return;
  }
  if (action === "mark-visited") {
    const found = findActivity(el.dataset.id);
    if (found) { found.activity.visited = !found.activity.visited; await persist(); closeModal(); render(); toast(found.activity.visited ? "Attività segnata come visitata" : "Attività riaperta"); }
    return;
  }
  if (action === "confirm-arrival") {
    const found = findActivity(el.dataset.id);
    if (found) { found.activity.visited = true; await persist(); }
    closeModal();
    if (found) openActivityDetail(found.activity.id);
    render();
    return;
  }

  if (action === "map-filter") { state.mapFilter = el.dataset.id; render(); return; }
  if (action === "nearby-filter") { state.nearbyFilter = el.dataset.id; render(); return; }
  if (action === "nearby-radius") { state.nearbyRadius = el.dataset.id; render(); return; }

  if (action === "export-trip") { exportTripAsFile({ trip: state.trip }); toast("Viaggio esportato"); return; }

  if (action === "open-add-expense") { expenseFormModal(null); return; }
  if (action === "open-expense") {
    const budget = ensureBudget(state.trip);
    const found = budget.expenses.find((x) => x.id === el.dataset.id);
    if (found) expenseFormModal(found);
    return;
  }
  if (action === "delete-expense") {
    const budget = ensureBudget(state.trip);
    const exp = budget.expenses.find((x) => x.id === el.dataset.id);
    budget.expenses = budget.expenses.filter((x) => x.id !== el.dataset.id);
    if (exp?.source_activity_id) {
      const found = findActivity(exp.source_activity_id);
      if (found) found.activity.budget_expense_id = null;
    }
    await persist();
    closeModal();
    toast("Spesa eliminata");
    render();
    return;
  }
  if (action === "edit-budget-total") { editBudgetTotalModal(); return; }
  if (action === "import-ticket-expenses") {
    const n = importTicketExpenses();
    await persist();
    toast(n ? `${n} spes${n > 1 ? "e importate" : "a importata"} ✓` : "Nessun costo nuovo da importare");
    render();
    return;
  }

  if (action === "open-upload-ticket") { openUploadTicketModal(); return; }
  if (action === "open-ticket") { openTicketDetail(el.dataset.id); return; }
  if (action === "delete-ticket") { await DB.deleteTicket(el.dataset.id); closeModal(); renderTicketsList(); toast("Biglietto eliminato"); return; }

  if (action === "confirm-import") { await confirmImport(); return; }
  if (action === "set-import-strategy") {
    state.importStrategies[el.dataset.city] = el.dataset.strategy;
    document.getElementById("modal-root").querySelector(".modal-sheet").innerHTML = `<div class="modal-handle"></div>` + renderImportValidationHtml(state.pendingImport);
    return;
  }

  if (action === "save-sync-config") {
    const cfg = {
      apiKey: document.getElementById("sync-apiKey").value.trim(),
      authDomain: document.getElementById("sync-authDomain").value.trim(),
      projectId: document.getElementById("sync-projectId").value.trim(),
      appId: document.getElementById("sync-appId").value.trim(),
    };
    if (!cfg.apiKey || !cfg.authDomain || !cfg.projectId || !cfg.appId) {
      toast("Compila tutti i campi della configurazione Firebase");
      return;
    }
    state.syncConfig = cfg;
    await DB.setSetting("syncConfig", cfg);
    toast("Configurazione salvata ✓");
    return;
  }
  if (action === "generate-sync-code") {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
    document.getElementById("sync-code").value = code;
    return;
  }
  if (action === "connect-sync") {
    const code = document.getElementById("sync-code").value.trim().toUpperCase();
    if (!code) { toast("Inserisci o genera un codice"); return; }
    await startSync(code);
    return;
  }
  if (action === "disconnect-sync") { stopSync(); return; }

  if (action === "import-file-selected") return; // handled in change

  if (action === "where-to-eat") { await suggestWhereToEat(); return; }
}

async function suggestWhereToEat() {
  const pos = await Geo.getPositionOnce();
  if (!pos) { toast("Posizione non disponibile"); return; }
  const city = Geo.findActiveCity(state.trip);
  const next = city ? Geo.findNextActivity(city) : null;

  let freeMinutes = null;
  if (next && next.activity.time) {
    const [h, m] = next.activity.time.split(":").map(Number);
    const target = new Date(); target.setHours(h, m, 0, 0);
    freeMinutes = Math.round((target - new Date()) / 60000);
  }

  const results = await queryOverpass(pos, "700", NEARBY_CATEGORIES.ristoranti.tag);
  if (!results || !results.length) {
    openModal(`<h3 class="display">Dove mangio?</h3><p>Nessun ristorante trovato nelle vicinanze (o sei offline).</p><button class="btn-outline" data-action="close-modal">Chiudi</button>`, { centered: true });
    return;
  }
  const scored = results.map((p) => {
    const dFromMe = Geo.haversine(pos.lat, pos.lng, p.lat, p.lng);
    const dFromNext = next?.activity.latitude ? Geo.haversine(p.lat, p.lng, next.activity.latitude, next.activity.longitude) : 0;
    return { ...p, dFromMe, detour: dFromMe + dFromNext };
  }).sort((a, b) => a.detour - b.detour).slice(0, 5);

  openModal(`
    <h3 class="display">Dove mangio?</h3>
    ${freeMinutes !== null ? `<p style="color:var(--text-secondary);">Hai circa ${freeMinutes} minuti prima di "${next.activity.name}".</p>` : ""}
    ${scored.map((p) => `
      <div class="place-card">
        <div><div class="place-name">${p.name}</div><div class="place-meta">${Geo.formatDistance(p.dFromMe)} da qui</div></div>
        <button class="mini-btn primary" data-action="maps" data-lat="${p.lat}" data-lng="${p.lng}" data-name="${escapeAttr(p.name)}" data-mode="walking">Naviga</button>
      </div>
    `).join("")}
  `, { centered: true });
}

async function onAppChange(e) {
  if (e.target.id === "import-file") {
    const file = e.target.files[0];
    if (file) handleImportFile(file);
    return;
  }
  if (e.target.dataset.action === "toggle-theme") {
    state.theme = e.target.checked ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    await DB.setSetting("theme", state.theme);
    return;
  }
  if (e.target.dataset.action === "toggle-autoguide") {
    state.autoGuide = e.target.checked;
    if (state.autoGuide && "Notification" in window && Notification.permission === "default") Notification.requestPermission();
    toast(state.autoGuide ? "Guida automatica attiva" : "Guida automatica disattivata");
    return;
  }
}

async function onAppSubmit(e) {
  e.preventDefault();
  const form = e.target.closest("form");
  if (!form) return;
  const type = form.dataset.form;
  const data = Object.fromEntries(new FormData(form).entries());

  if (type === "add-city") {
    const id = data.city.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36).slice(-4);
    state.trip.cities.push({
      id, city: data.city, country: data.country || "", status: "confirmed",
      arrival_date: data.arrival_date || null, departure_date: data.departure_date || null,
      hotel: data.hotel_name ? { name: data.hotel_name, address: data.hotel_address || "", latitude: parseFloat(data.hotel_lat) || null, longitude: parseFloat(data.hotel_lng) || null } : null,
      transfer_out: null, days: [],
    });
    await persist();
    toast("Città aggiunta ✓");
    nav("#/city/" + id);
    return;
  }

  if (type === "add-activity") {
    const cityId = form.dataset.city, date = form.dataset.date;
    const city = findCity(cityId);
    let day = city.days.find((d) => d.date === date);
    if (!day) { day = { date, activities: [] }; city.days.push(day); city.days.sort((a, b) => a.date.localeCompare(b.date)); }
    day.activities.push({
      id: newId("act"), time: data.time || "", name: data.name,
      latitude: parseFloat(data.latitude) || null, longitude: parseFloat(data.longitude) || null,
      address: data.address || "", duration_minutes: parseInt(data.duration_minutes) || null,
      ticket: data.ticket_required ? { required: true, price: parseFloat(data.ticket_price) || 0, notes: "" } : null,
      transport: data.transport_mode ? { mode: data.transport_mode, line: data.transport_line || "", from: data.transport_from || "", to: data.transport_to || "" } : null,
      description: data.description || "", tips: [], visited: false, ticket_id: null,
    });
    day.activities.sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
    await persist();
    toast("Attività aggiunta ✓");
    nav("#/city/" + cityId);
    return;
  }

  if (type === "edit-transfer") {
    const city = findCity(form.dataset.city);
    if (!city) return;
    city.transfer_out = {
      mode: data.mode || "", date: data.date || null, departure_time: data.departure_time || null,
      from_station: data.from_station || "", train_number: data.train_number || "",
      carriage: data.carriage || "", seat: data.seat || "",
      duration_minutes: parseInt(data.duration_minutes) || null, arrival_station: data.arrival_station || "",
    };
    await persist();
    closeModal();
    toast("Trasferimento salvato ✓");
    render();
    return;
  }

  if (type === "edit-activity") {
    const found = findActivity(form.dataset.id);
    if (!found) return;
    const { city, day: oldDay, activity } = found;
    activity.name = data.name;
    activity.time = data.time || "";
    activity.duration_minutes = parseInt(data.duration_minutes) || null;
    activity.address = data.address || "";
    activity.latitude = parseFloat(data.latitude) || null;
    activity.longitude = parseFloat(data.longitude) || null;
    activity.ticket = data.ticket_required ? { required: true, price: parseFloat(data.ticket_price) || 0, notes: activity.ticket?.notes || "" } : null;
    activity.transport = data.transport_mode ? { mode: data.transport_mode, line: data.transport_line || "", from: data.transport_from || "", to: data.transport_to || "" } : null;
    activity.description = data.description || "";

    if (data.date && data.date !== oldDay.date) {
      oldDay.activities = oldDay.activities.filter((a) => a.id !== activity.id);
      if (!oldDay.activities.length) city.days = city.days.filter((d) => d !== oldDay);
      let newDay = city.days.find((d) => d.date === data.date);
      if (!newDay) { newDay = { date: data.date, activities: [] }; city.days.push(newDay); city.days.sort((a, b) => a.date.localeCompare(b.date)); }
      newDay.activities.push(activity);
      newDay.activities.sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
    } else {
      oldDay.activities.sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
    }

    await persist();
    closeModal();
    toast("Attività aggiornata ✓");
    render();
    return;
  }

  if (type === "save-expense") {
    const budget = ensureBudget(state.trip);
    const amount = parseFloat(data.amount);
    if (Number.isNaN(amount) || amount < 0) { toast("Importo non valido"); return; }
    const payload = {
      description: data.description || "", category: data.category || "altro",
      amount, currency: (data.currency || budget.currency || "EUR").toUpperCase().slice(0, 3),
      date: data.date || null, paid_by: data.paid_by || "insieme",
      city_id: data.city_id || null,
    };
    if (form.dataset.id) {
      const existing = budget.expenses.find((x) => x.id === form.dataset.id);
      if (existing) Object.assign(existing, payload);
    } else {
      budget.expenses.push({ id: newId("exp"), source_activity_id: null, ...payload });
    }
    await persist();
    closeModal();
    toast("Spesa salvata ✓");
    render();
    return;
  }

  if (type === "save-budget-total") {
    const budget = ensureBudget(state.trip);
    const total = data.total === "" ? null : parseFloat(data.total);
    budget.total = (total === null || Number.isNaN(total)) ? null : total;
    if (data.currency) budget.currency = data.currency.toUpperCase().slice(0, 3);
    await persist();
    closeModal();
    toast("Budget aggiornato ✓");
    render();
    return;
  }

  if (type === "upload-ticket") {
    const file = form.file.files[0];
    if (!file) return;
    const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
    const activityId = data.activity_id || null;
    const ticket = { id: newId("tkt"), category: data.category, filename: file.name, mimeType: file.type, dataUrl, createdAt: Date.now(), linkedActivityName: null };
    if (activityId) {
      const found = findActivity(activityId);
      if (found) { found.activity.ticket_id = ticket.id; ticket.linkedActivityName = found.activity.name; await persist(); }
    }
    await DB.saveTicket(ticket);
    closeModal();
    toast("Biglietto salvato ✓");
    renderTicketsList();
    return;
  }
}

init();
