'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { placeFor, classify, urlFor, getWeather } = require('../src/main/weather.js');
const PLACES = require('../src/main/places.json');
const { parseCoordinates, parseLinks, build, serialize } = require('../scripts/make-places.js');

const near = (actual, expected, tolerance = 0.1) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

// A fetch that answers with the given body, and records what it was asked.
function fakeFetch(body, { status = 200 } = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
  fetch.calls = calls;
  return fetch;
}

const answer = (current) => ({ latitude: 41.85, longitude: -87.65, current });
const SUNNY = { weather_code: 0, cloud_cover: 5, precipitation: 0, rain: 0, showers: 0, snowfall: 0, is_day: 1, temperature_2m: 21.34 };

// --- the generator ---------------------------------------------------------

test('coordinates: both ISO 6709 forms and all signs', () => {
  const [lat, lon] = parseCoordinates('+4151-08739'); // America/Chicago
  near(lat, 41.85, 0.001);
  near(lon, -87.65, 0.001);
  const [lat2, lon2] = parseCoordinates('-335200+1511300'); // seconds, south and east
  near(lat2, -33.8667, 0.001);
  near(lon2, 151.2167, 0.001);
  const [lat3, lon3] = parseCoordinates('+513030-0000731'); // Europe/London
  near(lat3, 51.5083, 0.001);
  near(lon3, -0.1253, 0.001);
  assert.deepEqual(parseCoordinates('-0000+00000'), [0, 0]);
  near(parseCoordinates('-9000+18000')[0], -90, 0);
});

test('coordinates: anything else is refused', () => {
  for (const bad of ['', '4151-08739', '+4151-8739', '+415100-08739', '+4151-0873900', '+9100+00000',
    '+0000+18100', '+4151-08739 ', 'abc', null, undefined, 12]) {
    assert.equal(parseCoordinates(bad), null, String(bad));
  }
});

test('generator: links are flattened, placeless ones dropped, output is sorted and stable', () => {
  const tab = '# comment\nUS\t+4151-08739\tAmerica/Chicago\tCentral\nAA\t+0100+00200\tB/Own\n';
  const zi = 'L America/Chicago US/Central\nL US/Central Old/Chain\nL Etc/UTC UTC\nL America/Chicago B/Own\nZ x 0 - x\n';
  assert.deepEqual(parseLinks(zi)['US/Central'], 'America/Chicago');
  const data = build([tab], zi);
  assert.deepEqual(data.zones, { 'America/Chicago': [41.85, -87.65], 'B/Own': [1, 2] });
  assert.equal(data.links['US/Central'], 'America/Chicago');
  assert.equal(data.links['Old/Chain'], 'America/Chicago');
  assert.equal(data.links.CST6CDT, 'America/Chicago');
  assert.ok(!('UTC' in data.links) && !('B/Own' in data.links) && !('EST' in data.links));
  assert.deepEqual(Object.keys(data.links), Object.keys(data.links).toSorted());
  assert.equal(serialize(data), serialize(build([tab], zi)));
  assert.deepEqual(JSON.parse(serialize(data)).zones, data.zones);
});

test('places.json: well-formed', () => {
  assert.match(PLACES._source, /public domain/);
  assert.ok(Object.keys(PLACES.zones).length > 300);
  for (const [zone, place] of Object.entries(PLACES.zones)) {
    assert.ok(Array.isArray(place) && place.length === 2, zone);
    const [latitude, longitude] = place;
    assert.ok(Number.isFinite(latitude) && Math.abs(latitude) <= 90, zone);
    assert.ok(Number.isFinite(longitude) && Math.abs(longitude) <= 180, zone);
    assert.equal(latitude, Number(latitude.toFixed(2)), zone);
    assert.equal(longitude, Number(longitude.toFixed(2)), zone);
  }
  for (const [alias, zone] of Object.entries(PLACES.links)) {
    assert.ok(Object.hasOwn(PLACES.zones, zone), `${alias} -> ${zone}`);
    assert.ok(!Object.hasOwn(PLACES.zones, alias), alias);
  }
});

// --- placeFor --------------------------------------------------------------

test('placeFor: known zones', () => {
  const known = {
    'America/Chicago': [41.85, -87.65, 'Chicago'],
    'Europe/London': [51.51, -0.13, 'London'],
    'Asia/Tokyo': [35.65, 139.74, 'Tokyo'],
    'Australia/Sydney': [-33.87, 151.22, 'Sydney'],
    'Asia/Kolkata': [22.53, 88.37, 'Kolkata'],
  };
  for (const [zone, [latitude, longitude, name]] of Object.entries(known)) {
    const place = placeFor(zone);
    near(place.latitude, latitude);
    near(place.longitude, longitude);
    assert.equal(place.name, name);
    assert.equal(place.timeZone, zone);
  }
});

test('placeFor: the name is the last part of the zone id', () => {
  assert.equal(placeFor('America/Argentina/Buenos_Aires').name, 'Buenos Aires');
  assert.equal(placeFor('America/New_York').name, 'New York');
  assert.equal(placeFor('America/Port_of_Spain').name, 'Port of Spain');
});

test('placeFor: old names resolve to their zone', () => {
  assert.deepEqual(placeFor('Asia/Calcutta'), placeFor('Asia/Kolkata'));
  assert.deepEqual(placeFor('US/Central'), placeFor('America/Chicago'));
  assert.equal(placeFor('US/Central').timeZone, 'America/Chicago');
  assert.equal(placeFor('Europe/Kiev').name, 'Kyiv');
  assert.equal(placeFor('America/Indianapolis').name, 'Indianapolis');
  assert.equal(placeFor('EST5EDT').name, 'New York');
});

test('placeFor: null when there is no place', () => {
  for (const zone of ['UTC', 'Etc/UTC', 'Etc/GMT+5', 'GMT', 'Zulu', 'Factory', '', 'Nowhere/Atlantis',
    'america/chicago', ' America/Chicago', '__proto__', 'constructor', 'toString', 'hasOwnProperty',
    'A'.repeat(10000), null, undefined, 42, {}, [], ['America/Chicago'], Symbol('x'), () => 'UTC']) {
    assert.equal(placeFor(zone), null, String(zone));
  }
});

test('placeFor: every time zone this runtime knows resolves', () => {
  const placeless = /^(UTC|UCT|GMT|Universal|Zulu|Greenwich|Factory|Etc\/.*|GMT[+-]?\d+)$/;
  const missing = Intl.supportedValuesOf('timeZone').filter((zone) => !placeless.test(zone) && !placeFor(zone));
  assert.deepEqual(missing, []);
  // The zone this computer is in, too.
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!placeless.test(here)) assert.ok(placeFor(here), here);
});

// --- classify --------------------------------------------------------------

const kinds = (codes) => codes.map((code) => classify({ weather_code: code, cloud_cover: 50, precipitation: 0.2 }));

test('classify: clear, partly, cloudy, fog', () => {
  for (const code of [0, 1]) {
    for (const cover of [0, 10, 60, 100]) {
      const w = classify({ weather_code: code, cloud_cover: cover });
      assert.equal(w.kind, 'clear');
      assert.ok(w.cloud >= 0 && w.cloud <= 0.25);
      assert.equal(w.rain, 0);
    }
  }
  assert.equal(classify({ weather_code: 0, cloud_cover: 10 }).cloud, 0.1);
  for (const cover of [0, 40, 100]) {
    const w = classify({ weather_code: 2, cloud_cover: cover });
    assert.equal(w.kind, 'partly');
    assert.ok(w.cloud >= 0.35 && w.cloud <= 0.65);
  }
  assert.ok(classify({ weather_code: 2, cloud_cover: 90 }).cloud > classify({ weather_code: 2, cloud_cover: 20 }).cloud);
  for (const code of [3, 45, 48]) {
    for (const cover of [0, 90, 100, undefined]) {
      const w = classify({ weather_code: code, cloud_cover: cover });
      assert.equal(w.kind, 'cloudy');
      assert.ok(w.cloud >= 0.85 && w.cloud <= 1);
      assert.equal(w.fog, code !== 3);
      assert.equal(w.rain, 0);
      assert.equal(w.snow, false);
    }
  }
});

test('classify: every rain code, with its intensity band', () => {
  const bands = {
    51: [0.15, 0.4], 53: [0.2, 0.4], 55: [0.2, 0.45], 56: [0.15, 0.4], 57: [0.2, 0.45],
    61: [0.4, 0.5], 80: [0.4, 0.5], 66: [0.4, 0.5],
    63: [0.6, 0.7], 81: [0.6, 0.7],
    65: [0.85, 0.95], 82: [0.85, 0.95], 67: [0.85, 0.95],
    95: [0.85, 0.95], 96: [0.85, 0.95], 99: [0.85, 0.95],
  };
  for (const [code, [lo, hi]] of Object.entries(bands)) {
    for (const precipitation of [undefined, 0, 0.1, 1, 50, 1e9]) {
      const w = classify({ weather_code: Number(code), cloud_cover: 30, precipitation });
      assert.equal(w.kind, 'rain', code);
      assert.equal(w.cloud, 1, code);
      assert.ok(w.rain >= lo && w.rain <= hi, `${code}: ${w.rain}`);
      assert.equal(w.thunder, Number(code) >= 95, code);
      assert.equal(w.snow, false);
    }
  }
  // Heavier codes rain harder.
  const [drizzle, light, moderate, heavy] = kinds([53, 61, 63, 65]).map((w) => w.rain);
  assert.ok(drizzle < light && light < moderate && moderate < heavy);
});

test('classify: the amount nudges the intensity but does not leave the band', () => {
  const dry = classify({ weather_code: 61, precipitation: 0 }).rain;
  const usual = classify({ weather_code: 61 }).rain;
  const wet = classify({ weather_code: 61, precipitation: 30 }).rain;
  assert.ok(dry < usual && usual < wet);
  assert.ok(wet < classify({ weather_code: 63, precipitation: 0 }).rain);
});

test('classify: snow falls under a full sky, harder for the heavier codes', () => {
  for (const code of [71, 73, 75, 77, 85, 86]) {
    const w = classify({ weather_code: code, cloud_cover: 20, precipitation: 1 });
    assert.deepEqual([w.kind, w.cloud, w.rain, w.snow, w.fog, w.thunder], ['cloudy', 1, 0, true, false, false]);
    assert.ok(w.snowfall >= 0.3 && w.snowfall <= 0.9, String(code));
  }
  assert.ok(classify({ weather_code: 75 }).snowfall > classify({ weather_code: 71 }).snowfall);
  assert.equal(classify({ weather_code: 3 }).snowfall, 0);
});

test('classify: wind rises with speed and gusts, and words name the finer kinds', () => {
  const wind = (speed, gusts) => classify({ weather_code: 3, wind_speed_10m: speed, wind_gusts_10m: gusts }).wind;
  assert.equal(wind(5, 8), 0);
  assert.equal(wind(undefined, undefined), 0);
  assert.equal(wind('40', {}), 0);
  assert.ok(wind(30, 0) > 0.3 && wind(30, 0) < 0.6);
  assert.ok(wind(10, 70) > wind(10, 30));
  assert.equal(wind(90, 120), 1);
  assert.equal(wind(1e9, -4), 1);
  assert.equal(classify({ weather_code: 53 }).detail, 'drizzle');
  assert.equal(classify({ weather_code: 81 }).detail, 'showers');
  assert.equal(classify({ weather_code: 67 }).detail, 'freezing rain');
  assert.equal(classify({ weather_code: 99 }).detail, 'hail');
  assert.equal(classify({ weather_code: 63 }).detail, '');
});

test('classify: an unknown code falls back on cloud cover and precipitation', () => {
  for (const code of [4, 17, 50, 58, 70, 94, 100, -1, 61.5, undefined]) {
    assert.equal(classify({ weather_code: code, cloud_cover: 10 }).kind, 'clear', String(code));
    assert.equal(classify({ weather_code: code, cloud_cover: 24.9 }).kind, 'clear');
    assert.equal(classify({ weather_code: code, cloud_cover: 25 }).kind, 'partly');
    assert.equal(classify({ weather_code: code, cloud_cover: 69 }).kind, 'partly');
    assert.equal(classify({ weather_code: code, cloud_cover: 70 }).kind, 'cloudy');
    assert.equal(classify({ weather_code: code, cloud_cover: 40 }).cloud, 0.4);
    const rain = classify({ weather_code: code, cloud_cover: 10, precipitation: 0.5 });
    assert.equal(rain.kind, 'rain');
    assert.equal(rain.cloud, 1);
    assert.ok(rain.rain >= 0.3 && rain.rain <= 0.9);
    assert.equal(classify({ weather_code: code, snowfall: 0.4, precipitation: 0.4 }).snow, true);
  }
});

test('classify: junk never throws and always gives a drawable answer', () => {
  const junk = [undefined, null, 0, 'rain', [], {}, { weather_code: '61' }, { weather_code: NaN },
    { weather_code: Infinity, cloud_cover: Infinity, precipitation: -Infinity },
    { weather_code: 1e308, cloud_cover: '100', precipitation: '9' },
    { weather_code: 2, cloud_cover: -500 }, { weather_code: 2, cloud_cover: 1e12 },
    { weather_code: 61, precipitation: NaN }, { weather_code: 61, precipitation: -5 },
    { weather_code: { valueOf: () => 61 }, cloud_cover: [50], precipitation: {} },
    JSON.parse('{"__proto__": {"weather_code": 61}, "constructor": 3}')];
  for (const input of junk) {
    const w = classify(input);
    assert.ok(['clear', 'partly', 'cloudy', 'rain'].includes(w.kind));
    assert.ok(Number.isFinite(w.cloud) && w.cloud >= 0 && w.cloud <= 1);
    assert.ok(Number.isFinite(w.rain) && w.rain >= 0 && w.rain <= 1);
    assert.equal(w.rain > 0, w.kind === 'rain');
    for (const flag of ['snow', 'fog', 'thunder']) assert.equal(typeof w[flag], 'boolean');
    assert.deepEqual(Object.keys(w), ['kind', 'cloud', 'rain', 'snow', 'fog', 'thunder', 'snowfall', 'wind', 'detail']);
    assert.ok(w.snowfall >= 0 && w.snowfall <= 1 && w.wind >= 0 && w.wind <= 1 && typeof w.detail === 'string');
  }
  // Strings are not numbers: this is not rain.
  assert.equal(classify({ weather_code: '61' }).kind, 'clear');
});

// --- urlFor ----------------------------------------------------------------

test('urlFor: one host, 2-decimal coordinates, the documented fields', () => {
  const url = new URL(urlFor(placeFor('America/Chicago')));
  assert.equal(url.origin, 'https://api.open-meteo.com');
  assert.equal(url.pathname, '/v1/forecast');
  assert.deepEqual([...url.searchParams.keys()], ['latitude', 'longitude', 'current']);
  assert.equal(url.searchParams.get('latitude'), '41.85');
  assert.equal(url.searchParams.get('longitude'), '-87.65');
  assert.equal(url.searchParams.get('current'),
    'weather_code,cloud_cover,precipitation,rain,showers,snowfall,is_day,temperature_2m,wind_speed_10m,wind_gusts_10m');
});

test('urlFor: every place, and whatever else is passed in', () => {
  const places = [...Object.keys(PLACES.zones), ...Object.keys(PLACES.links)].map(placeFor);
  places.push({ latitude: 41.123456789, longitude: -87.987654321 },
    { latitude: '1&evil=1', longitude: 'https://example.com/' },
    { latitude: 1e9, longitude: -1e9 }, { latitude: NaN, longitude: Infinity }, {});
  for (const place of places) {
    assert.match(urlFor(place),
      /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=-?\d{1,2}\.\d{2}&longitude=-?\d{1,3}\.\d{2}&current=[a-z0-9_,]+$/);
  }
});

// --- getWeather ------------------------------------------------------------

test('getWeather: success', async () => {
  const fetch = fakeFetch(answer(SUNNY));
  const weather = await getWeather({ timeZone: 'US/Central', fetch, now: 1234 });
  assert.deepEqual(weather, {
    ok: true,
    place: { name: 'Chicago', latitude: 41.85, longitude: -87.65, timeZone: 'America/Chicago' },
    kind: 'clear', cloud: 0.05, rain: 0, snow: false, fog: false, thunder: false,
    snowfall: 0, wind: 0, detail: '',
    code: 0, temperature: 21.3, isDay: true, fetchedAt: 1234,
  });
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, urlFor(weather.place));
  assert.equal(new URL(fetch.calls[0].url).host, 'api.open-meteo.com');
  assert.ok(fetch.calls[0].options.signal instanceof AbortSignal);
  assert.equal(fetch.calls[0].options.credentials, 'omit');
});

test('getWeather: rain at night, and a default clock', async () => {
  const before = Date.now();
  const weather = await getWeather({
    timeZone: 'Europe/London',
    fetch: fakeFetch(answer({ weather_code: 63, cloud_cover: 100, precipitation: 1.2, is_day: 0, temperature_2m: -3 })),
  });
  assert.equal(weather.ok, true);
  assert.equal(weather.kind, 'rain');
  assert.ok(weather.rain > 0.6 && weather.rain < 0.7);
  assert.equal(weather.isDay, false);
  assert.equal(weather.temperature, -3);
  assert.ok(weather.fetchedAt >= before && weather.fetchedAt <= Date.now());
});

test('getWeather: no place, and nothing is requested', async () => {
  for (const timeZone of ['UTC', 'Etc/GMT+5', '__proto__', undefined, 7]) {
    const fetch = fakeFetch(answer(SUNNY));
    assert.deepEqual(await getWeather({ timeZone, fetch }), { ok: false, place: null, reason: 'no-place' });
    assert.equal(fetch.calls.length, 0);
  }
  assert.deepEqual(await getWeather(), { ok: false, place: null, reason: 'no-place' });
});

test('getWeather: offline', async () => {
  const place = placeFor('Asia/Tokyo');
  const offline = { ok: false, place, reason: 'offline' };
  const rejects = async () => { throw new TypeError('net::ERR_INTERNET_DISCONNECTED'); };
  assert.deepEqual(await getWeather({ timeZone: 'Asia/Tokyo', fetch: rejects }), offline);
  const throws = () => { throw new Error('boom'); };
  assert.deepEqual(await getWeather({ timeZone: 'Asia/Tokyo', fetch: throws }), offline);
  const cutOff = async () => ({ ok: true, text: async () => { throw new Error('connection reset'); } });
  assert.deepEqual(await getWeather({ timeZone: 'Asia/Tokyo', fetch: cutOff }), offline);
  assert.deepEqual(await getWeather({ timeZone: 'Asia/Tokyo' }), offline);
  assert.deepEqual(await getWeather({ timeZone: 'Asia/Tokyo', fetch: 'nope' }), offline);
});

test('getWeather: timeout aborts the request', async () => {
  let signal;
  const never = (_url, options) => { signal = options.signal; return new Promise(() => {}); };
  const started = Date.now();
  const weather = await getWeather({ timeZone: 'Asia/Tokyo', fetch: never, timeoutMs: 20 });
  assert.deepEqual(weather, { ok: false, place: placeFor('Asia/Tokyo'), reason: 'offline' });
  assert.equal(signal.aborted, true);
  assert.ok(Date.now() - started < 2000);

  // A body that never arrives counts too.
  const stalls = async () => ({ ok: true, text: () => new Promise(() => {}) });
  assert.equal((await getWeather({ timeZone: 'Asia/Tokyo', fetch: stalls, timeoutMs: 20 })).reason, 'offline');

  // A fetch that honours the signal rejects with an AbortError.
  const honours = (_url, { signal: s }) => new Promise((_resolve, reject) => {
    s.addEventListener('abort', () => reject(s.reason));
  });
  assert.equal((await getWeather({ timeZone: 'Asia/Tokyo', fetch: honours, timeoutMs: 20 })).reason, 'offline');
});

test('getWeather: a quick answer leaves no timer behind', async () => {
  const weather = await getWeather({ timeZone: 'Asia/Tokyo', fetch: fakeFetch(answer(SUNNY)), timeoutMs: 60_000 });
  assert.equal(weather.ok, true);
  // If the timer were still pending, node --test would wait a minute here.
});

test('getWeather: bad responses', async () => {
  const place = placeFor('Australia/Sydney');
  const bad = { ok: false, place, reason: 'bad-response' };
  const get = (fetch) => getWeather({ timeZone: 'Australia/Sydney', fetch });
  assert.deepEqual(await get(fakeFetch(answer(SUNNY), { status: 500 })), bad);
  assert.deepEqual(await get(fakeFetch(answer(SUNNY), { status: 404 })), bad);
  assert.deepEqual(await get(fakeFetch(answer(SUNNY), { status: 302 })), bad);
  for (const body of ['', 'not json', '<html>captive portal</html>', '{"current":', 'null', '[]', '"x"', '{}',
    '{"current":null}', '{"current":[]}', '{"current":"x"}', '{"current":{}}', '{"error":true,"reason":"x"}',
    '{"current":{"weather_code":"0"}}', '{"current":{"weather_code":null}}', '{"current":{"weather_code":1.5}}',
    '{"current":{"weather_code":-1}}', '{"current":{"weather_code":100}}', '{"current":{"weather_code":1e999}}',
    '{"current":{"weather_code":[61]}}', '{"__proto__":{"current":{"weather_code":0}}}',
    `{"current":{"weather_code":0},"pad":"${'x'.repeat(70000)}"}`]) {
    assert.deepEqual(await get(fakeFetch(body)), bad, body.slice(0, 60));
  }
  assert.deepEqual(await get(async () => undefined), bad);
  assert.deepEqual(await get(async () => ({ ok: 'yes', text: async () => JSON.stringify(answer(SUNNY)) })), bad);
  assert.deepEqual(await get(async () => ({ ok: true, text: async () => ({ current: SUNNY }) })), bad);
});

test('getWeather: hostile values are dropped or clamped', async () => {
  const get = async (current) => {
    const body = typeof current === 'string' ? current : JSON.stringify(answer(current));
    const weather = await getWeather({ timeZone: 'America/Chicago', fetch: fakeFetch(body), now: 1 });
    assert.equal(weather.ok, true);
    assert.ok(Number.isFinite(weather.cloud) && weather.cloud >= 0 && weather.cloud <= 1);
    assert.ok(Number.isFinite(weather.rain) && weather.rain >= 0 && weather.rain <= 1);
    assert.ok(weather.temperature === null || (weather.temperature >= -100 && weather.temperature <= 70));
    assert.ok([true, false, null].includes(weather.isDay));
    assert.deepEqual(Object.keys(weather),
      ['ok', 'place', 'kind', 'cloud', 'rain', 'snow', 'fog', 'thunder', 'snowfall', 'wind', 'detail', 'code', 'temperature', 'isDay', 'fetchedAt']);
    return weather;
  };

  const strings = await get({ weather_code: 3, cloud_cover: '<script>', precipitation: '9', is_day: '1', temperature_2m: '20' });
  assert.equal(strings.kind, 'cloudy');
  assert.equal(strings.temperature, null);
  assert.equal(strings.isDay, null);

  const huge = await get({ weather_code: 61, cloud_cover: 1e300, precipitation: 1e300, is_day: 2, temperature_2m: 1e300 });
  assert.equal(huge.kind, 'rain');
  assert.ok(huge.rain <= 0.5);
  assert.equal(huge.temperature, 70);
  assert.equal(huge.isDay, null);

  const negative = await get({ weather_code: 2, cloud_cover: -1e300, precipitation: -4, is_day: -1, temperature_2m: -1e300 });
  assert.equal(negative.cloud, 0.35);
  assert.equal(negative.temperature, -100);

  // JSON has no NaN or Infinity, but 1e999 parses to Infinity.
  const infinite = await get('{"current":{"weather_code":0,"cloud_cover":1e999,"temperature_2m":-1e999,"is_day":1e999}}');
  assert.equal(infinite.cloud, 0);
  assert.equal(infinite.temperature, null);
  assert.equal(infinite.isDay, null);

  const objects = await get({ weather_code: 0, cloud_cover: { valueOf: 1 }, precipitation: [1], is_day: true, temperature_2m: null });
  assert.equal(objects.kind, 'clear');
  assert.equal(objects.isDay, null);

  // Extra fields in the answer are not passed on, and the place is ours, not theirs.
  const extra = await get({ ...SUNNY, kind: 'rain', ok: false, place: 'elsewhere', fetchedAt: 99, evil: '<img>' });
  assert.equal(extra.kind, 'clear');
  assert.equal(extra.place.name, 'Chicago');
  assert.equal(extra.fetchedAt, 1);
});

test('getWeather: only ever asks api.open-meteo.com, with 2-decimal coordinates', async () => {
  const fetch = fakeFetch(answer(SUNNY));
  const zones = [...Intl.supportedValuesOf('timeZone'), ...Object.keys(PLACES.links), 'UTC', 'x', '__proto__'];
  for (const timeZone of zones) await getWeather({ timeZone, fetch });
  assert.ok(fetch.calls.length > 400);
  for (const { url } of fetch.calls) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.host, 'api.open-meteo.com');
    assert.equal(parsed.username + parsed.password + parsed.hash, '');
    assert.match(parsed.searchParams.get('latitude'), /^-?\d{1,2}\.\d{2}$/);
    assert.match(parsed.searchParams.get('longitude'), /^-?\d{1,3}\.\d{2}$/);
    assert.ok(!url.includes('timezone') && !/[A-Z]/.test(parsed.search));
  }
});

// ---- the user's own city -----------------------------------------------------------------------

const { searchPlaces, customPlace } = require('../src/main/weather.js');
const reply = (value, ok = true) => async () => ({ ok, text: async () => JSON.stringify(value) });

test('searchPlaces returns cleaned, rounded places and asks only the geocoding host', async () => {
  let asked = '';
  const fetch = async (url) => {
    asked = url;
    return { ok: true, text: async () => JSON.stringify({ results: [
      { name: 'Austin', admin1: 'Texas', country: 'United States', latitude: 30.26715, longitude: -97.74306 },
      { name: 'Bad', latitude: 'x', longitude: 3 },
      { name: 'Evil\u202e\n<b>', admin1: 'Evil\u202e\n<b>', country: 7, latitude: 1, longitude: 2 },
    ] }) };
  };
  const found = await searchPlaces({ query: '  Austin & co ', fetch });
  assert.equal(new URL(asked).host, 'geocoding-api.open-meteo.com');
  assert.equal(new URL(asked).searchParams.get('name'), 'Austin & co');
  assert.deepEqual(found, { ok: true, places: [
    { name: 'Austin', region: 'Texas, United States', latitude: 30.27, longitude: -97.74 },
    { name: 'Evil <b>', region: '', latitude: 1, longitude: 2 },
  ] });
});

test('searchPlaces: nothing found, short queries and failures', async () => {
  assert.deepEqual(await searchPlaces({ query: 'Zzzzzz', fetch: reply({ generationtime_ms: 1 }) }), { ok: true, places: [] });
  assert.equal((await searchPlaces({ query: 'a', fetch: reply({}) })).reason, 'too-short');
  assert.equal((await searchPlaces({ query: 12, fetch: reply({}) })).reason, 'too-short');
  assert.equal((await searchPlaces({ query: 'Paris', fetch: reply({ results: 'no' }) })).reason, 'bad-response');
  assert.equal((await searchPlaces({ query: 'Paris', fetch: reply(null) })).reason, 'bad-response');
  assert.equal((await searchPlaces({ query: 'Paris', fetch: reply({}, false) })).reason, 'bad-response');
  assert.equal((await searchPlaces({ query: 'Paris', fetch: async () => { throw new Error('down'); } })).reason, 'offline');
  assert.equal((await searchPlaces({ query: 'Paris', fetch: () => new Promise(() => {}), timeoutMs: 20 })).reason, 'offline');
});

test('a chosen city wins over the time zone, and a bad one is ignored', async () => {
  let asked = '';
  const fetch = async (url) => {
    asked = url;
    return { ok: true, text: async () => JSON.stringify({ current: { weather_code: 3, cloud_cover: 100 } }) };
  };
  const place = { name: 'Austin', latitude: 30.26715, longitude: -97.74306 };
  const weather = await getWeather({ timeZone: 'Europe/London', place, fetch });
  assert.equal(weather.place.name, 'Austin');
  assert.match(asked, /latitude=30\.27&longitude=-97\.74&/);
  for (const bad of [null, 'Austin', {}, { name: '', latitude: 1, longitude: 1 }, { name: 'X', latitude: NaN, longitude: 1 }]) {
    assert.equal(customPlace(bad), null);
    assert.equal((await getWeather({ timeZone: 'Europe/London', place: bad, fetch })).place.name, 'London');
  }
  assert.deepEqual(customPlace({ name: 'Pole', latitude: 500, longitude: -500 }),
    { name: 'Pole', latitude: 90, longitude: -180, timeZone: null });
});
