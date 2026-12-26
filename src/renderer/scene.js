/*
 * Turns "what the weather is" and "where the sun is" into what is drawn and heard.
 * Pure: no DOM, no clock. Classic script exposing globalThis.WeatherScene; also require()-able in Node.
 */
(function (root) {
  'use strict';

  // 'live' follows the weather; the others are picked by hand and ignore it.
  const MODES = ['live', 'rain', 'cloudy', 'sunny', 'night'];
  const MODE_LABELS = { live: 'Live weather', rain: 'Rain', cloudy: 'Clouds', sunny: 'Sun', night: 'Night' };
  const FIXED = {
    rain: { kind: 'rain', cloud: 1, rain: 0.6 },
    cloudy: { kind: 'cloudy', cloud: 1, rain: 0 },
    sunny: { kind: 'clear', cloud: 0.08, rain: 0 },
    night: { kind: 'clear', cloud: 0.08, rain: 0 },
  };
  // With no connection the app is what it always was: rain.
  const OFFLINE = FIXED.rain;
  // While the first answer is on its way: a quiet sky, so that nothing has to be taken back.
  const WAITING = { kind: 'partly', cloud: 0.3, rain: 0 };

  const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const lerp = (a, b, t) => a + (b - a) * t;

  /**
   * mode     one of MODES
   * weather  an answer of desktop.getWeather(), or null while the first one is awaited
   * sky      SunClock.skyAt(): { isDay, daylight, progress, moonPhase }
   * ->  { sky: for AsciiSky.setScene, rain: for AsciiRain.setAmount, sound: for RainSound.setScene, kind, live }
   *     live: the picture shows the real weather (false when picked by hand or offline)
   */
  function compose({ mode = 'live', weather = null, sky }) {
    const fixed = Object.hasOwn(FIXED, mode) ? FIXED[mode] : null;
    const live = !fixed && Boolean(weather && weather.ok);
    const w = fixed || (live ? weather : weather ? OFFLINE : WAITING);
    const cloud = clamp01(w.cloud);
    const wet = w.kind === 'rain' ? Math.max(0.2, clamp01(w.rain)) : 0;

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

    const open = 1 - cloud;
    const birds = wet ? 0 : daylight * lerp(0.15, 1, open);
    return {
      kind: w.kind,
      live,
      sky: {
        isDay, daylight, progress: clamp01(progress), moonPhase: sky.moonPhase,
        cloud, rain: wet, birds: isDay ? birds : 0,
      },
      rain: wet ? lerp(0.45, 1, wet) : 0,
      sound: {
        rain: wet ? lerp(0.7, 1, wet) : 0,
        birds,
        night: wet ? 0 : (1 - daylight) * lerp(0.4, 1, open),
        wind: wet ? 0.15 : lerp(0.2, 0.8, cloud),
      },
    };
  }

  /** "Partly cloudy", "Clear night"... for the line that says what is shown. */
  function describe(weather, isDay) {
    if (weather.thunder) return 'Thunderstorm';
    if (weather.snow) return 'Snow';
    if (weather.fog) return 'Fog';
    if (weather.kind === 'rain') return weather.rain < 0.42 ? 'Light rain' : weather.rain > 0.8 ? 'Heavy rain' : 'Rain';
    if (weather.kind === 'cloudy') return 'Cloudy';
    if (weather.kind === 'partly') return 'Partly cloudy';
    return isDay ? 'Sunny' : 'Clear night';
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

  const WeatherScene = { MODES, MODE_LABELS, compose, describe, temperature, placeFromClock };
  root.WeatherScene = WeatherScene;
  if (typeof module !== 'undefined') module.exports = WeatherScene;
})(globalThis);
