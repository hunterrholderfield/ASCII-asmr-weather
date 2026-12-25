'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AsciiRain = require('../src/renderer/rain.js');
const { LAYERS, THIN, MEDIUM, SPLASH, MAX_DT, MAX_DROPLETS, MAX_GLYPHS, MAX_BACKING_PIXELS,
  clampDt, clampIntensity, densityFor, speedFor } = AsciiRain.internals;

// Small deterministic generator, so that failures are repeatable.
function seeded(seed = 1) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fakeCanvas(w = 800, h = 600) {
  const stats = { draws: 0, text: new Set(), bad: 0 };
  const doc = { createElement: () => make(0, 0) };
  function make(cw, ch) {
    const canvas = {
      ownerDocument: doc, clientWidth: cw, clientHeight: ch, width: 0, height: 0,
      getContext: () => ({
        fillRect() {}, setTransform() {},
        fillText(s) { stats.text.add(s); },
        drawImage(img, sx, sy, sw, sh, ...rest) {
          stats.draws++;
          const inside = sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && sx + sw <= img.width && sy + sh <= img.height;
          if (!inside || !rest.every(Number.isFinite)) stats.bad++;
        },
      }),
    };
    return canvas;
  }
  return Object.assign(make(w, h), { stats });
}

const make = (canvas, options) => new AsciiRain(canvas, { random: seeded(), ...options });
const run = (rain, seconds, dt = 1 / 60) => { for (let t = 0; t < seconds; t += dt) rain.step(dt); };
const active = (rain) => rain._layers.reduce((n, l) => n + l.streams.filter((s) => s.active).length, 0);
const isPrintable = (c) => c >= 33 && c <= 126;

test('only printable ASCII is ever used', () => {
  for (const set of [THIN, MEDIUM, SPLASH]) assert.ok(set.every(isPrintable));
  const canvas = fakeCanvas();
  const rain = make(canvas);
  assert.equal(canvas.stats.text.size, 94);
  for (const s of canvas.stats.text) assert.ok(s.length === 1 && isPrintable(s.charCodeAt(0)));
  run(rain, 20);
  for (const l of rain._layers) {
    for (const s of l.streams) if (s.active) assert.ok(s.glyphs.subarray(0, s.len).every(isPrintable));
  }
  assert.equal(canvas.stats.bad, 0, 'every glyph is read from inside its atlas');
});

test('dt is clamped', () => {
  for (const bad of [NaN, undefined, -1, 0, Infinity]) assert.equal(clampDt(bad), 0);
  assert.equal(clampDt(0.016), 0.016);
  assert.equal(clampDt(3600), MAX_DT);
});

test('a long pause does not make streams jump', () => {
  const rain = make(fakeCanvas());
  const s = rain._layers[0].streams.find((x) => x.active && x.y > 0 && x.y < 300);
  const y = s.y;
  rain.step(3600);
  assert.ok(s.y - y < 60, `moved ${s.y - y}px`);
});

test('intensity is bounded and raises density and speed', () => {
  assert.equal(clampIntensity(-3), 0);
  assert.equal(clampIntensity(9), 1);
  assert.equal(clampIntensity('nonsense'), 0.5);
  assert.equal(clampIntensity(undefined), 0.5);
  assert.ok(densityFor(0) > 0 && densityFor(1) <= 1 && densityFor(0) < densityFor(1));
  assert.ok(speedFor(0) > 0 && speedFor(0) < speedFor(1));
  const rain = make(fakeCanvas(), { intensity: 0.7 });
  rain.setIntensity(NaN);
  assert.equal(rain.intensity, 0.7);
  rain.setIntensity(5);
  assert.equal(rain.intensity, 1);
});

test('the first frame is already populated, over the full height', () => {
  const canvas = fakeCanvas();
  const rain = make(canvas);
  assert.ok(canvas.stats.draws > 200);
  const ys = rain._layers.flatMap((l) => l.streams.filter((s) => s.active).map((s) => s.y));
  for (let i = 0; i < 4; i++) assert.ok(ys.some((y) => y >= i * 150 && y < (i + 1) * 150));
});

test('streams are recycled and nothing grows', () => {
  const rain = make(fakeCanvas(), { intensity: 1 });
  const pools = rain._layers.map((l) => l.streams);
  const members = pools.map((p) => p.slice());
  const before = active(rain);
  run(rain, 60);
  rain._layers.forEach((l, i) => {
    assert.equal(l.streams, pools[i]);
    assert.deepEqual(l.streams.map((s) => members[i].indexOf(s)), members[i].map((_, k) => k));
    assert.equal(l.lanes.reduce((a, b) => a + b, 0), l.streams.filter((s) => s.active).length);
    for (const s of l.streams) assert.ok(s.y - s.len * l.cell <= s.ground + 1 && s.len <= MAX_GLYPHS);
  });
  assert.equal(rain._droplets.length, MAX_DROPLETS);
  assert.equal(active(rain), before);
});

test('intensity changes ease in without a reset', () => {
  const rain = make(fakeCanvas(), { intensity: 1 });
  const full = active(rain);
  rain.setIntensity(0);
  rain.step(1 / 60);
  assert.ok(active(rain) >= full * 0.98);
  run(rain, 15);
  assert.ok(active(rain) < full * 0.4 && active(rain) > 0);
  rain.setIntensity(1);
  run(rain, 15);
  assert.equal(active(rain), full);
});

test('near drops splash, and reduced motion is sparse, slow and splash-free', () => {
  const normal = make(fakeCanvas());
  let splashes = 0;
  for (let i = 0; i < 600; i++) { normal.step(1 / 60); splashes += normal._droplets.some((d) => d.life > 0); }
  assert.ok(splashes > 60);

  const calm = make(fakeCanvas(), { reducedMotion: true });
  assert.ok(active(calm) < active(normal) * 0.5);
  assert.ok(calm._speed < normal._speed * 0.4);
  for (let i = 0; i < 1800; i++) { calm.step(1 / 60); assert.ok(calm._droplets.every((d) => d.life <= 0)); }
});

test('zero-size canvases are safe and streams survive a resize', () => {
  const canvas = fakeCanvas(0, 0);
  const rain = make(canvas);
  rain.step(0.016);
  rain.setTheme('blue');
  assert.equal(canvas.stats.draws, 0);

  Object.assign(canvas, { clientWidth: 900, clientHeight: 500 });
  rain.resize();
  assert.ok(canvas.stats.draws > 0);
  const s = rain._layers[0].streams.find((x) => x.active);

  Object.assign(canvas, { clientWidth: 0, clientHeight: 0 });
  rain.resize();
  rain.step(0.016);
  Object.assign(canvas, { clientWidth: 1800, clientHeight: 1000 });
  const y = s.y;
  rain.resize();
  assert.ok(rain._layers[0].streams.includes(s) && Math.abs(s.y - y * 2) < 1e-6);
  Object.assign(canvas, { clientWidth: 3, clientHeight: 2 });
  rain.resize();
  run(rain, 2);
  assert.equal(canvas.stats.bad, 0);
});

test('backing store is capped', () => {
  const had = globalThis.devicePixelRatio;
  globalThis.devicePixelRatio = 3;
  try {
    const small = fakeCanvas(800, 600);
    make(small);
    assert.equal(small.width, 1600);
    const huge = fakeCanvas(5000, 3000);
    make(huge);
    assert.ok(huge.width * huge.height <= MAX_BACKING_PIXELS * 1.01);
  } finally {
    if (had === undefined) delete globalThis.devicePixelRatio; else globalThis.devicePixelRatio = had;
  }
});

test('resolution drops only after sustained slow frames, and has a floor', () => {
  const canvas = fakeCanvas(3840, 2160);
  const rain = make(canvas);
  for (let i = 0; i < 600; i++) rain._watchPace(1 / 60);
  rain._watchPace(30);
  assert.equal(canvas.width, 3840);
  for (let i = 0; i < 2000; i++) rain._watchPace(0.05);
  assert.ok(canvas.width < 1800 && canvas.width * canvas.height > 1.5e6);
  assert.equal(rain.width, 3840);
  const smooth = (seconds) => { for (let i = 0; i < seconds * 60; i++) rain._watchPace(1 / 60); };
  smooth(200);
  assert.ok(canvas.width < 1800);
  smooth(120);
  assert.equal(canvas.width, 3840);
  for (let i = 0; i < 60; i++) rain._watchPace(0.05);
  smooth(400); // waits longer the second time
  assert.ok(canvas.width < 3840);
});

test('glyphs are drawn again after a graphics reset', () => {
  const canvas = fakeCanvas();
  const listeners = {};
  canvas.addEventListener = (type, fn) => { listeners[type] = fn; };
  const rain = make(canvas);
  const before = rain._layers.map((layer) => layer.atlas);
  listeners.contextrestored();
  rain._layers.forEach((layer, i) => assert.notEqual(layer.atlas, before[i]));
});

test('start and stop are idempotent and use one animation loop', () => {
  let queue = new Map(), id = 0;
  globalThis.requestAnimationFrame = (f) => { queue.set(++id, f); return id; };
  globalThis.cancelAnimationFrame = (i) => queue.delete(i);
  try {
    const rain = make(fakeCanvas());
    rain.start(); rain.start();
    assert.equal(queue.size, 1);
    const [k, f] = [...queue][0];
    queue.delete(k); f(1000);
    assert.equal(queue.size, 1);
    rain.stop(); rain.stop();
    assert.equal(queue.size, 0);
    rain.start();
    assert.equal(queue.size, 1);
    rain.stop();
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});

test('themes have the shared shape and unknown names are ignored', () => {
  assert.deepEqual(Object.keys(AsciiRain.THEMES), ['green', 'blue', 'amber', 'mono']);
  for (const t of Object.values(AsciiRain.THEMES)) assert.ok(t.label && t.background && t.accent);
  const rain = make(fakeCanvas(), { theme: 'toString' });
  assert.equal(rain.theme, 'green');
  rain.setTheme('nope');
  assert.equal(rain.theme, 'green');
  rain.setTheme('amber');
  assert.equal(rain.theme, 'amber');
});

test('layers go from far (small, dim, slow) to near', () => {
  for (let i = 1; i < LAYERS.length; i++) {
    for (const k of ['size', 'speed', 'alpha']) assert.ok(LAYERS[i][k] > LAYERS[i - 1][k]);
  }
});
