/**
 * =========================================================================
 * EUROPE TRAVEL COMPANION — SCHEMA DATI STANDARD
 * =========================================================================
 * Questo file NON contiene logica applicativa: definisce e documenta il
 * formato con cui QUALSIASI città/viaggio viene rappresentato nell'app.
 * Un altro assistente IA (es. ChatGPT) può generare un file .json con
 * questa identica struttura e l'utente può importarlo da "Importa itinerario".
 *
 * STRUTTURA:
 *
 * {
 *   "trip": {
 *     "id": string,                 // slug univoco, es. "europa-settembre-2026"
 *     "name": string,
 *     "start_location": string,     // es. "Palermo"
 *     "cities": [
 *       {
 *         "id": string,             // slug univoco, es. "berlin"
 *         "city": string,           // nome visualizzato, es. "Berlino"
 *         "country": string,
 *         "status": "confirmed" | "placeholder",  // placeholder = "da importare"
 *         "arrival_date": "YYYY-MM-DD" | null,
 *         "departure_date": "YYYY-MM-DD" | null,
 *         "hotel": {
 *           "name": string,
 *           "address": string,
 *           "latitude": number,
 *           "longitude": number
 *         } | null,
 *         "transfer_out": {         // come si parte da questa città verso la successiva (o il ritorno)
 *           "mode": string,         // es. "Treno"
 *           "date": "YYYY-MM-DD",
 *           "departure_time": "HH:MM",
 *           "from_station": string,
 *           "train_number": string,
 *           "carriage": string,
 *           "seat": string,
 *           "duration_minutes": number,
 *           "arrival_station": string
 *         } | null,
 *         "days": [
 *           {
 *             "date": "YYYY-MM-DD",
 *             "activities": [
 *               {
 *                 "id": string,             // generato automaticamente se assente
 *                 "time": "HH:MM",
 *                 "name": string,
 *                 "latitude": number,
 *                 "longitude": number,
 *                 "address": string,
 *                 "duration_minutes": number,
 *                 "ticket": { "required": boolean, "price": number, "notes": string } | null,
 *                 "transport": {
 *                   "mode": string,   // es. "U-Bahn", "A piedi", "Tram"
 *                   "line": string,
 *                   "from": string,
 *                   "to": string
 *                 } | null,
 *                 "description": string,
 *                 "tips": [string],
 *                 "visited": boolean,        // gestito dall'app, stato di avanzamento
 *                 "ticket_id": string | null // riferimento a un biglietto caricato
 *               }
 *             ]
 *           }
 *         ]
 *       }
 *     ]
 *   }
 * }
 *
 * REGOLE:
 * - Nessuna attrazione è codificata nel frontend: tutto arriva da questo
 *   oggetto, salvato in IndexedDB. Aggiungere una città = aggiungere un
 *   elemento a "cities", nessuna modifica al codice.
 * - Le coordinate sono sempre WGS84 decimali (lat/lng).
 * - "status: placeholder" indica una città ancora da importare/pianificare:
 *   l'app la mostra nella timeline ma senza aprire un itinerario vuoto.
 * =========================================================================
 */

export function newId(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------- BUDGET --
// trip.budget = { currency, total, expenses: [Expense] }
// Expense = { id, description, category, amount, currency, city_id, date,
//             paid_by, source_activity_id }
// category ∈ alloggio | trasporti | cibo | attivita | shopping | altro
// paid_by  ∈ "io" | "partner" | "insieme" (libero, usato per lo split)
export function defaultBudget() {
  return { currency: "EUR", total: null, expenses: [] };
}

export function ensureBudget(trip) {
  if (!trip.budget || typeof trip.budget !== "object") trip.budget = defaultBudget();
  if (!Array.isArray(trip.budget.expenses)) trip.budget.expenses = [];
  if (!trip.budget.currency) trip.budget.currency = "EUR";
  if (trip.budget.total === undefined) trip.budget.total = null;
  trip.budget.expenses.forEach((e) => {
    if (!e.id) e.id = newId("exp");
    if (!e.currency) e.currency = trip.budget.currency;
  });
  return trip.budget;
}

function act(time, name, lat, lng, address, duration, ticket, transport, description, tips) {
  return {
    id: newId("act"),
    time, name,
    latitude: lat, longitude: lng, address,
    duration_minutes: duration,
    ticket: ticket || null,
    transport: transport || null,
    description: description || "",
    tips: tips || [],
    visited: false,
    ticket_id: null,
  };
}

export function defaultTrip() {
  return {
    trip: {
      id: "europa-settembre-2026",
      name: "Europa — Settembre 2026",
      start_location: "Palermo",
      budget: defaultBudget(),
      cities: [
        {
          id: "berlin",
          city: "Berlino",
          country: "Germania",
          status: "confirmed",
          arrival_date: "2026-09-09",
          departure_date: "2026-09-13",
          hotel: {
            name: "easyHotel Berlin Hackescher Markt",
            address: "Rosenthaler Straße, Berlino",
            latitude: 52.5244,
            longitude: 13.4015,
          },
          transfer_out: {
            mode: "Treno",
            date: "2026-09-13",
            departure_time: null,
            from_station: "Berlin Hauptbahnhof",
            train_number: "",
            carriage: "",
            seat: "",
            duration_minutes: null,
            arrival_station: "Praha hlavní nádraží",
          },
          days: [
            {
              date: "2026-09-09",
              activities: [
                act("15:00", "Alexanderplatz", 52.5219, 13.4132, "Alexanderplatz, Berlino", 60, null,
                  { mode: "A piedi", line: "", from: "Hotel", to: "Alexanderplatz" },
                  "Piazza centrale di Berlino Est, punto di riferimento e snodo di trasporti.",
                  ["Ottimo punto di partenza per orientarsi in città."]),
                act("16:15", "Torre della Televisione (Fernsehturm)", 52.5208, 13.4094, "Panoramastraße 1a, Berlino", 90,
                  { required: true, price: 24, notes: "Consigliata prenotazione online" },
                  { mode: "A piedi", line: "", from: "Alexanderplatz", to: "Fernsehturm" },
                  "Torre panoramica, vista a 360° sulla città da 203m.",
                  ["Prenotare online per saltare la fila", "Bar panoramico girevole al 207° piano"]),
                act("19:00", "East Side Gallery", 52.5050, 13.4394, "Mühlenstraße, Berlino", 90, null,
                  { mode: "U-Bahn/S-Bahn", line: "S3/S5/S7", from: "Alexanderplatz", to: "Warschauer Straße" },
                  "Il tratto più lungo superstite del Muro di Berlino, oggi galleria a cielo aperto.",
                  ["Golden hour ideale per le foto", "Cercare il murale 'Il bacio fraterno'"]),
              ],
            },
            {
              date: "2026-09-10",
              activities: [
                act("09:00", "Porta di Brandeburgo", 52.5163, 13.3777, "Pariser Platz, Berlino", 45, null,
                  { mode: "U-Bahn", line: "U5", from: "Alexanderplatz", to: "Brandenburger Tor" },
                  "Simbolo di Berlino e della riunificazione tedesca.", []),
                act("10:00", "Memoriale dell'Olocausto", 52.5138, 13.3785, "Cora-Berliner-Straße 1, Berlino", 45, null,
                  { mode: "A piedi", line: "", from: "Porta di Brandeburgo", to: "Memoriale" },
                  "Campo di stele in memoria delle vittime ebraiche dell'Olocausto.",
                  ["Ingresso libero", "Museo sotterraneo consigliato"]),
                act("11:00", "Reichstag + Cupola", 52.5186, 13.3762, "Platz der Republik 1, Berlino", 90,
                  { required: true, price: 0, notes: "Prenotazione obbligatoria in anticipo" },
                  { mode: "A piedi", line: "", from: "Memoriale", to: "Reichstag" },
                  "Sede del parlamento tedesco, cupola in vetro con vista panoramica.",
                  ["Prenotare con largo anticipo sul sito ufficiale", "Portare documento d'identità"]),
                act("13:00", "Quartiere governativo", 52.5192, 13.3733, "Regierungsviertel, Berlino", 45, null,
                  { mode: "A piedi", line: "", from: "Reichstag", to: "Regierungsviertel" },
                  "Cancelleria federale e edifici istituzionali lungo la Sprea.", []),
                act("14:30", "Giro in battello sulla Sprea", 52.5200, 13.3700, "Imbarcadero Marschallbrücke", 60,
                  { required: true, price: 18, notes: "" },
                  { mode: "A piedi", line: "", from: "Quartiere governativo", to: "Imbarcadero" },
                  "Tour in battello con vista sui monumenti lungo il fiume.", []),
                act("16:00", "Tiergarten", 52.5145, 13.3501, "Tiergarten, Berlino", 60, null,
                  { mode: "A piedi", line: "", from: "Imbarcadero", to: "Tiergarten" },
                  "Il grande parco centrale di Berlino.", []),
                act("17:15", "Colonna della Vittoria", 52.5145, 13.3501, "Großer Stern, Berlino", 45,
                  { required: true, price: 3.5, notes: "" },
                  { mode: "A piedi", line: "", from: "Tiergarten", to: "Siegessäule" },
                  "Monumento con vista panoramica dalla cima.", []),
              ],
            },
            {
              date: "2026-09-11",
              activities: [
                act("09:30", "Checkpoint Charlie", 52.5076, 13.3904, "Friedrichstraße 43-45, Berlino", 45, null,
                  { mode: "U-Bahn", line: "U6", from: "Hotel", to: "Kochstraße" },
                  "Storico punto di passaggio tra Berlino Est e Ovest durante la Guerra Fredda.", []),
                act("10:30", "Potsdamer Platz", 52.5096, 13.3759, "Potsdamer Platz, Berlino", 45, null,
                  { mode: "A piedi", line: "", from: "Checkpoint Charlie", to: "Potsdamer Platz" },
                  "Moderna piazza commerciale, un tempo terra di nessuno tra i due Berlino.", []),
                act("12:00", "Memoriale del Muro — Bernauer Straße", 52.5350, 13.3903, "Bernauer Straße, Berlino", 75, null,
                  { mode: "U-Bahn", line: "U2 + cambio", from: "Potsdamer Platz", to: "Bernauer Straße" },
                  "Il memoriale ufficiale del Muro di Berlino, con tratti originali conservati.", []),
                act("14:00", "Neues Museum", 52.5210, 13.3976, "Bodestraße 1-3, Berlino", 120,
                  { required: true, price: 14, notes: "" },
                  { mode: "U-Bahn", line: "U5", from: "Alexanderplatz", to: "Museumsinsel" },
                  "Ospita il celebre busto di Nefertiti e reperti egizi e preistorici.",
                  ["Biglietto combinato Isola dei Musei conveniente se si visita più di un museo"]),
                act("16:15", "Alte Nationalgalerie", 52.5203, 13.3982, "Bodestraße 1-3, Berlino", 75,
                  { required: true, price: 12, notes: "" },
                  { mode: "A piedi", line: "", from: "Neues Museum", to: "Alte Nationalgalerie" },
                  "Pittura e scultura del XIX secolo, impressionisti e romanticismo tedesco.", []),
                act("17:45", "Duomo di Berlino (Berliner Dom)", 52.5192, 13.4010, "Am Lustgarten, Berlino", 60,
                  { required: true, price: 9, notes: "" },
                  { mode: "A piedi", line: "", from: "Alte Nationalgalerie", to: "Berliner Dom" },
                  "Cattedrale protestante monumentale sull'Isola dei Musei.",
                  ["Salire sulla cupola per la vista sull'Isola dei Musei"]),
              ],
            },
            {
              date: "2026-09-12",
              activities: [
                act("09:00", "Zoo di Berlino", 52.5079, 13.3372, "Hardenbergplatz 8, Berlino", 180,
                  { required: true, price: 23, notes: "" },
                  { mode: "U-Bahn/S-Bahn", line: "U9/S-Bahn", from: "Hotel", to: "Zoologischer Garten" },
                  "Uno degli zoo più grandi e antichi d'Europa.", []),
                act("12:15", "Castello di Charlottenburg", 52.5209, 13.2954, "Spandauer Damm 10-22, Berlino", 165,
                  { required: true, price: 12, notes: "" },
                  { mode: "Bus", line: "M45", from: "Zoo", to: "Schloss Charlottenburg" },
                  "Il più grande palazzo di Berlino, residenza estiva degli Hohenzollern.",
                  ["Non perdere i giardini barocchi"]),
                act("15:45", "Boxhagener Platz Market", 52.5131, 13.4614, "Boxhagener Platz, Berlino", 90, null,
                  { mode: "S-Bahn", line: "S-Bahn", from: "Charlottenburg", to: "Ostkreuz" },
                  "Mercatino di quartiere a Friedrichshain, vintage e street food.", []),
              ],
            },
          ],
        },
        {
          id: "prague",
          city: "Praga",
          country: "Repubblica Ceca",
          status: "placeholder",
          arrival_date: null,
          departure_date: null,
          hotel: null,
          transfer_out: {
            mode: "Treno",
            date: null,
            departure_time: null,
            from_station: "Praha hlavní nádraží",
            train_number: "",
            carriage: "",
            seat: "",
            duration_minutes: null,
            arrival_station: "Wien Hauptbahnhof",
          },
          days: [],
        },
        {
          id: "vienna",
          city: "Vienna",
          country: "Austria",
          status: "placeholder",
          arrival_date: null,
          departure_date: null,
          hotel: null,
          transfer_out: {
            mode: "",
            date: null,
            departure_time: null,
            from_station: "",
            train_number: "",
            carriage: "",
            seat: "",
            duration_minutes: null,
            arrival_station: "Palermo",
          },
          days: [],
        },
      ],
    },
  };
}

// City-level transit reference (defaults; used to label transit systems)
export const TRANSIT_SYSTEMS = {
  berlin: "BVG / VBB",
  prague: "PID / DPP",
  vienna: "Wiener Linien",
};

/** Validate an imported object against the minimum required shape. Returns {ok, errors, summary} */
export function validateImport(obj) {
  const errors = [];
  const root = obj && obj.trip ? obj.trip : obj; // accept either {trip:{cities:[]}} or a single city, or {cities:[]}

  if (root && !root.budget) root.budget = defaultBudget();

  let cities = [];
  if (root && Array.isArray(root.cities)) {
    cities = root.cities;
  } else if (root && root.city) {
    cities = [root];
  } else {
    errors.push("Formato non riconosciuto: manca 'trip.cities' o un oggetto città valido.");
    return { ok: false, errors, summary: null, cities: [] };
  }

  cities.forEach((c, i) => {
    if (!c.city) errors.push(`Città #${i + 1}: campo 'city' mancante.`);
    if (!c.id) c.id = (c.city || `city-${i}`).toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (!Array.isArray(c.days)) c.days = [];
    c.days.forEach((d, di) => {
      if (!d.date) errors.push(`${c.city || "città"} — giorno #${di + 1}: campo 'date' mancante.`);
      if (!Array.isArray(d.activities)) d.activities = [];
      d.activities.forEach((a) => {
        if (!a.id) a.id = newId("act");
        if (typeof a.visited !== "boolean") a.visited = false;
        if (a.ticket_id === undefined) a.ticket_id = null;
      });
    });
    if (c.status === undefined) c.status = c.days.length ? "confirmed" : "placeholder";
    if (c.hotel === undefined) c.hotel = null;
    if (c.transfer_out === undefined) c.transfer_out = null;
    if (c.arrival_date === undefined) c.arrival_date = c.days[0]?.date || null;
    if (c.departure_date === undefined) c.departure_date = c.days[c.days.length - 1]?.date || null;
  });

  const totalActivities = cities.reduce((s, c) => s + c.days.reduce((s2, d) => s2 + d.activities.length, 0), 0);
  const summary = cities.map((c) => ({
    city: c.city,
    days: c.days.length,
    activities: c.days.reduce((s, d) => s + d.activities.length, 0),
    hotel: c.hotel ? c.hotel.name : "—",
  }));

  return { ok: errors.length === 0, errors, summary, cities, totalActivities };
}
