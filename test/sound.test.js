'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const RainSound = require('../src/renderer/sound.js');

const RATE = 48000;
const rms = (x) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
const peak = (x) => x.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
const mean = (x) => x.reduce((sum, v) => sum + v, 0) / x.length;
const correlation = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0) / a.length / (rms(a) * rms(b));
const biggestStep = (x) => {
  let max = 0;
  for (let i = 1; i < x.length; i++) max = Math.max(max, Math.abs(x[i] - x[i - 1]));
  return max;
};

test('loads without WebAudio and stays idle until started', () => {
  const sound = new RainSound();
  assert.equal(sound.running, false);
  assert.equal(sound.context, null);
  sound.setVolume(0.3);
  sound.setIntensity(0.9);
  sound.stop();
  assert.equal(sound.running, false);
});

for (const [name, render, options] of [
  ['renderBed', RainSound.renderBed, { seconds: 1, rms: 0.05 }],
  ['renderPatter', RainSound.renderPatter, { seconds: 1, rms: 0.02 }],
]) {
  test(`${name}: right size and level, no offset, repeatable, seamless, stereo`, () => {
    const left = render({ ...options, seed: 4, channel: 0 });
    const right = render({ ...options, seed: 4, channel: 1 });
    assert.ok(left instanceof Float32Array);
    assert.equal(left.length, RATE);
    assert.ok(left.every(Number.isFinite));
    assert.ok(Math.abs(rms(left) - options.rms) < 1e-4);
    assert.ok(Math.abs(mean(left)) < 1e-6);
    assert.deepEqual(left, render({ ...options, seed: 4, channel: 0 }));
    assert.notDeepEqual(left, render({ ...options, seed: 5, channel: 0 }));
    // The step across the loop point is no larger than steps elsewhere.
    assert.ok(Math.abs(left[0] - left[left.length - 1]) <= biggestStep(left));
    const c = correlation(left, right);
    assert.ok(c < 0.6 && c > -0.1, `correlation ${c}`);
  });
}

test('renderBed: the filters are already settled at the loop point', () => {
  // The first samples must follow from the last ones. A loop started from rest
  // would begin near zero with a quite different level.
  const ratios = [];
  for (let seed = 1; seed <= 12; seed++) {
    const bed = RainSound.renderBed({ seconds: 0.6, seed, rms: 0.1 });
    ratios.push(Math.abs(bed[0] - bed[bed.length - 1]) / Math.max(1e-9, Math.abs(bed[0]) + Math.abs(bed[bed.length - 1])));
  }
  assert.ok(mean(ratios) < 0.4, `mean relative jump ${mean(ratios)}`);
});

test('drops start and end in silence, and are short', () => {
  for (const render of [RainSound.renderDroplet, RainSound.renderDrip]) {
    for (let seed = 0; seed < 25; seed++) {
      const drop = render({ seed });
      assert.ok(drop.every(Number.isFinite));
      assert.ok(Math.abs(peak(drop) - 1) < 1e-6);
      assert.ok(Math.abs(drop[0]) < 0.02);
      assert.ok(Math.abs(drop[drop.length - 1]) < 1e-3);
      assert.ok(biggestStep(drop) < 0.5);
      assert.ok(drop.length <= 0.25 * RATE);
    }
  }
});

test('limiter curve is transparent when quiet and never reaches full scale', () => {
  const curve = RainSound.renderLimitCurve();
  const at = (x) => curve[Math.round(((x + 1) / 2) * (curve.length - 1))];
  assert.ok(Math.abs(at(0.5) - 0.5) < 1e-6);
  assert.ok(Math.abs(at(-0.25) + 0.25) < 1e-6);
  assert.ok(peak(curve) < 0.96);
  for (let i = 1; i < curve.length; i++) assert.ok(curve[i] >= curve[i - 1]);
});

test('volume is silent at zero, rises throughout, and survives bad input', () => {
  assert.equal(RainSound.volumeToGain(0), 0);
  assert.equal(RainSound.volumeToGain(1), 1);
  assert.ok(RainSound.volumeToGain(0.5) < 0.5);
  assert.equal(RainSound.volumeToGain(-3), 0);
  assert.equal(RainSound.volumeToGain(7), 1);
  assert.equal(RainSound.volumeToGain(NaN), 0);
});

test('more intensity never makes any part quieter', () => {
  const [low, mid, high] = [0, 0.5, 1].map(RainSound.mixFor);
  for (const key of Object.keys(low)) {
    assert.ok(low[key] <= mid[key] && mid[key] <= high[key], key);
  }
});

test('DropClock keeps its rate and only returns times in the window', () => {
  const clock = new RainSound.DropClock(RainSound.createRandom(2));
  let count = 0;
  let last = 0;
  for (let now = 0; now < 500; now += 0.25) {
    for (const time of clock.take(now, now + 1.6, 10)) {
      assert.ok(time >= last && time >= now && time < now + 1.6);
      last = time;
      count++;
    }
  }
  assert.ok(Math.abs(count / 500 - 10) < 0.6, `${count / 500} per second`);
});

test('DropClock skips what it missed instead of catching up in a burst', () => {
  const clock = new RainSound.DropClock(RainSound.createRandom(3));
  clock.take(0, 1.6, 10);
  const afterStall = clock.take(600, 601.6, 10);
  assert.ok(afterStall.length < 40, `${afterStall.length} drops`);
  assert.ok(afterStall.every((time) => time >= 600));
});

test('assets render in several pieces so the page can breathe', () => {
  const work = RainSound.renderAssets(8000, 1); // low rate: only the structure matters
  let pieces = 1;
  let step = work.next();
  while (!step.done) {
    pieces++;
    step = work.next();
  }
  assert.ok(pieces >= 10);
  const { layers, droplets, drips, room } = step.value;
  assert.deepEqual(Object.keys(layers), RainSound.LAYERS.map((layer) => layer.name));
  for (const channels of Object.values(layers)) assert.equal(channels.length, 2);
  assert.ok(droplets.length && drips.length);
  assert.equal(room.length, 2);
});
