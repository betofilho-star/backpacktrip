// =========================================================================
// weather.js — meteo via Open-Meteo (gratuito, nessuna API key richiesta)
// =========================================================================

const WMO = {
  0: "Sereno", 1: "Prevalentemente sereno", 2: "Parzialmente nuvoloso", 3: "Nuvoloso",
  45: "Nebbia", 48: "Nebbia con brina",
  51: "Pioviggine leggera", 53: "Pioviggine", 55: "Pioviggine intensa",
  61: "Pioggia leggera", 63: "Pioggia", 65: "Pioggia intensa",
  71: "Neve leggera", 73: "Neve", 75: "Neve intensa",
  80: "Rovesci leggeri", 81: "Rovesci", 82: "Rovesci violenti",
  95: "Temporale", 96: "Temporale con grandine", 99: "Temporale forte",
};

export function weatherDescription(code) {
  return WMO[code] || "—";
}

export async function fetchWeather(lat, lng) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}` +
    `&current=temperature_2m,precipitation,weather_code,wind_speed_10m` +
    `&hourly=temperature_2m,precipitation_probability,weather_code` +
    `&forecast_days=2&timezone=auto`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("weather fetch failed");
    return await res.json();
  } catch (e) {
    console.warn("Meteo non disponibile (offline?)", e);
    return null;
  }
}

/** Restituisce la probabilità di pioggia nell'ora indicata (0-23) del giorno corrente, se disponibile */
export function rainChanceAt(weatherData, dateStr, hour) {
  if (!weatherData || !weatherData.hourly) return null;
  const idx = weatherData.hourly.time.findIndex((t) => t === `${dateStr}T${String(hour).padStart(2, "0")}:00`);
  if (idx === -1) return null;
  return weatherData.hourly.precipitation_probability[idx];
}
