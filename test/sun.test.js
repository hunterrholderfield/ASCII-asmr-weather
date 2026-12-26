'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { skyAt } = require('../src/renderer/sun.js');

const CHICAGO = [41.85, -87.65];
const at = (iso, place) => skyAt(Date.parse(iso), ...place);

/** Minutes of a UTC day at which isDay changes. */
function changes(day, place) {
  const start = Date.parse(`${day}T00:00:00Z`);
  const found = [];
  for (let m = 1; m <= 1440; m++) {
    if (skyAt(start + m * 60000, ...place).isDay !== skyAt(start + (m - 1) * 60000, ...place).isDay) found.push(m);
  }
  return found;
}

test('sunrise and sunset match the almanac within three minutes', () => {
  // London, 2024-06-20: 03:43 and 20:21 UTC. Equator at 0 deg, 2024-03-20: about 06:04 and 18:11.
  for (const [day, place, times] of [
    ['2024-06-20', [51.5, -0.12], [223, 1221]],
    ['2024-03-20', [0, 0], [364, 1091]],
  ]) {
    const found = changes(day, place);
    assert.equal(found.length, 2);
    found.forEach((m, i) => assert.ok(Math.abs(m - times[i]) <= 3, `${day}: ${m} vs ${times[i]}`));
  }
});

test('the sun crosses the sky once, and so does the moon', () => {
  const start = Date.parse('2026-12-26T18:00:00Z'); // about noon in Chicago
  let previous = skyAt(start, ...CHICAGO);
  assert.ok(previous.isDay && Math.abs(previous.progress - 0.5) < 0.05);
  let resets = 0;
  for (let m = 1; m <= 1440; m++) {
    const now = skyAt(start + m * 60000, ...CHICAGO);
    if (now.progress < previous.progress) {
      resets++;
      assert.notEqual(now.isDay, previous.isDay);
      assert.ok(previous.progress > 0.99 && now.progress < 0.01);
    }
    assert.ok(Math.abs(now.daylight - previous.daylight) < 0.03);
    previous = now;
  }
  assert.equal(resets, 2);
});

test('daylight is full at noon and none at midnight, also across the date line', () => {
  for (const [place, noon] of [[CHICAGO, '18:00'], [[-36.87, 174.77], '00:20'], [[1.87, -157.4], '22:30']]) {
    const t = Date.parse(`2026-03-10T${noon}:00Z`);
    assert.equal(skyAt(t, ...place).daylight, 1);
    assert.equal(skyAt(t + 12 * 3600000, ...place).daylight, 0);
  }
});

test('polar day and night stay finite', () => {
  const north = [78.2, 15.6];
  assert.equal(at('2026-06-21T23:00:00Z', north).isDay, true);
  const winter = at('2026-12-21T11:00:00Z', north);
  assert.equal(winter.isDay, false);
  assert.ok(winter.progress >= 0 && winter.progress <= 1);
});

test('moon phase: full on 2024-01-25, new on 2024-04-08', () => {
  assert.ok(Math.abs(at('2024-01-25T18:00:00Z', CHICAGO).moonPhase - 0.5) < 0.03);
  const p = at('2024-04-08T18:00:00Z', CHICAGO).moonPhase;
  assert.ok(Math.min(p, 1 - p) < 0.03);
});
