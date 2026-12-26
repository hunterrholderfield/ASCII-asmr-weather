'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AsciiSky = require('../src/renderer/sky.js');
const AsciiRain = require('../src/renderer/rain.js');
const { CLOUD_LAYERS, RAMP, GLYPHS, HORIZON, ZENITH, STARS, MAX_BIRDS, EASE_SECONDS, GLYPHS_PER_FRAME,
  bodyX, bodyY, lowness, moonLit, moonLight, skyLight, twilightFor, skyColor,
  columnShare, makeCloudLayer, fillClouds, makeDisc,
  FOG_BANKS, FOG_GLYPHS, FLASH_SECONDS, FLASH_REST,
  fogColor, fogBlend, fogVeil, fogStars, fogClouds, windFactor, flashLevel, makeFogBank } = AsciiSky.internals;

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
  const stats = { draws: 0, fills: 0, text: new Set(), bad: 0, canvases: 0, log: null }; // log: every call, if an array
  const doc = { createElement: () => { stats.canvases++; return make(0, 0); } };
  function make(cw, ch) {
    const canvas = {
      ownerDocument: doc, clientWidth: cw, clientHeight: ch, width: 0, height: 0,
      getContext: () => ({
        fillRect(...args) {
          stats.fills++;
          stats.log?.push(['fill', this.fillStyle, this.globalAlpha, ...args]);
        },
        clearRect() {},
        fillText(s) { stats.text.add(s); },
        drawImage(img, sx, sy, sw, sh, ...rest) {
          stats.draws++;
          stats.log?.push(['draw', this.globalAlpha, sx, sy, sw, sh, ...rest]);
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

// ---- fog, wind and lightning -------------------------------------------------------------------

const STORM = { daylight: 0.25, isDay: true, progress: 0.4, moonPhase: 0.5, cloud: 1, rain: 1, birds: 0 };
// Everything one frame draws, on a canvas made with fakeCanvas().
const frameLog = (sky, canvas, dt = 1 / 60) => {
  canvas.stats.log = [];
  sky.step(dt);
  const log = canvas.stats.log;
  canvas.stats.log = null;
  return log;
};

test('fog and wind are scene fields: 0 by default, clamped, and eased like the rest', () => {
  const sky = make(fakeCanvas());
  assert.deepEqual(sky._air, { fog: 0, wind: 0 });
  sky.setScene({ ...DAY, fog: 0.5, wind: 0.2 });
  assert.deepEqual(sky._air, { fog: 0.5, wind: 0.2 }, 'the first scene applies at once');
  sky.setScene({ fog: 1, wind: 7 });
  assert.deepEqual(sky._airTarget, { fog: 1, wind: 1 });
  assert.equal(sky._air.fog, 0.5, 'nothing snaps');
  sky.step(1 / 60);
  assert.ok(sky._air.fog > 0.5 && sky._air.fog < 0.52 && sky._air.wind > 0.2 && sky._air.wind < 0.22);
  run(sky, EASE_SECONDS);
  assert.ok(sky._air.fog > 0.75 && sky._air.fog < 0.95);
  run(sky, 30);
  assert.deepEqual(sky._air, { fog: 1, wind: 1 });
  sky.setScene({ fog: 'x', wind: NaN });
  sky.setScene({ cloud: 0.3 });
  assert.deepEqual(sky._airTarget, { fog: 1, wind: 1 }, 'missing or unusable values keep what was set');
  sky.setScene({ fog: -2, wind: null });
  assert.deepEqual(sky._airTarget, { fog: 0, wind: 1 });
  run(sky, 40);
  assert.equal(sky._air.fog, 0);
  // A scene without them is a scene without fog or wind.
  const plain = make(fakeCanvas());
  plain.setScene(DAY);
  run(plain, 5);
  assert.deepEqual(plain._air, { fog: 0, wind: 0 });
});

test('fog takes the stars, dims the sun and moon, fades the clouds and flattens the sky', () => {
  assert.equal(fogStars(0), 1);
  assert.equal(fogStars(1), 0);
  assert.equal(fogVeil(0), 1);
  assert.ok(fogVeil(1) > 0.05 && fogVeil(1) < 0.25, 'a faint glow is left of the sun');
  assert.ok(fogVeil(0.4) > 0.75, 'mist leaves it nearly alone');
  for (let f = 0; f < 1; f += 0.1) {
    assert.ok(fogStars(f + 0.1) <= fogStars(f) && fogVeil(f + 0.1) <= fogVeil(f));
    for (const depth of [0, 1, 2]) assert.ok(fogClouds(f + 0.1, depth) <= fogClouds(f, depth));
  }
  for (const depth of [0, 1, 2]) {
    assert.equal(fogClouds(0, depth), 1);
    assert.ok(fogClouds(1, depth) > 0 && fogClouds(1, depth) < 0.3, 'clouds are barely there in thick fog');
  }
  assert.ok(fogClouds(0.6, 0) < fogClouds(0.6, 2), 'the low clouds go first');

  // Mist lies on the horizon; thick fog reaches the top.
  for (let at = 0; at <= 1; at += 0.1) assert.equal(fogBlend(0, at), 0);
  assert.ok(fogBlend(0.4, 0.1) < 0.05 && fogBlend(0.4, HORIZON) > 0.2);
  assert.ok(fogBlend(1, 0.05) > 0.35 && fogBlend(1, HORIZON) > 0.8 && fogBlend(1, 1) <= 1);
  for (let at = 0; at < 0.7; at += 0.1) assert.ok(fogBlend(0.7, at + 0.1) > fogBlend(0.7, at));
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  for (const name of THEME_NAMES) {
    const pale = fogColor(name, 1), murk = fogColor(name, 0);
    pale.concat(murk).forEach((v) => assert.ok(v >= 0 && v <= 255));
    assert.ok(lum(pale) > lum(skyColor(name, 1, 0, 0.3)) + 15, `${name}: pale by day`);
    assert.ok(lum(pale) < 130, 'but bright glyphs still read on it');
    assert.ok(lum(murk) > luminance(AsciiRain.THEMES[name].background) && lum(murk) < 40, `${name}: murky at night`);
  }

  // In the sky itself: stars at night without fog, none in fog; the moon stays as a glow.
  const night = { daylight: 0, isDay: false, progress: 0.5, moonPhase: 0.5, cloud: 0, rain: 0, birds: 0 };
  const canvas = fakeCanvas();
  const sky = make(canvas);
  sky.setScene(night);
  run(sky, 1);
  assert.equal(sky._heavens.stars, true);
  sky.setScene({ fog: 1 });
  run(sky, 30);
  assert.equal(sky._heavens.stars, false);
  assert.equal(sky._heavens.body, true);
  assert.equal(canvas.stats.bad, 0);
});

test('fog banks are long thin streaks of light glyphs, densest along the middle', () => {
  const bank = makeFogBank(240, 5, seeded(4));
  assert.deepEqual(makeFogBank(240, 5, seeded(4)).glyph, bank.glyph, 'the same seed gives the same fog');
  const filledIn = (r) => bank.glyph.subarray(r * 240, (r + 1) * 240).filter(Boolean).length;
  const all = bank.glyph.filter(Boolean).length / bank.glyph.length;
  assert.ok(all > 0.25 && all < 0.9, `${all} of the cells`);
  assert.ok(filledIn(2) > filledIn(0) && filledIn(2) > filledIn(4));
  let runs = 0, longest = 0, length = 0;
  for (let i = 0; i < bank.glyph.length; i++) {
    if (!bank.glyph[i]) { length = 0; continue; }
    assert.ok(FOG_GLYPHS.includes(GLYPHS[bank.glyph[i] - 1]), 'nothing round or heavy');
    assert.ok(bank.level[i] < 3);
    if (i % 240 === 0) length = 0;
    if (!length) runs++;
    longest = Math.max(longest, ++length);
  }
  assert.ok(longest > 25, 'streaks, not specks');
  assert.ok(runs < 5 * 40);
  for (const c of FOG_GLYPHS) assert.ok(!'oO08@&*#'.includes(c));
  // Banks are stacked from the horizon up: the lowest appear first.
  let last = 0;
  for (const [at, rows, depth, alpha, from] of FOG_BANKS) {
    assert.ok(at > last && at < 1 && rows >= 1 && depth >= 0 && depth < 3 && alpha > 0 && alpha <= 1 && from < 0.8);
    if (at > HORIZON + 0.1) assert.ok(alpha <= 0.5, 'quiet where the splashes and the controls are');
    if (at < 0.45) assert.ok(from > 0.5, 'high banks belong to thick fog');
    last = at;
  }
  assert.ok(FOG_BANKS[0][0] > 0.3 && FOG_BANKS[0][0] < 0.45, 'thick fog veils the lower 60% of the window');
});

test('fog is drawn as a few copies per frame, more of them the thicker it is, and none without fog', () => {
  const shown = (fog) => {
    const canvas = fakeCanvas(1920, 1080);
    const sky = make(canvas);
    sky.setScene({ ...DAY, cloud: 0.2, birds: 0, fog });
    run(sky, 3);
    const draws = Array.from({ length: 60 }, () => frameLog(sky, canvas).filter((op) => op[0] === 'draw').length);
    assert.equal(canvas.stats.bad, 0);
    return { sky, canvas, banks: sky._banks.filter((b) => b.shown).length, draws: draws.sort((a, b) => a - b)[30] };
  };
  const none = shown(0), mist = shown(0.4), thick = shown(1);
  assert.equal(none.banks, 0);
  assert.ok(mist.banks >= 2 && mist.banks <= 6, `${mist.banks} banks of mist`);
  assert.equal(thick.banks, FOG_BANKS.length);
  assert.ok(mist.sky._banks.every((b) => !b.shown || b.at > 0.55), 'mist stays near the horizon');
  assert.ok(mist.draws > none.draws && thick.draws > mist.draws);
  assert.ok(thick.draws <= none.draws + 2 * FOG_BANKS.length, `${thick.draws} draws in a frame of thick fog`);
  // The strips are tinted and thinned when they are made, so a frame copies them as they are.
  assert.ok(frameLog(thick.sky, thick.canvas).every((op) => op[0] !== 'draw' || op[1] === 1 || op[1] === undefined));
  // Fog drifts, and clears again without leaving anything behind.
  const offsets = thick.sky._banks.map((b) => b.offset);
  run(thick.sky, 5);
  thick.sky._banks.forEach((b, i) => assert.notEqual(b.offset, offsets[i]));
  thick.sky.setScene({ fog: 0 });
  run(thick.sky, 40);
  assert.equal(thick.sky._air.fog, 0);
  const after = Array.from({ length: 60 }, () => frameLog(thick.sky, thick.canvas).filter((op) => op[0] === 'draw').length);
  assert.ok(Math.abs(after.sort((a, b) => a - b)[30] - none.draws) <= 2, 'as many copies as before the fog');
  // A resize in fog repaints all of it in the same frame.
  Object.assign(mist.canvas, { clientWidth: 1000, clientHeight: 700 });
  mist.sky.resize();
  assert.ok(mist.sky._fog.every((d) => d.stamp === mist.sky._stamp));
  mist.sky.setTheme('amber');
  run(mist.sky, 1);
  assert.equal(mist.canvas.stats.bad, 0);
  for (const s of mist.canvas.stats.text) assert.ok(s.length === 1 && GLYPHS.includes(s));
});

test('wind makes clouds and fog drift faster, up to about five times, and keeps most birds away', () => {
  assert.equal(windFactor(0), 1);
  assert.ok(windFactor(1) >= 4.5 && windFactor(1) <= 5.5);
  assert.equal(windFactor(9), windFactor(1));
  const drifted = (wind) => {
    const sky = make(fakeCanvas());
    sky.setScene({ ...DAY, fog: 0.5, wind });
    const clouds = sky._clouds.map((l) => l.offset), banks = sky._banks.map((b) => b.offset);
    let flying = 0;
    for (let i = 0; i < 30 * 240; i++) {
      sky.step(1 / 30);
      if (i === 299) { // after 10 s; nothing has wrapped yet
        sky.moved = sky._clouds.map((l, j) => ((l.offset - clouds[j] + 1) % 1) * l.period);
        sky.fogMoved = sky._banks.map((b, j) => ((b.offset - banks[j] + 1) % 1) * b.depth.period);
      }
      flying += sky._birds.filter((b) => b.active).length;
    }
    return { sky, moved: sky.moved, fogMoved: sky.fogMoved, flying };
  };
  const calm = drifted(0), breeze = drifted(0.5), gale = drifted(1);
  calm.moved.forEach((px, i) => {
    const today = CLOUD_LAYERS[i].speed * calm.sky._scale * 10;
    assert.ok(Math.abs(px - today) < today * 0.01, 'no wind: the drift there always was');
    assert.ok(breeze.moved[i] > px * 1.5 && gale.moved[i] > breeze.moved[i] * 1.2, 'faster with every step of wind');
    assert.ok(gale.moved[i] > px * 4 && gale.moved[i] < px * 6);
    // The layers keep their speeds relative to each other.
    assert.ok(Math.abs(gale.moved[i] / gale.moved[0] - px / calm.moved[0]) < 0.01);
  });
  calm.fogMoved.forEach((px, i) => {
    assert.ok(px > 0 && px < calm.moved[2], 'fog is slower than the near clouds');
    assert.ok(breeze.fogMoved[i] > px && gale.fogMoved[i] > breeze.fogMoved[i]);
  });
  assert.ok(calm.flying > 0 && gale.flying < calm.flying * 0.6, `${gale.flying} against ${calm.flying} bird frames`);
});

test('lightning is a soft glow with one gentle flicker, not a strobe', () => {
  assert.equal(flashLevel(0), 0);
  assert.equal(flashLevel(-1), 0);
  assert.equal(flashLevel(FLASH_SECONDS), 0);
  assert.equal(flashLevel(NaN), 0);
  assert.ok(Math.abs(flashLevel(0.08) - 1) < 1e-9, 'up within 80 ms');
  assert.ok(FLASH_SECONDS > 0.6 && FLASH_SECONDS < 1, 'gone in under a second');
  let peaks = 0, lowest = 1, last = 0, rising = true, most = 0;
  for (let t = 0.001; t < FLASH_SECONDS; t += 0.001) {
    const v = flashLevel(t);
    assert.ok(v >= 0 && v <= 1);
    most = Math.max(most, Math.abs(v - last));
    if (rising && v < last) { peaks++; rising = false; }
    if (!rising && v > last) { rising = true; lowest = Math.min(lowest, last); }
    last = v;
  }
  assert.ok(peaks >= 1 && peaks <= 2, `${peaks} peaks`);
  assert.ok(lowest >= 0.6, 'between them it dims a little; it never goes dark');
  assert.ok(most < 0.03, 'no jumps: the light changes smoothly from one millisecond to the next');
  assert.ok(last < 0.01);
  assert.ok(FLASH_SECONDS + FLASH_REST >= 1, 'at most one sheet of lightning a second, well under 3 flashes a second');
});

test('flash() lights the clouds for under a second and leaves the sky exactly as it was', () => {
  const canvas = fakeCanvas(1280, 800), twinCanvas = fakeCanvas(1280, 800);
  const sky = make(canvas), twin = make(twinCanvas); // the same seed: the same sky, but no lightning
  for (const each of [sky, twin]) {
    each.setScene(STORM);
    run(each, 2);
  }
  assert.deepEqual(frameLog(sky, canvas), frameLog(twin, twinCanvas));

  assert.equal(sky.flash(1), true);
  const draws = (log) => log.filter((op) => op[0] === 'draw').length;
  let lit = 0, most = 0;
  for (let i = 0; i < 90; i++) { // a second and a half
    const mine = frameLog(sky, canvas), other = frameLog(twin, twinCanvas);
    const extra = draws(mine) - draws(other);
    most = Math.max(most, extra);
    // Only the first frame sets anything up (the shape of the light, as flat cells).
    if (i > 0) assert.equal(mine.length - other.length, extra);
    else assert.ok(mine.length - other.length < 2000);
    if (extra > 0) {
      lit++;
      assert.ok(i < FLASH_SECONDS * 60 + 1, 'nothing of it is left after it has died away');
      // The light is laid over the clouds at a low alpha; what is underneath is drawn as ever.
      const added = mine.filter((op) => op[0] === 'draw' && op[1] < 1);
      assert.ok(added.length >= 4);
      added.forEach((op) => assert.ok(op[1] > 0 && op[1] <= 1));
    } else {
      assert.deepEqual(mine, other);
    }
  }
  assert.ok(lit > 30 && lit <= FLASH_SECONDS * 60, `${lit} frames of light`);
  assert.ok(most < 50, `${most} more draws at most in a frame: the clouds are not drawn again`);
  assert.deepEqual(sky._scene, twin._scene);
  assert.deepEqual(sky._clouds.map((l) => l.offset), twin._clouds.map((l) => l.offset));
  for (let i = 0; i < 30; i++) assert.deepEqual(frameLog(sky, canvas), frameLog(twin, twinCanvas));
  assert.equal(canvas.stats.bad, 0);

  // It is held to a budget: gentler the stronger it would be, half as strong at half the strength.
  assert.ok(sky._flash.lift > 0 && sky._flash.lift < 0.12 && sky._flash.glow > 0 && sky._flash.glow <= 1);
  const { lift, glow, boltCount } = sky._flash;
  assert.ok(boltCount > 3, 'a strong flash under a full deck shows a thin bolt');
  assert.equal(sky.flash(0.5), true);
  sky.step(1 / 60);
  assert.ok(Math.abs(sky._flash.lift - lift / 2) < 1e-9 && Math.abs(sky._flash.glow - glow / 2) < 1e-9);
  assert.equal(sky._flash.boltCount, 0, 'and a weak one does not');
});

test('flashes never stack or follow each other closely; none with reduced motion', () => {
  const canvas = fakeCanvas();
  const sky = make(canvas);
  sky.setScene(STORM);
  run(sky, 1);
  assert.equal(sky.flash(), true, 'full strength by default');
  assert.equal(sky._flash.strength, 1);
  sky.step(0.1);
  const { at, strength } = sky._flash;
  assert.equal(sky.flash(0.3), false, 'one at a time');
  assert.deepEqual([sky._flash.at, sky._flash.strength], [at, strength]);
  run(sky, FLASH_SECONDS);
  assert.equal(sky.flash(1), false, 'and a moment of dark after it');
  run(sky, FLASH_REST);
  assert.equal(sky.flash(1), true);
  // Asked for in every frame, there is still less than one a second.
  let started = 0;
  for (let i = 0; i < 600; i++) {
    started += sky.flash(1);
    sky.step(1 / 60);
  }
  assert.ok(started >= 6 && started <= 10 / (FLASH_SECONDS + FLASH_REST) + 1, `${started} flashes in 10 s`);
  assert.equal(sky.flash(0), false);
  assert.equal(sky.flash(-1), false);
  run(sky, 2);
  assert.equal(sky.flash('x'), true, 'an unusable strength is full strength');

  // Reduced motion: an ongoing flash ends, and no new one starts.
  sky.step(0.1);
  sky.setReducedMotion(true);
  assert.equal(flashLevel(sky._flash.t), 0);
  assert.equal(sky.flash(1), false);
  const lowAlpha = (log) => log.filter((op) => op[0] === 'draw' && op[4] === undefined && op[1] < 1).length;
  for (let i = 0; i < 90; i++) assert.equal(lowAlpha(frameLog(sky, canvas)), 0, 'no light is laid over the sky');
  sky.setReducedMotion(false);
  assert.equal(sky.flash(1), true);

  // In a clear sky there is nothing to light up: only a faint glow low on the horizon.
  const clear = make(fakeCanvas());
  clear.setScene({ ...STORM, cloud: 0, rain: 0 });
  assert.equal(clear.flash(1), true);
  run(clear, 0.1);
  assert.ok(clear._flash.y > 0 && clear._flash.boltCount === 0);
  sky.step(1 / 60);
  assert.ok(clear._flash.lift < sky._flash.lift);

  // Odd moments: no canvas, a resize or a new theme in mid-flash, a long pause.
  assert.equal(make(fakeCanvas(0, 0)).flash(1), false);
  for (const disturb of [(s, c) => { c.clientWidth = 640; s.resize(); }, (s) => s.setTheme('blue'), (s) => s.step(3600)]) {
    const c = fakeCanvas();
    const s = make(c);
    s.setScene({ ...STORM, fog: 0.7, wind: 1 });
    run(s, 1);
    s.flash(1);
    run(s, 0.1);
    disturb(s, c);
    run(s, 2);
    assert.equal(c.stats.bad, 0);
    assert.equal(s.flash(1), true);
    run(s, 2);
    assert.equal(c.stats.bad, 0);
  }
});
