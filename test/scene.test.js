'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES, MODE_LABELS, compose, describe, temperature, placeFromClock } = require('../src/renderer/scene.js');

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
  assert.ok(scene.sound.birds > 0.9 && scene.sky.birds > 0.9);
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
    for (const weather of [null, { ok: false }, ok({ cloud: 7, rain: -3 }), ok({ kind: 'rain', cloud: NaN, rain: NaN })]) {
      for (const sky of [noon, midnight, { isDay: true, daylight: 0.4, progress: 0.98, moonPhase: 0 }]) {
        const scene = compose({ mode, weather, sky });
        const levels = [scene.rain, ...Object.values(scene.sound),
          scene.sky.daylight, scene.sky.progress, scene.sky.cloud, scene.sky.rain, scene.sky.birds];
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
