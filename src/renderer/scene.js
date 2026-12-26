/*
 * Turns "what the weather is" and "where the sun is" into what is drawn and heard.
 * Pure: no DOM, no clock. Classic script exposing globalThis.WeatherScene; also require()-able in Node.
 */
(function (root) {
  'use strict';

  // 'live' follows the weather; the others are picked by hand and ignore it.
  const MODES = ['live', 'sunny', 'cloudy', 'rain', 'storm', 'snow', 'fog', 'night'];
  const MODE_LABELS = {
    live: 'Live weather', sunny: 'Sun', cloudy: 'Clouds', rain: 'Rain', storm: 'Storm', snow: 'Snow', fog: 'Fog', night: 'Night',
  };
  const FIXED = {
    rain: { kind: 'rain', cloud: 1, rain: 0.6 },
    storm: { kind: 'rain', cloud: 1, rain: 0.9, thunder: true, wind: 0.45 },
    snow: { kind: 'cloudy', cloud: 1, snow: true, snowfall: 0.6 },
    fog: { kind: 'cloudy', cloud: 0.9, fog: true },
    cloudy: { kind: 'cloudy', cloud: 1 },
    sunny: { kind: 'clear', cloud: 0.08 },
    night: { kind: 'clear', cloud: 0.08 },
  };
  // With no connection the app is what it always was: rain.
  const OFFLINE = FIXED.rain;
  // While the first answer is on its way: a quiet sky, so that nothing has to be taken back.
  const WAITING = { kind: 'partly', cloud: 0.3 };

  // 'auto' goes by the date and the hemisphere.
  const SEASONS = ['auto', 'spring', 'summer', 'fall', 'winter'];
  const SEASON_LABELS = { auto: 'Auto', spring: 'Spring', summer: 'Summer', fall: 'Fall', winter: 'Winter' };
  const TROPICS = 15; // degrees: nearer the equator than this there are no four seasons to show
  // What each season does to the living things: [birds, crickets, frogs, cicadas]
  const LIFE = {
    spring: [1, 0.5, 0.8, 0],
    summer: [0.8, 1, 0, 0.6],
    fall: [0.5, 0.6, 0, 0],
    winter: [0.3, 0, 0, 0],
  };

  const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const lerp = (a, b, t) => a + (b - a) * t;

  /** The season at a latitude on a date (by calendar month, as weather services count them). */
  function seasonFor(date, latitude) {
    if (!Number.isFinite(latitude) || Math.abs(latitude) < TROPICS) return 'summer';
    const month = date.getMonth(); // 0 = January
    const north = ['winter', 'spring', 'summer', 'fall'][Math.floor(((month + 1) % 12) / 3)];
    if (latitude > 0) return north;
    return { winter: 'summer', spring: 'fall', summer: 'winter', fall: 'spring' }[north];
  }

  /**
   * mode     one of MODES
   * season   'spring' | 'summer' | 'fall' | 'winter'
   * weather  an answer of desktop.getWeather(), or null while the first one is awaited
   * sky      SunClock.skyAt(): { isDay, daylight, progress, moonPhase }
   * ->  { sky:    for AsciiSky.setScene
   *       rain:   for AsciiRain.setAmount
   *       drift:  for AsciiDrift.setScene (snow, leaves, blossom, fireflies)
   *       sound:  for RainSound.setScene
   *       storm:  0, or how strong the lightning and thunder are
   *       kind, live }   live: the picture shows the real weather (false when picked by hand or offline)
   */
  function compose({ mode = 'live', season = 'summer', weather = null, sky }) {
    const fixed = Object.hasOwn(FIXED, mode) ? FIXED[mode] : null;
    const live = !fixed && Boolean(weather && weather.ok);
    const w = fixed || (live ? weather : weather ? OFFLINE : WAITING);
    const life = Object.hasOwn(LIFE, season) ? LIFE[season] : LIFE.summer;
    const cloud = clamp01(w.cloud);
    const wet = w.kind === 'rain' ? Math.max(0.2, clamp01(w.rain)) : 0;
    const snowing = !wet && w.snow ? Math.max(0.25, clamp01(w.snowfall) || 0.5) : 0;
    const fog = w.fog ? 1 : 0;
    const wind = clamp01(w.wind);
    const storm = wet && w.thunder ? lerp(0.5, 1, wet) : 0;
    const dry = !wet && !snowing;

    let { isDay, daylight, progress } = sky;
    // A sun asked for at night stands at noon; a night asked for by day is midnight.
    if (mode === 'sunny' && !isDay) { isDay = true; daylight = 1; progress = 0.5; }
    if (mode === 'sunny') daylight = Math.max(daylight, 0.75);
    if (mode === 'night') {
      if (isDay) progress = 0.5;
      isDay = false;
      daylight = 0;
    }
    daylight = clamp01(daylight);
    const dark = 1 - daylight;

    // Living things keep quiet in rain and snow, and quieter in fog and wind.
    const open = 1 - cloud;
    const hush = dry ? (fog ? 0.35 : 1) * (1 - 0.7 * wind) : 0;
    const birds = hush * life[0] * daylight * lerp(0.15, 1, open);

    // How much air is heard: little under rain and snow, more under cloud, most in a wind.
    let air = wet ? 0.15 : snowing ? 0.1 : fog ? 0.3 : lerp(0.2, 0.8, cloud);
    if (dry && !fog && season === 'fall') air = Math.max(air, 0.45); // dry leaves
    if (dry && !fog && season === 'winter') air = Math.max(air, lerp(0.25, 0.55, dark)); // nothing else is awake
    air = lerp(air, 1, wind * (wet ? 0.5 : 1));

    return {
      kind: w.kind,
      live,
      storm,
      sky: {
        isDay, daylight, progress: clamp01(progress), moonPhase: sky.moonPhase,
        cloud, rain: wet, fog, wind, birds: isDay ? birds : 0,
      },
      rain: wet ? lerp(0.45, 1, wet) : 0,
      drift: {
        snow: snowing,
        leaves: season === 'fall' && !snowing ? lerp(0.35, 1, wind) * (wet ? 0.5 : 1) : 0,
        petals: season === 'spring' && dry ? lerp(0.4, 1, wind) : 0,
        fireflies: season === 'summer' && dry && !fog ? dark * dark * (1 - wind) : 0,
        wind,
        daylight,
      },
      sound: {
        rain: wet ? lerp(0.7, 1, wet) : 0,
        birds,
        night: hush * life[1] * dark * lerp(0.4, 1, open),
        frogs: hush * life[2] * dark,
        cicadas: hush * life[3] * daylight * open,
        wind: air,
        snow: snowing ? lerp(0.6, 1, snowing) : 0,
        drips: fog && dry ? 0.7 : 0,
        storm: storm ? 1 : 0,
      },
    };
  }

  /** "Partly cloudy", "Clear night"... for the line that says what is shown. */
  function describe(weather, isDay) {
    const windy = weather.wind >= 0.45;
    const detail = typeof weather.detail === 'string' ? weather.detail : '';
    let words;
    if (weather.thunder) return detail === 'hail' ? 'Thunderstorm with hail' : 'Thunderstorm';
    if (weather.snow) {
      words = detail === 'showers' ? 'Snow showers'
        : weather.snowfall < 0.4 ? 'Light snow' : weather.snowfall > 0.8 ? 'Heavy snow' : 'Snow';
      return windy ? `${words}, windy` : words;
    }
    if (weather.fog) return 'Fog';
    if (weather.kind === 'rain') {
      words = detail === 'drizzle' ? 'Drizzle' : detail === 'showers' ? 'Rain showers'
        : detail.startsWith('freezing') ? detail[0].toUpperCase() + detail.slice(1)
          : weather.rain < 0.42 ? 'Light rain' : weather.rain > 0.8 ? 'Heavy rain' : 'Rain';
    } else if (weather.kind === 'cloudy') words = 'Cloudy';
    else if (weather.kind === 'partly') words = 'Partly cloudy';
    else words = isDay ? 'Sunny' : 'Clear night';
    return windy ? `${words}, windy` : words;
  }

  /** Celsius in, text out. Fahrenheit where it is the everyday unit. */
  function temperature(celsius, language = '') {
    if (!Number.isFinite(celsius)) return '';
    const fahrenheit = /-(US|BS|BZ|KY|PW|LR|FM|MH)\b/i.test(language);
    return fahrenheit ? `${Math.round(celsius * 1.8 + 32)}°F` : `${Math.round(celsius)}°C`;
  }

  /** Where to assume the sun is when no place is known: mid-latitude, at the clock's own longitude. */
  function placeFromClock(offsetMinutes) {
    const minutes = Number.isFinite(offsetMinutes) ? offsetMinutes : 0;
    return { name: '', latitude: 40, longitude: Math.max(-180, Math.min(180, -minutes / 4)) };
  }

  const WeatherScene = { MODES, MODE_LABELS, SEASONS, SEASON_LABELS, seasonFor, compose, describe, temperature, placeFromClock };
  root.WeatherScene = WeatherScene;
  if (typeof module !== 'undefined') module.exports = WeatherScene;
})(globalThis);
