// Gil's tools. All public APIs, no keys.
// v1 = the first thing I wrote: hand the API response straight to the model.

const UA = { headers: { "user-agent": "gil-concierge/1.0 (DEV Sentry challenge demo)" } };

async function getJSON(url) {
  const r = await fetch(url, UA);
  if (!r.ok) throw new ToolError(`HTTP ${r.status} from ${new URL(url).hostname}`, `http_${r.status}`);
  return r.json();
}

export class ToolError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export const toolDefs = [
  {
    name: "get_weather",
    description: "Daily weather forecast for a city (up to 7 days).",
    parameters: {
      type: "object",
      properties: {
        city: { type: "string", description: "City name" },
        days: { type: "integer", description: "Number of days, 1-7" },
      },
      required: ["city"],
    },
  },
  {
    name: "convert_currency",
    description: "Convert money between currencies using today's ECB reference rate.",
    parameters: {
      type: "object",
      properties: {
        amount: { type: "number" },
        from: { type: "string", description: "ISO currency code, e.g. USD" },
        to: { type: "string", description: "ISO currency code, e.g. KRW" },
      },
      required: ["amount", "from", "to"],
    },
  },
  {
    name: "get_holidays",
    description: "Public holidays for a country and year.",
    parameters: {
      type: "object",
      properties: {
        country: { type: "string", description: "ISO 3166-1 alpha-2 code, e.g. KR" },
        year: { type: "integer" },
      },
      required: ["country", "year"],
    },
  },
  {
    name: "lookup_place",
    description: "Short encyclopedia summary of a place, landmark or food.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Wikipedia article title" } },
      required: ["query"],
    },
  },
];

export const toolsV1 = {
  async get_weather({ city, days = 3 }) {
    const geo = await getJSON(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en`
    );
    if (!geo.results?.length) throw new ToolError(`No place found for "${city}"`, "not_found");
    const p = geo.results[0];
    const d = Math.min(Math.max(Number(days) || 3, 1), 7);
    const wx = await getJSON(
      `https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
        `&hourly=temperature_2m,precipitation_probability&timezone=auto&forecast_days=${d}`
    );
    return { place: p, forecast: wx };
  },

  async convert_currency({ amount, from, to }) {
    const f = String(from).toUpperCase(), t = String(to).toUpperCase();
    const r = await getJSON(`https://api.frankfurter.dev/v1/latest?base=${f}&symbols=${t}`);
    if (!r.rates?.[t]) throw new ToolError(`No rate for ${f}->${t}`, "no_rate");
    return { ...r, amount, converted: Math.round(amount * r.rates[t] * 100) / 100 };
  },

  async get_holidays({ country, year }) {
    return getJSON(`https://date.nager.at/api/v3/PublicHolidays/${Number(year)}/${String(country).toUpperCase()}`);
  },

  async lookup_place({ query }) {
    return getJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(query)}`);
  },
};

// v2: same APIs, but return only what the answer needs.
const WMO = { 0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "fog",
  51: "drizzle", 53: "drizzle", 55: "drizzle", 61: "rain", 63: "rain", 65: "heavy rain",
  71: "snow", 73: "snow", 75: "heavy snow", 80: "showers", 81: "showers", 82: "heavy showers",
  95: "thunderstorm", 96: "thunderstorm", 99: "thunderstorm" };

async function wiki(lang, q) {
  const r = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q)}`, UA);
  if (!r.ok) return null;
  const j = await r.json();
  return { title: j.title, summary: (j.extract || "").slice(0, 600) };
}

export const toolsV2 = {
  async get_weather({ city, days = 3 }) {
    const geo = await getJSON(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en`
    );
    if (!geo.results?.length) throw new ToolError(`No place found for "${city}"`, "not_found");
    const p = geo.results[0];
    const d = Math.min(Math.max(Number(days) || 3, 1), 7);
    const wx = await getJSON(
      `https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
        `&timezone=auto&forecast_days=${d}`
    );
    const w = wx.daily;
    return {
      place: `${p.name}, ${p.country}`,
      days: w.time.map((t, i) => ({
        date: t, sky: WMO[w.weather_code[i]] ?? `code ${w.weather_code[i]}`,
        max_c: w.temperature_2m_max[i], min_c: w.temperature_2m_min[i],
        rain_pct: w.precipitation_probability_max[i],
      })),
    };
  },

  async convert_currency({ amount, from, to }) {
    const r = await toolsV1.convert_currency({ amount, from, to });
    const t = String(to).toUpperCase();
    return { amount, from: r.base, to: t, rate: r.rates[t], converted: r.converted, date: r.date };
  },

  async get_holidays({ country, year }) {
    const list = await toolsV1.get_holidays({ country, year });
    return list.map((h) => ({ date: h.date, name: h.name, local: h.localName }));
  },

  async lookup_place({ query }) {
    // The model often passes the Korean name; English Wikipedia then 404s.
    const hit = (await wiki("en", query)) || (await wiki("ko", query));
    if (!hit) throw new ToolError(`No article for "${query}"`, "not_found");
    return hit;
  },
};
