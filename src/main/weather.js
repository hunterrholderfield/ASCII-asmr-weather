'use strict';

// Current weather for the computer's time zone, or for a city the user chose.
//
// The app never asks where the user is. It takes the IANA time zone the system
// already reports ("America/Chicago"), looks up that zone's reference city in
// places.json, and asks Open-Meteo (https://open-meteo.com, no key needed) for
// the weather there. The only thing that leaves the computer is a pair of
// coordinates that everyone in the same time zone shares. If the user sets a
// city, what they typed is sent once to find it, and then its coordinates.
//
// No Electron imports: the main process passes in its own fetch, and the tests
// pass in a fake one.

const PLACES = require('./places.json');

const API = 'https://api.open-meteo.com/v1/forecast';
const GEOCODING = 'https://geocoding-api.open-meteo.com/v1/search';
const FIELDS = 'weather_code,cloud_cover,precipitation,rain,showers,snowfall,is_day,temperature_2m,wind_speed_10m,wind_gusts_10m';
const MAX_BODY = 64 * 1024; // a real answer is well under 1 kB
const MAX_SEARCH_BODY = 1024 * 1024; // a city comes with all of its postcodes

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// The response is untrusted: a field counts only if it is a finite number,
// and is then clamped to the range it can sensibly have.
function number(value, lo, hi) {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, lo, hi) : null;
}

// -> { name, latitude, longitude, timeZone } | null
// timeZone is the zone the place belongs to, which differs from the argument
// for old names ("US/Central" -> "America/Chicago").
function placeFor(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length > 64) return null;
  // hasOwn: "__proto__" and "constructor" are not time zones.
  const zone = Object.hasOwn(PLACES.links, timeZone) ? PLACES.links[timeZone] : timeZone;
  if (typeof zone !== 'string' || !Object.hasOwn(PLACES.zones, zone)) return null;
  const [latitude, longitude] = PLACES.zones[zone];
  return {
    name: zone.slice(zone.lastIndexOf('/') + 1).replaceAll('_', ' '),
    latitude,
    longitude,
    timeZone: zone,
  };
}

// WMO weather codes that mean rain: [intensity, mm that counts as "a lot" for
// this code, thunder]. The precipitation amount moves the intensity by at most
// ±NUDGE around the code's own value; it never overrides the code.
const NUDGE = 0.05;
const RAIN = {
  51: [0.22, 0.3], 53: [0.3, 0.3], 55: [0.38, 0.3], // drizzle
  56: [0.25, 0.3], 57: [0.38, 0.3],                 // freezing drizzle
  61: [0.45, 0.6], 63: [0.65, 2], 65: [0.9, 4],     // rain
  66: [0.45, 0.6], 67: [0.9, 4],                    // freezing rain
  80: [0.45, 0.6], 81: [0.65, 2], 82: [0.9, 4],     // rain showers
  95: [0.9, 4, true], 96: [0.9, 4, true], 99: [0.9, 4, true], // thunderstorm
};
// Codes that mean snow, and how hard it falls (0..1).
const SNOW = { 71: 0.3, 73: 0.6, 75: 0.9, 77: 0.3, 85: 0.45, 86: 0.85 };
// What kind of rain a code is, for the words on screen.
const DETAIL = {
  51: 'drizzle', 53: 'drizzle', 55: 'drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  66: 'freezing rain', 67: 'freezing rain', 80: 'showers', 81: 'showers', 82: 'showers',
  96: 'hail', 99: 'hail', 85: 'showers', 86: 'showers', 77: 'grains', 48: 'rime',
};
// km/h: a breeze below CALM is not shown; from GALE on it is as windy as the picture gets.
const CALM = 14;
const GALE = 50;

// Open-Meteo "current" object -> what the app should show.
//   kind: 'clear' | 'partly' | 'cloudy' | 'rain'
//   cloud: 0..1 sky cover to draw; rain: 0..1 intensity (0 when not raining)
//   snow, fog, thunder: it is snowing / foggy / thundering
//   snowfall: 0..1 how hard it snows; wind: 0..1 how hard it blows
//   detail: '' or a finer word for the code ('drizzle', 'showers', 'freezing rain', 'hail'...)
function classify(current) {
  const c = current !== null && typeof current === 'object' ? current : {};
  const raw = c.weather_code;
  const code = Number.isInteger(raw) && raw >= 0 && raw <= 99 ? raw : null;
  const cover = number(c.cloud_cover, 0, 100); // percent, or null
  const cloud = cover === null ? null : cover / 100;
  const wet = number(c.precipitation, 0, 100) || 0; // mm
  // Rounded so that 0.65 + 0.05 is 0.7 and not 0.7000000000000001.
  const unit = (n) => Math.round(clamp(n, 0, 1) * 1000) / 1000;
  // Gusts count for a little over half: a gusty day feels windier than its average.
  const blowing = Math.max(number(c.wind_speed_10m, 0, 400) || 0, 0.6 * (number(c.wind_gusts_10m, 0, 400) || 0));
  const wind = unit((blowing - CALM) / (GALE - CALM));
  const out = (kind, cloudiness, { rain = 0, ...flags } = {}) =>
    ({ kind, cloud: unit(cloudiness), rain: unit(rain), snow: false, fog: false, thunder: false,
      snowfall: 0, wind, detail: code !== null && Object.hasOwn(DETAIL, code) ? DETAIL[code] : '', ...flags });

  if (code === 0 || code === 1) return out('clear', Math.min(0.25, cloud ?? (code === 1 ? 0.15 : 0)));
  if (code === 2) return out('partly', 0.35 + 0.3 * (cloud ?? 0.5));
  if (code === 3) return out('cloudy', Math.max(0.85, cloud ?? 1));
  if (code === 45 || code === 48) return out('cloudy', Math.max(0.85, cloud ?? 1), { fog: true });
  if (code !== null && Object.hasOwn(RAIN, code)) {
    const [base, lots, thunder = false] = RAIN[code];
    // No amount given: stay on the code's own value.
    const t = number(c.precipitation, 0, 100) === null ? 0.5 : clamp(wet / lots, 0, 1);
    return out('rain', 1, { rain: base + NUDGE * (2 * t - 1), thunder });
  }
  if (code !== null && Object.hasOwn(SNOW, code)) return out('cloudy', 1, { snow: true, snowfall: SNOW[code] });

  // A code this table does not know (or none at all): go by the numbers.
  const flakes = number(c.snowfall, 0, 100) || 0; // cm
  if (flakes > 0) return out('cloudy', 1, { snow: true, snowfall: unit(clamp(0.3 + 0.6 * (flakes / 1.5), 0.3, 0.9)) });
  if (wet > 0) return out('rain', 1, { rain: clamp(0.3 + 0.6 * (wet / 4), 0.3, 0.9) });
  const sky = cloud ?? 0;
  return out(sky < 0.25 ? 'clear' : sky < 0.7 ? 'partly' : 'cloudy', sky);
}

// Coordinates always go out with 2 decimals (about 1 km), whatever is passed in.
function urlFor(place) {
  const latitude = clamp(Number(place.latitude) || 0, -90, 90).toFixed(2);
  const longitude = clamp(Number(place.longitude) || 0, -180, 180).toFixed(2);
  return `${API}?latitude=${latitude}&longitude=${longitude}&current=${FIELDS}`;
}

const round2 = (n) => Math.round(n * 100) / 100;

// One line of plain text, without control or bidi-override characters.
function cleanText(value, max = 80) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

// A place the user chose themselves, from searchPlaces(). Untrusted like the rest.
function customPlace(value) {
  if (value === null || typeof value !== 'object') return null;
  const latitude = number(value.latitude, -90, 90);
  const longitude = number(value.longitude, -180, 180);
  const name = cleanText(value.name);
  if (latitude === null || longitude === null || !name) return null;
  return { name, latitude: round2(latitude), longitude: round2(longitude), timeZone: null };
}

// Fetch and parse a small JSON answer. -> { value } | { reason: 'offline' | 'bad-response' }
async function fetchJson(fetch, url, timeoutMs, maxBody = MAX_BODY) {
  if (typeof fetch !== 'function') return { reason: 'offline' };
  const controller = new AbortController();
  let timer;
  // Raced as well as aborted, in case the fetch ignores the signal.
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve({ reason: 'offline' }); }, timeoutMs);
  });
  const request = (async () => {
    let body;
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        headers: { accept: 'application/json' },
      });
      if (!response || response.ok !== true) return { reason: 'bad-response' };
      body = await response.text();
    } catch {
      return { reason: 'offline' };
    }
    if (typeof body !== 'string' || body.length > maxBody) return { reason: 'bad-response' };
    try {
      return { value: JSON.parse(body) };
    } catch {
      return { reason: 'bad-response' };
    }
  })();
  try {
    return await Promise.race([request, timeout]);
  } catch {
    return { reason: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

// Cities matching what the user typed, best first. Never throws.
// -> { ok: true, places: [{ name, region, latitude, longitude }] }   (region: "Illinois, United States")
// -> { ok: false, reason: 'too-short' | 'offline' | 'bad-response' }
async function searchPlaces({ query, fetch, timeoutMs = 8000 } = {}) {
  const text = cleanText(query, 60);
  if (text.length < 2) return { ok: false, reason: 'too-short' };
  const url = `${GEOCODING}?name=${encodeURIComponent(text)}&count=6&language=en&format=json`;
  const answer = await fetchJson(fetch, url, timeoutMs, MAX_SEARCH_BODY);
  if (answer.reason) return { ok: false, reason: answer.reason };
  const value = answer.value;
  if (value === null || typeof value !== 'object') return { ok: false, reason: 'bad-response' };
  if (value.results === undefined) return { ok: true, places: [] }; // no match: the key is left out
  if (!Array.isArray(value.results)) return { ok: false, reason: 'bad-response' };
  const places = [];
  for (const item of value.results.slice(0, 6)) {
    const place = customPlace(item);
    if (!place) continue;
    const region = [item.admin1, item.country].map((part) => cleanText(part, 40))
      .filter((part) => part && part !== place.name).join(', ');
    places.push({ name: place.name, region, latitude: place.latitude, longitude: place.longitude });
  }
  return { ok: true, places };
}

// Never throws. `place` (the user's own city, from searchPlaces) wins over the time zone.
// -> { ok: true, place, kind, cloud, rain, snow, fog, thunder, code,
//      snowfall, wind, detail, temperature (°C or null), isDay (boolean or null), fetchedAt }
// -> { ok: false, place (may be null), reason: 'no-place' | 'offline' | 'bad-response' }
async function getWeather({ timeZone, place: chosen, fetch, now = Date.now(), timeoutMs = 8000 } = {}) {
  const place = customPlace(chosen) || placeFor(timeZone);
  if (!place) return { ok: false, place: null, reason: 'no-place' };
  const fail = (reason) => ({ ok: false, place, reason });
  const answer = await fetchJson(fetch, urlFor(place), timeoutMs);
  if (answer.reason) return fail(answer.reason);
  const current = answer.value?.current;
  if (current === null || typeof current !== 'object') return fail('bad-response');
  // WMO codes are whole numbers from 0 to 99.
  const code = current.weather_code;
  if (!Number.isInteger(code) || code < 0 || code > 99) return fail('bad-response');

  const temperature = number(current.temperature_2m, -100, 70);
  const isDay = current.is_day === 1 ? true : current.is_day === 0 ? false : null;
  return {
    ok: true,
    place,
    ...classify(current),
    code,
    temperature: temperature === null ? null : Math.round(temperature * 10) / 10,
    isDay,
    fetchedAt: now,
  };
}

module.exports = { placeFor, customPlace, classify, urlFor, getWeather, searchPlaces };
