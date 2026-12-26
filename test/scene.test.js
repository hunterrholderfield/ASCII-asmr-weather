'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES, MODE_LABELS, SEASONS, SEASON_LABELS, seasonFor, compose, describe, temperature, placeFromClock } = require('../src/renderer/scene.js');

const noon = { isDay: true, daylight: 1, progress: 0.5, moonPhase: 0.3 };
const midnight = { isDay: false, daylight: 0, progress: 0.5, moonPhase: 0.3 };
const ok = (extra) => ({ ok: true, kind: 'clear', cloud: 0, rain: 0, ...extra });

test('a sunny day has a sun, birds to see and hear, and no rain', () => {
  const scene = compose({ weather: ok(), sky: noon });
  assert.equal(scene.live, true);
  assert.equal(scene.rain, 0);
  assert.equal(scene.sky.isDay, true);
  assert.equal(scene.sound.rain, 0);
  assert.equal(scene.sound.night, 0);
  assert.ok(scene.sound.birds > 0.7 && scene.sky.birds > 0.7);
});

test('a clear night is dark, with crickets and no birds', () => {
  const scene = compose({ weather: ok(), sky: midnight });
  assert.equal(scene.sky.daylight, 0);
  assert.equal(scene.sky.isDay, false);
  assert.equal(scene.sky.birds, 0);
  assert.equal(scene.sound.birds, 0);
  assert.ok(scene.sound.night > 0.9);
});

test('cloud covers the sky, quiets the birds and brings wind', () => {
  const clear = compose({ weather: ok(), sky: noon });
  const cloudy = compose({ weather: ok({ kind: 'cloudy', cloud: 1 }), sky: noon });
  assert.equal(cloudy.sky.cloud, 1);
  assert.equal(cloudy.rain, 0);
  assert.ok(cloudy.sound.birds < clear.sound.birds && cloudy.sound.birds > 0);
  assert.ok(cloudy.sound.wind > clear.sound.wind);
});

test('rain falls and is heard, day or night, harder when it rains harder', () => {
  const light = compose({ weather: ok({ kind: 'rain', cloud: 1, rain: 0.25 }), sky: noon });
  const heavy = compose({ weather: ok({ kind: 'rain', cloud: 1, rain: 0.9 }), sky: midnight });
  for (const scene of [light, heavy]) {
    assert.ok(scene.rain > 0 && scene.sound.rain > 0 && scene.sky.rain > 0);
    assert.equal(scene.sound.birds, 0);
    assert.equal(scene.sound.night, 0);
  }
  assert.ok(heavy.rain > light.rain && heavy.sound.rain > light.sound.rain);
});

test('with no connection it rains, as the app always did; while waiting it does not', () => {
  const offline = compose({ weather: { ok: false, reason: 'offline' }, sky: noon });
  assert.equal(offline.live, false);
  assert.ok(offline.rain > 0);
  const waiting = compose({ weather: null, sky: noon });
  assert.equal(waiting.live, false);
  assert.equal(waiting.rain, 0);
});

test('a scene picked by hand ignores the weather and the hour', () => {
  const storm = ok({ kind: 'rain', cloud: 1, rain: 0.9 });
  const sunny = compose({ mode: 'sunny', weather: storm, sky: midnight });
  assert.deepEqual([sunny.sky.isDay, sunny.sky.daylight, sunny.rain, sunny.live], [true, 1, 0, false]);
  const night = compose({ mode: 'night', weather: storm, sky: noon });
  assert.deepEqual([night.sky.isDay, night.sky.daylight, night.rain], [false, 0, 0]);
  assert.ok(compose({ mode: 'rain', weather: ok(), sky: noon }).rain > 0);
  assert.equal(compose({ mode: 'cloudy', weather: ok(), sky: noon }).sky.cloud, 1);
});

test('every level stays between 0 and 1 for any input', () => {
  for (const mode of MODES) {
    assert.ok(MODE_LABELS[mode]);
    for (const weather of [null, { ok: false }, ok({ cloud: 7, rain: -3 }), ok({ kind: 'rain', cloud: NaN, rain: NaN }),
      ok({ snow: true, snowfall: 'x', wind: 9, fog: 1, thunder: 1 })]) {
      for (const sky of [noon, midnight, { isDay: true, daylight: 0.4, progress: 0.98, moonPhase: 0 }]) {
        const scene = compose({ mode, weather, sky });
        const levels = [scene.rain, scene.storm, ...Object.values(scene.sound), ...Object.values(scene.drift),
          scene.sky.daylight, scene.sky.progress, scene.sky.cloud, scene.sky.rain, scene.sky.birds,
          scene.sky.fog, scene.sky.wind];
        for (const level of levels) assert.ok(level >= 0 && level <= 1, `${mode}: ${level}`);
      }
    }
  }
});

test('words and units', () => {
  assert.equal(describe(ok(), true), 'Sunny');
  assert.equal(describe(ok(), false), 'Clear night');
  assert.equal(describe(ok({ kind: 'partly' }), true), 'Partly cloudy');
  assert.equal(describe(ok({ kind: 'cloudy', snow: true }), true), 'Snow');
  assert.equal(describe(ok({ kind: 'rain', rain: 0.9, thunder: true }), true), 'Thunderstorm');
  assert.equal(describe(ok({ kind: 'rain', rain: 0.3 }), true), 'Light rain');
  assert.equal(temperature(0, 'en-US'), '32°F');
  assert.equal(temperature(21.4, 'en-GB'), '21°C');
  assert.equal(temperature(null, 'en-US'), '');
  assert.deepEqual(placeFromClock(360), { name: '', latitude: 40, longitude: -90 });
});

test('snow falls instead of rain, in a hush', () => {
  const scene = compose({ season: 'winter', weather: ok({ kind: 'cloudy', cloud: 1, snow: true, snowfall: 0.9 }), sky: noon });
  assert.ok(scene.drift.snow > 0.8 && scene.sound.snow > 0.8);
  assert.deepEqual([scene.rain, scene.sound.rain, scene.sound.birds, scene.sound.night], [0, 0, 0, 0]);
  assert.ok(scene.sound.wind < 0.2);
  const blizzard = compose({ season: 'winter', weather: ok({ kind: 'cloudy', cloud: 1, snow: true, snowfall: 0.9, wind: 1 }), sky: noon });
  assert.ok(blizzard.drift.wind === 1 && blizzard.sound.wind > 0.9);
});

test('fog veils the sky and drips; a storm brings thunder; wind moves the clouds', () => {
  const fog = compose({ weather: ok({ kind: 'cloudy', cloud: 0.9, fog: true }), sky: noon });
  assert.equal(fog.sky.fog, 1);
  assert.ok(fog.sound.drips > 0 && fog.sound.rain === 0);
  const storm = compose({ weather: ok({ kind: 'rain', cloud: 1, rain: 0.9, thunder: true }), sky: midnight });
  assert.ok(storm.storm > 0.9 && storm.sound.storm === 1 && storm.rain > 0.9);
  assert.equal(compose({ weather: ok({ kind: 'rain', cloud: 1, rain: 0.9 }), sky: noon }).storm, 0);
  const calm = compose({ weather: ok({ kind: 'cloudy', cloud: 1 }), sky: noon });
  const windy = compose({ weather: ok({ kind: 'cloudy', cloud: 1, wind: 0.8 }), sky: noon });
  assert.ok(windy.sky.wind > calm.sky.wind && windy.sound.wind > calm.sound.wind);
  assert.ok(windy.sound.birds < calm.sound.birds);
});

test('each season has its own life', () => {
  const at = (season, sky, extra) => compose({ season, weather: ok(extra), sky });
  assert.ok(at('spring', noon).drift.petals > 0);
  assert.ok(at('spring', midnight).sound.frogs > 0.5);
  assert.ok(at('summer', noon).sound.cicadas > 0.4);
  assert.ok(at('summer', midnight).drift.fireflies > 0.9);
  assert.equal(at('summer', noon).drift.fireflies, 0);
  assert.ok(at('fall', noon).drift.leaves > 0);
  assert.ok(at('fall', noon, { wind: 1 }).drift.leaves > at('fall', noon).drift.leaves);
  assert.equal(at('winter', midnight).sound.night, 0);
  assert.ok(at('winter', midnight).sound.wind > at('summer', midnight).sound.wind);
  assert.ok(at('winter', noon).sound.birds < at('spring', noon).sound.birds);
  for (const season of ['summer', 'winter', 'fall']) {
    assert.equal(at(season, noon).drift.petals, 0);
    assert.equal(at(season, midnight).sound.frogs, 0);
  }
  // Nothing drifts through rain except autumn leaves, and no insects sing in it.
  const wet = at('summer', midnight, { kind: 'rain', cloud: 1, rain: 0.6 });
  assert.deepEqual([wet.drift.fireflies, wet.sound.night, wet.sound.cicadas], [0, 0, 0]);
});

test('the season follows the month and the hemisphere', () => {
  const on = (month) => new Date(2026, month, 15);
  assert.deepEqual([0, 3, 6, 9, 11].map((m) => seasonFor(on(m), 41.9)), ['winter', 'spring', 'summer', 'fall', 'winter']);
  assert.deepEqual([0, 3, 6, 9, 11].map((m) => seasonFor(on(m), -33.9)), ['summer', 'fall', 'winter', 'spring', 'summer']);
  assert.deepEqual([1, 2, 5, 8], [1, 2, 5, 8].filter((m, i) => seasonFor(on(m), 50) === ['winter', 'spring', 'summer', 'fall'][i]));
  assert.equal(seasonFor(on(0), 1.3), 'summer');
  assert.equal(seasonFor(on(0), NaN), 'summer');
  assert.equal(SEASONS[0], 'auto');
  for (const season of SEASONS) assert.ok(SEASON_LABELS[season]);
});

test('finer words for the finer weather', () => {
  assert.equal(describe(ok({ kind: 'rain', rain: 0.3, detail: 'drizzle' }), true), 'Drizzle');
  assert.equal(describe(ok({ kind: 'rain', rain: 0.9, detail: 'freezing rain' }), true), 'Freezing rain');
  assert.equal(describe(ok({ kind: 'rain', rain: 0.65, detail: 'showers' }), true), 'Rain showers');
  assert.equal(describe(ok({ kind: 'rain', rain: 0.9, thunder: true, detail: 'hail' }), true), 'Thunderstorm with hail');
  assert.equal(describe(ok({ kind: 'cloudy', snow: true, snowfall: 0.9, wind: 0.8 }), true), 'Heavy snow, windy');
  assert.equal(describe(ok({ kind: 'cloudy', fog: true }), true), 'Fog');
  assert.equal(describe(ok({ kind: 'cloudy', wind: 0.6 }), true), 'Cloudy, windy');
});
