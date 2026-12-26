'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AsciiSky = require('../src/renderer/sky.js');
const AsciiRain = require('../src/renderer/rain.js');
const { CLOUD_LAYERS, RAMP, GLYPHS, HORIZON, ZENITH, STARS, MAX_BIRDS, EASE_SECONDS, GLYPHS_PER_FRAME,
  bodyX, bodyY, lowness, moonLit, moonLight, skyLight, twilightFor, skyColor,
  columnShare, makeCloudLayer, fillClouds, makeDisc } = AsciiSky.internals;

const THEME_NAMES = Object.keys(AsciiRain.THEMES);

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
  const stats = { draws: 0, fills: 0, text: new Set(), bad: 0, canvases: 0 };
  const doc = { createElement: () => { stats.canvases++; return make(0, 0); } };
  function make(cw, ch) {
    const canvas = {
      ownerDocument: doc, clientWidth: cw, clientHeight: ch, width: 0, height: 0,
      getContext: () => ({
        fillRect() { stats.fills++; },
        clearRect() {},
        fillText(s) { stats.text.add(s); },
        drawImage(img, sx, sy, sw, sh, ...rest) {
          stats.draws++;
          if (sw === undefined) { // the short form: the whole image at (sx, sy)
            if (!Number.isFinite(sx) || !Number.isFinite(sy)) stats.bad++;
            return;
          }
          const inside = sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && sx + sw <= img.width && sy + sh <= img.height;
          if (!inside || rest.length !== 4 || !rest.every(Number.isFinite)) stats.bad++;
        },
      }),
    };
    return canvas;
  }
  return Object.assign(make(w, h), { stats });
}

const make = (canvas, options) => new AsciiSky(canvas, { random: seeded(), ...options });
const run = (sky, seconds, dt = 1 / 30) => { for (let t = 0; t < seconds; t += dt) sky.step(dt); };
const luminance = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
};
const DAY = { daylight: 1, isDay: true, progress: 0.4, moonPhase: 0.5, cloud: 0.5, rain: 0, birds: 1 };

test('only printable ASCII is ever used', () => {
  for (const c of GLYPHS) assert.ok(c.charCodeAt(0) >= 33 && c.charCodeAt(0) <= 126, c);
  assert.equal(new Set(GLYPHS).size, GLYPHS.length);
  const canvas = fakeCanvas();
  const sky = make(canvas);
  sky.setScene(DAY);
  run(sky, 20);
  assert.ok(canvas.stats.text.size > 0);
  for (const s of canvas.stats.text) assert.ok(s.length === 1 && GLYPHS.includes(s));
  assert.equal(canvas.stats.bad, 0, 'every glyph is read from inside its atlas');
});

test('the sun and moon rise on the left, peak in the middle and set on the right', () => {
  const w = 1000, h = 800;
  assert.ok(bodyX(0, w) < w * 0.2 && bodyX(1, w) > w * 0.8);
  assert.equal(bodyX(0.5, w), w / 2);
  assert.ok(Math.abs(bodyY(0, h) - HORIZON * h) < 1e-9 && Math.abs(bodyY(1, h) - HORIZON * h) < 1e-6);
  assert.ok(Math.abs(bodyY(0.5, h) - ZENITH * h) < 1e-9);
  for (let i = 0; i < 10; i++) {
    const p = i / 20;
    assert.ok(bodyX(p + 0.05, w) > bodyX(p, w));
    assert.ok(bodyY(p + 0.05, h) < bodyY(p, h), 'climbs until noon');
    assert.ok(Math.abs(bodyY(p, h) - bodyY(1 - p, h)) < 1e-6, 'the arc is symmetric');
  }
  assert.equal(bodyX(-3, w), bodyX(0, w));
  assert.equal(bodyY(7, h), bodyY(1, h));
  assert.equal(lowness(0.5), 0);
  assert.ok(Math.abs(lowness(0) - 1) < 1e-9 && lowness(0.2) > lowness(0.4));
});

test('the moon shows its phase', () => {
  const lit = (phase) => {
    let n = 0, all = 0;
    for (let v = -0.95; v <= 0.95; v += 0.1) {
      for (let u = -0.95; u <= 0.95; u += 0.1) {
        if (u * u + v * v > 1) continue;
        all++;
        if (moonLit(u, v, phase)) n++;
      }
    }
    return n / all;
  };
  assert.equal(lit(0), 0);
  assert.equal(lit(0.5), 1);
  assert.ok(Math.abs(lit(0.25) - 0.5) < 0.05 && Math.abs(lit(0.75) - 0.5) < 0.05);
  assert.ok(lit(0.1) < lit(0.2) && lit(0.2) < lit(0.4) && lit(0.6) > lit(0.8) && lit(0.8) > lit(0.95));
  assert.ok(moonLit(0.5, 0, 0.25) && !moonLit(-0.5, 0, 0.25), 'waxing: lit on the right');
  assert.ok(moonLit(-0.5, 0, 0.75) && !moonLit(0.5, 0, 0.75), 'waning: lit on the left');
  assert.ok(!moonLit(1.2, 0, 0.5) && !moonLit(0.8, 0.8, 0.5), 'nothing outside the disc');
  assert.equal(moonLight(0), 0);
  assert.ok(Math.abs(moonLight(0.5) - 1) < 1e-9 && Math.abs(moonLight(0.25) - 0.5) < 1e-9);
});

test('backgrounds are valid colours that get lighter with daylight, for every theme', () => {
  for (const name of THEME_NAMES) {
    assert.ok(Object.hasOwn(AsciiSky.SKIES, name));
    assert.equal(AsciiSky.backgroundFor(name, 0), AsciiRain.THEMES[name].background);
    let last = -1;
    for (let d = 0; d <= 1.0001; d += 0.1) {
      const colour = AsciiSky.backgroundFor(name, d);
      assert.match(colour, /^#[0-9a-f]{6}$/);
      assert.ok(luminance(colour) > last, `${name} at ${d}`);
      last = luminance(colour);
    }
    assert.ok(last < 60, 'the day sky stays deep, so that bright glyphs read');
    assert.ok(last > luminance(AsciiRain.THEMES[name].background) + 15, 'but is clearly lighter than night');
    // The sky itself: lighter towards the horizon, and warm there at twilight only.
    const top = skyColor(name, 1, 0, 0.02), low = skyColor(name, 1, 0, HORIZON);
    assert.ok(low.reduce((a, b) => a + b) > top.reduce((a, b) => a + b));
    assert.notDeepEqual(skyColor(name, 0.4, 1, HORIZON), skyColor(name, 0.4, 0, HORIZON));
    skyColor(name, 0.4, 1, 0).forEach((v, i) => {
      assert.ok(Math.abs(v - skyColor(name, 0.4, 0, 0)[i]) < 2, 'the zenith is all but untouched by the glow');
    });
  }
  for (const bad of ['nope', undefined]) assert.equal(AsciiSky.backgroundFor(bad, 0), AsciiRain.THEMES.green.background);
  assert.equal(AsciiSky.backgroundFor('blue', NaN), AsciiSky.backgroundFor('blue', 0));
  assert.equal(AsciiSky.backgroundFor('blue', 9), AsciiSky.backgroundFor('blue', 1));
});

test('cloud and rain dim the light, and twilight sits between night and day', () => {
  assert.equal(skyLight(0, 0, 0), 0);
  assert.equal(skyLight(1, 0, 0), 1);
  assert.ok(skyLight(1, 1, 0) < 1 && skyLight(1, 1, 1) < skyLight(1, 1, 0) && skyLight(1, 1, 1) > 0.3);
  assert.equal(twilightFor(0), 0);
  assert.equal(twilightFor(1), 0);
  assert.ok(twilightFor(0.4) > 0.9);
  assert.ok(twilightFor(0.4, 1) < twilightFor(0.4, 0));
});

test('cloud cover rises with `cloud`, from nothing to a full deck', () => {
  assert.equal(columnShare(0), 0);
  assert.ok(Math.abs(columnShare(1) - 1) < 1e-9);
  const layer = makeCloudLayer(160, 40, [{ base: 30, height: 9 }, { base: 16, height: 10 }], seeded(3));
  const columnsCovered = () => Array.from(layer.top).filter((t, c) => t < layer.end[c]).length;
  let last = 0, lastColumns = 0;
  assert.equal(fillClouds(layer, 0), 0);
  for (const cover of [0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
    const filled = fillClouds(layer, cover);
    assert.ok(filled > last, `more cloud at ${cover}`);
    assert.ok(columnsCovered() >= lastColumns);
    assert.equal(filled, layer.glyph.filter(Boolean).length);
    assert.equal(layer.cover, cover);
    last = filled;
    lastColumns = columnsCovered();
  }
  assert.equal(lastColumns, 160, 'overcast leaves no column open');
  fillClouds(layer, 0.1);
  assert.ok(columnsCovered() < 160 * 0.35, 'a few wisps');
  fillClouds(layer, 0.5);
  assert.ok(columnsCovered() > 160 * 0.3 && columnsCovered() < 160 * 0.9, 'scattered clouds with gaps');
  // Cells are consistent: a glyph from the ramp wherever there is density, inside the column's span.
  const ramp = new Set(RAMP.join(''));
  for (let i = 0; i < layer.glyph.length; i++) {
    assert.equal(layer.glyph[i] > 0, layer.density[i] > 0);
    if (!layer.glyph[i]) continue;
    assert.ok(ramp.has(GLYPHS[layer.glyph[i] - 1]));
    const c = i % 160, r = (i / 160) | 0;
    assert.ok(r >= layer.top[c] && r < layer.end[c] && r <= 30, 'nothing hangs below the base');
  }
  fillClouds(layer, 0);
  assert.ok(layer.density.every((d) => d === 0) && layer.filled === 0);
});

test('clouds are soft: light glyphs at the edge, dense ones in the core', () => {
  const layer = makeCloudLayer(200, 40, [{ base: 34, height: 14 }], seeded(5));
  fillClouds(layer, 0.6);
  let crest = 0, core = 0, crests = 0, cores = 0;
  for (let c = 0; c < 200; c++) {
    if (layer.end[c] - layer.top[c] < 6) continue;
    crest += layer.density[layer.top[c] * 200 + c];
    crests++;
    core += layer.density[(layer.top[c] + 3) * 200 + c];
    cores++;
  }
  assert.ok(crests > 10);
  assert.ok(crest / crests < (core / cores) * 0.6);
});

test('the disc of cells is round and its rays are one cell wide', () => {
  const disc = makeDisc(60, 3, 7.2, 12, seeded(2));
  assert.ok(disc.count > 400);
  let inside = 0;
  for (let i = 0; i < disc.count; i++) {
    assert.ok(Math.abs(Math.hypot(disc.dx[i], disc.dy[i]) / 60 - disc.far[i]) < 1e-5 && disc.far[i] <= 3);
    if (disc.far[i] <= 1) inside++;
  }
  const expected = (Math.PI * 60 * 60) / (7.2 * 12);
  assert.ok(Math.abs(inside - expected) < expected * 0.1, `${inside} cells for about ${expected}`);
  // The ray pointing right (spoke 0) holds exactly the cells of the middle row.
  for (let i = 0; i < disc.count; i++) {
    if (disc.dx[i] > 20) assert.equal(disc.spoke[i] === 0, disc.dy[i] === 0);
  }
});

test('constructs, draws at once and paints the whole background every frame', () => {
  const canvas = fakeCanvas();
  const sky = make(canvas);
  assert.ok(canvas.stats.fills > 0, 'the first frame is drawn by the constructor');
  assert.ok(canvas.stats.draws > 50, 'a night sky with stars and a moon before any scene is set');
  assert.equal(sky.theme, 'green');
  assert.equal(sky.running, false);
  const fills = canvas.stats.fills;
  sky.step(1 / 60);
  assert.ok(canvas.stats.fills > fills);
  assert.equal(make(fakeCanvas(), { theme: 'nonsense' }).theme, 'green');
});

test('the first scene applies at once, later ones ease in over a few seconds', () => {
  const sky = make(fakeCanvas());
  sky.setScene({ daylight: 1, isDay: true, progress: 0.3, moonPhase: 0.25, cloud: 0.2, rain: 0, birds: 0.5 });
  assert.deepEqual(sky._scene, { daylight: 1, progress: 0.3, moonPhase: 0.25, cloud: 0.2, rain: 0, birds: 0.5 });
  assert.equal(sky._shownDay, true);

  sky.setScene({ cloud: 1, rain: 1 });
  assert.equal(sky._scene.cloud, 0.2, 'nothing snaps');
  sky.step(1 / 60);
  assert.ok(sky._scene.cloud > 0.2 && sky._scene.cloud < 0.25);
  run(sky, EASE_SECONDS);
  assert.ok(sky._scene.cloud > 0.6 && sky._scene.cloud < 0.9);
  run(sky, 30);
  assert.ok(Math.abs(sky._scene.cloud - 1) < 1e-3 && Math.abs(sky._scene.rain - 1) < 1e-3);
  assert.equal(sky._scene.daylight, 1, 'missing fields keep their value');
  assert.equal(sky._scene.progress, 0.3);

  // Unusable values are ignored or clamped.
  sky.setScene({ daylight: NaN, cloud: 'x', rain: -4, birds: 7, progress: null });
  assert.deepEqual(sky._target, { daylight: 1, progress: 0.3, moonPhase: 0.25, cloud: 1, rain: 0, birds: 1 });
  sky.setScene();
  sky.setScene(null ?? undefined);
});

test('sun and moon swap by fading, never by sliding across the sky', () => {
  const sky = make(fakeCanvas());
  sky.setScene({ daylight: 1, isDay: true, progress: 0.95 });
  sky.setScene({ daylight: 0, isDay: false, progress: 0.05 });
  sky.step(0.1);
  assert.equal(sky._shownDay, true);
  assert.equal(sky._scene.progress, 0.95, 'the sun stays where it is while it fades');
  assert.ok(sky._bodyFade < 1);
  run(sky, 2);
  assert.equal(sky._shownDay, false);
  assert.equal(sky._scene.progress, 0.05);
  run(sky, 3);
  assert.equal(sky._bodyFade, 1);
  // The phase goes the short way round the circle.
  sky.setScene({ moonPhase: 0.98 });
  run(sky, 0.1);
  sky.setScene({ moonPhase: 0.02 });
  run(sky, 30);
  sky.setScene({ moonPhase: 0.98 });
  sky.step(0.1);
  assert.ok(sky._scene.moonPhase < 0.02 || sky._scene.moonPhase > 0.98);
});

test('clouds drift and wrap; birds come and go; nothing grows', () => {
  const canvas = fakeCanvas();
  const sky = make(canvas);
  sky.setScene(DAY);
  const grids = sky._clouds.map((l) => l.grid);
  const birds = sky._birds.slice();
  const canvases = canvas.stats.canvases;
  const before = sky._clouds.map((l) => l.offset);
  let flying = 0, most = 0;
  for (let i = 0; i < 30 * 240; i++) {
    sky.step(1 / 30);
    const n = sky._birds.filter((b) => b.active).length;
    flying += n > 0;
    most = Math.max(most, n);
  }
  sky._clouds.forEach((l, i) => {
    assert.equal(l.grid, grids[i]);
    assert.notEqual(l.offset, before[i]);
    assert.ok(l.offset >= 0 && l.offset < 1);
  });
  assert.ok(sky._clouds[2].spec.speed > sky._clouds[0].spec.speed, 'near clouds move faster');
  assert.deepEqual(sky._birds, birds);
  assert.equal(sky._birds.length, MAX_BIRDS);
  assert.ok(flying > 300 && flying < 30 * 240, 'birds cross now and then');
  assert.ok(most >= 2 && most <= MAX_BIRDS);
  assert.equal(canvas.stats.canvases, canvases, 'atlases are repainted in place');
  assert.equal(canvas.stats.bad, 0);
  assert.equal(CLOUD_LAYERS.length, 3);
});

test('a steady frame is a handful of copies, and changing weather is drawn a part per frame', () => {
  const canvas = fakeCanvas(1920, 1080);
  const sky = make(canvas);
  sky.setScene({ ...DAY, birds: 0 });
  run(sky, 3);
  const frame = () => {
    const before = canvas.stats.draws;
    sky.step(1 / 60);
    return canvas.stats.draws - before;
  };
  // Clouds are copied run by run; the sun is redrawn a few times a second, not every frame.
  const steady = Array.from({ length: 120 }, frame).sort((a, b) => a - b);
  assert.ok(steady[60] > 0 && steady[60] < 60, `${steady[60]} draws in a typical frame`);
  assert.ok(steady.filter((n) => n > 60).length <= 12, 'at most a few refreshes of the sun per second');
  assert.ok(sky._clouds.every((l) => l.todo === 0));

  // Overcast and night at once: every cloud glyph changes, but never all in one frame.
  sky.setScene({ cloud: 1, daylight: 0, isDay: false });
  const body = sky._sun.count + STARS;
  let most = 0, busy = 0;
  for (let i = 0; i < 60 * 40; i++) {
    const n = frame();
    most = Math.max(most, n);
    busy += sky._clouds.some((l) => l.todo > 0);
  }
  const tallest = Math.max(...sky._clouds.map((l) => l.grid.rows));
  assert.ok(most <= GLYPHS_PER_FRAME + tallest + body + 60, `${most} draws in the busiest frame`);
  assert.ok(busy > 60, 'the redraw is spread over many frames');
  assert.ok(sky._clouds.every((l) => l.todo === 0 && l.grid.cover === 1), 'and it finishes');
  const settled = Array.from({ length: 120 }, frame).sort((a, b) => a - b);
  assert.ok(settled[60] < 60);
  assert.equal(canvas.stats.bad, 0);
});

test('no birds without `birds`, and reduced motion is still', () => {
  const sky = make(fakeCanvas());
  sky.setScene({ ...DAY, birds: 0 });
  for (let i = 0; i < 3000; i++) { sky.step(1 / 30); assert.ok(sky._birds.every((b) => !b.active)); }

  const moving = make(fakeCanvas());
  moving.setScene(DAY);
  run(moving, 20);
  assert.ok(moving._birds.some((b) => b.active));
  const offsets = moving._clouds.map((l) => l.offset);
  moving.setReducedMotion(true);
  assert.equal(moving.reducedMotion, true);
  assert.ok(moving._birds.every((b) => !b.active));
  const time = moving._time;
  for (let i = 0; i < 3000; i++) { moving.step(1 / 30); assert.ok(moving._birds.every((b) => !b.active)); }
  assert.equal(moving._time, time, 'no shimmer or twinkle');
  moving._clouds.forEach((l, i) => {
    const moved = ((l.offset - offsets[i] + 1) % 1) * l.period;
    assert.ok(moved > 0 && moved < l.spec.speed * moving._scale * 100 * 0.12, 'clouds barely drift');
  });
});

test('a long pause does not make clouds jump', () => {
  const sky = make(fakeCanvas());
  sky.setScene(DAY);
  const layer = sky._clouds[2];
  const offset = layer.offset;
  sky.step(3600);
  assert.ok(((layer.offset - offset + 1) % 1) * layer.period < 2);
});

test('zero-size canvases are safe, and a resize keeps the scene', () => {
  const canvas = fakeCanvas(0, 0);
  const sky = make(canvas);
  sky.setScene(DAY);
  sky.step(0.016);
  sky.setTheme('blue');
  sky.setReducedMotion(false);
  assert.equal(canvas.stats.draws + canvas.stats.fills, 0);

  Object.assign(canvas, { clientWidth: 900, clientHeight: 500 });
  sky.resize();
  assert.ok(canvas.stats.draws > 0 && canvas.stats.fills > 0);
  assert.equal(canvas.width, 900);
  const offsets = sky._clouds.map((l) => l.offset);

  Object.assign(canvas, { clientWidth: 0, clientHeight: 0 });
  sky.resize();
  sky.step(0.016);
  Object.assign(canvas, { clientWidth: 1800, clientHeight: 1000 });
  sky.resize();
  assert.equal(sky.width, 1800);
  assert.deepEqual(sky._clouds.map((l) => l.offset), offsets);
  // Shapes come from fixed seeds: the same size gives the same clouds again.
  const shapes = sky._clouds.map((l) => Array.from(l.grid.glyph));
  Object.assign(canvas, { clientWidth: 1700, clientHeight: 900 });
  sky.resize();
  Object.assign(canvas, { clientWidth: 1800, clientHeight: 1000 });
  sky.resize();
  assert.deepEqual(sky._clouds.map((l) => Array.from(l.grid.glyph)), shapes);
  assert.deepEqual(sky._scene, { daylight: 1, progress: 0.4, moonPhase: 0.5, cloud: 0.5, rain: 0, birds: 1 });
  for (const l of sky._clouds) assert.ok(l.period >= 1800 + l.cw - 1e-6, 'a layer wraps off screen');
  run(sky, 5);
  assert.equal(canvas.stats.bad, 0);

  const draws = canvas.stats.draws;
  sky.resize(); // same size: nothing to do
  assert.equal(canvas.stats.draws, draws);
});

test('the backing store honours devicePixelRatio and the same caps as the rain', () => {
  const { MAX_DPR, MAX_BACKING_PIXELS } = AsciiRain.internals;
  globalThis.devicePixelRatio = 3;
  try {
    const small = fakeCanvas(400, 300);
    make(small);
    assert.equal(small.width, 400 * MAX_DPR);
    const huge = fakeCanvas(5120, 2880);
    make(huge);
    assert.ok(huge.width * huge.height <= MAX_BACKING_PIXELS * 1.01);
  } finally {
    delete globalThis.devicePixelRatio;
  }
});

test('themes switch at once and unknown ones are ignored; every scene draws cleanly in every theme', () => {
  const canvas = fakeCanvas();
  const sky = make(canvas);
  sky.setScene(DAY);
  const scenes = [
    { daylight: 1, isDay: true, progress: 0.5, cloud: 0, rain: 0 },
    { daylight: 0.4, isDay: true, progress: 0.97, cloud: 0.3 },
    { daylight: 1, isDay: true, progress: 0.2, cloud: 1, rain: 1 },
    { daylight: 0, isDay: false, progress: 0.5, moonPhase: 0.5, cloud: 0, rain: 0 },
    { daylight: 0, isDay: false, progress: 0.1, moonPhase: 0.1, cloud: 0.4 },
    { daylight: 0, isDay: false, progress: 0.9, moonPhase: 0, cloud: 1, rain: 1 },
  ];
  for (const name of THEME_NAMES) {
    sky.setTheme(name);
    assert.equal(sky.theme, name);
    assert.match(sky.background, /^#[0-9a-f]{6}$/);
    for (const scene of scenes) {
      sky.setScene(scene);
      run(sky, 12);
    }
  }
  sky.setTheme('nope');
  assert.equal(sky.theme, THEME_NAMES.at(-1));
  assert.equal(canvas.stats.bad, 0);
  // The current background follows the scene: darker at night and under rain.
  sky.setScene({ daylight: 1, isDay: true, cloud: 0, rain: 0 });
  run(sky, 40);
  const clear = luminance(sky.background);
  sky.setScene({ cloud: 1, rain: 1 });
  run(sky, 40);
  assert.ok(luminance(sky.background) < clear);
});

test('start and stop drive requestAnimationFrame', () => {
  const calls = [];
  globalThis.requestAnimationFrame = (fn) => { calls.push(fn); return calls.length; };
  globalThis.cancelAnimationFrame = () => { calls.push('cancel'); };
  try {
    const canvas = fakeCanvas();
    const sky = make(canvas);
    sky.start();
    sky.start();
    assert.equal(sky.running, true);
    assert.equal(calls.length, 1);
    const fills = canvas.stats.fills;
    calls[0](1000);
    calls[1](1016);
    assert.ok(canvas.stats.fills > fills);
    sky.stop();
    sky.stop();
    assert.equal(sky.running, false);
    assert.equal(calls.at(-1), 'cancel');
    const count = calls.length;
    calls[2](1032); // a frame that was already queued does nothing
    assert.equal(calls.length, count);
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
