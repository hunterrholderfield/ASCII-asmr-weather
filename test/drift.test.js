'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AsciiDrift = require('../src/renderer/drift.js');
const AsciiRain = require('../src/renderer/rain.js');
const { SNOW_LAYERS, LEAF, PETAL, PALETTES, GLYPHS, FIREFLIES, FIREFLY_TOP, FLY_LIT, MAX_FLAKES, MAX_LEAVES,
  MAX_PETALS, REDUCED_COUNT, REDUCED_SPEED, snowShare, liveCount, windSpeed, gustAt, fallFor,
  fireflyGlow, fireflyGlyph, flutterX, flutterY, poolFactor } = AsciiDrift.internals;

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
  const stats = { draws: 0, clears: 0, text: new Set(), bad: 0, canvases: 0 };
  const doc = { createElement: () => { stats.canvases++; return make(0, 0); } };
  function make(cw, ch) {
    return {
      ownerDocument: doc, clientWidth: cw, clientHeight: ch, width: 0, height: 0,
      getContext: () => ({
        fillRect() {},
        clearRect() { stats.clears++; },
        fillText(s) { stats.text.add(s); },
        drawImage(img, sx, sy, sw, sh, ...rest) {
          stats.draws++;
          const inside = sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && sx + sw <= img.width && sy + sh <= img.height;
          if (!inside || rest.length !== 4 || !rest.every(Number.isFinite)) stats.bad++;
        },
      }),
    };
  }
  return Object.assign(make(w, h), { stats });
}

const make = (canvas, options) => new AsciiDrift(canvas, { random: seeded(), ...options });
const run = (drift, seconds, dt = 1 / 30) => { for (let t = 0; t < seconds; t += dt) drift.step(dt); };
const total = (drift) => {
  const c = drift.counts;
  return c.snow + c.leaves + c.petals + c.fireflies;
};
const flakes = (drift) => drift._snow.flatMap((layer) => layer.pool.filter((f) => f.active));
const everything = (drift) => [...drift._snow, drift._leaves, drift._petals, drift._flies]
  .flatMap((kind) => kind.pool.filter((f) => f.active));
const NOTHING = { snow: 0, leaves: 0, petals: 0, fireflies: 0 };

test('only printable ASCII is ever used', () => {
  for (const c of GLYPHS) assert.ok(c.charCodeAt(0) >= 33 && c.charCodeAt(0) <= 126, c);
  assert.equal(new Set(GLYPHS).size, GLYPHS.length);
  const canvas = fakeCanvas();
  const drift = make(canvas);
  drift.setScene({ snow: 1, leaves: 1, petals: 1, fireflies: 1, wind: 0.5, daylight: 0.5 });
  run(drift, 20);
  assert.ok(canvas.stats.text.size > 0);
  for (const s of canvas.stats.text) assert.ok(s.length === 1 && GLYPHS.includes(s));
  assert.ok(canvas.stats.draws > 1000);
  assert.equal(canvas.stats.bad, 0, 'every glyph is read from inside its atlas');
});

test('the layers go from far (small, slow, dim, many) to near', () => {
  for (let i = 1; i < SNOW_LAYERS.length; i++) {
    const far = SNOW_LAYERS[i - 1], near = SNOW_LAYERS[i];
    assert.ok(near.size > far.size && near.speed > far.speed && near.alpha >= far.alpha);
    assert.ok(near.count < far.count && near.wind > far.wind && near.sway > far.sway);
  }
  for (const layer of SNOW_LAYERS) {
    assert.ok(layer.speed * (1 - layer.vary) >= 20 && layer.speed * (1 + layer.vary) <= 100, 'snow falls slowly');
    for (const c of layer.glyphs) assert.ok("*+.'o`,".includes(c), c);
  }
  assert.ok(PETAL.speed[1] < LEAF.speed[1] && PETAL.size < LEAF.size, 'petals are lighter than leaves');
  assert.ok(PETAL.drift[0] > LEAF.drift[0], 'and drift more sideways');
  assert.ok(FIREFLIES >= 10 && FIREFLIES <= 16);
});

test('every theme has its leaves, petals and fireflies', () => {
  assert.deepEqual(Object.keys(PALETTES).sort(), [...THEME_NAMES].sort());
  for (const name of THEME_NAMES) {
    const p = PALETTES[name];
    for (const hex of [...p.leaf, ...p.petal, p.fly]) assert.match(hex, /^#[0-9a-f]{6}$/);
    assert.equal(p.leaf.length, 3);
    assert.equal(p.petal.length, 3);
  }
});

test('snow thickens with the amount', () => {
  assert.equal(snowShare(0), 0);
  assert.equal(snowShare(1), 1);
  assert.ok(snowShare(0.3) > 0.1 && snowShare(0.3) < 0.3, 'flurries are sparse');
  for (let a = 0; a < 1; a += 0.05) assert.ok(snowShare(a + 0.05) > snowShare(a));
  assert.equal(snowShare(-1), 0);
  assert.equal(snowShare(7), 1);

  assert.equal(liveCount(100, 0, false), 0);
  assert.equal(liveCount(0, 1, false), 0);
  assert.equal(liveCount(100, 1, false), 100);
  assert.equal(liveCount(100, 0.001, false), 1, 'anything above nothing shows');
  assert.equal(liveCount(100, 3, false), 100);
  assert.equal(liveCount(100, 1, true), Math.round(100 * REDUCED_COUNT));
  assert.equal(liveCount(100, NaN, false), 0);
});

test('the wind rises with its setting and gusts slowly around it', () => {
  assert.ok(windSpeed(0) < 6, 'still air is nearly still');
  assert.ok(windSpeed(1) > 200, 'a gale drives the snow sideways');
  for (let w = 0; w < 1; w += 0.1) assert.ok(windSpeed(w + 0.1) > windSpeed(w));
  assert.equal(windSpeed(-2), windSpeed(0));
  assert.equal(windSpeed(9), windSpeed(1));

  for (const wind of [0, 0.5, 1]) {
    let lo = Infinity, hi = -Infinity, jump = 0, sum = 0, n = 0;
    for (let t = 0; t < 600; t += 0.1) {
      const g = gustAt(t, wind);
      jump = Math.max(jump, Math.abs(g - gustAt(t + 0.1, wind)));
      lo = Math.min(lo, g);
      hi = Math.max(hi, g);
      sum += g;
      n++;
    }
    assert.ok(lo > 0.2 && hi < 1.8, 'never calm, never double');
    assert.ok(jump < 0.03, 'gusts rise and fall slowly');
    assert.ok(Math.abs(sum / n - 1) < 0.05);
    if (wind === 1) assert.ok(hi - lo > 1, 'a gale is gusty');
    if (wind === 0) assert.ok(hi - lo < 0.4);
  }
  assert.equal(fallFor(0), 1);
  assert.ok(fallFor(1) > 1 && fallFor(1) < 1.6);
});

test('a firefly swells, fades and stays dark for a while', () => {
  assert.equal(fireflyGlow(0), 0);
  assert.ok(Math.abs(fireflyGlow(FLY_LIT / 2) - 1) < 1e-9);
  assert.equal(fireflyGlow(FLY_LIT + 0.01), 0);
  assert.equal(fireflyGlow(0.99), 0);
  assert.ok(Math.abs(fireflyGlow(1.2) - fireflyGlow(0.2)) < 1e-9, 'the cycle repeats');
  for (let p = 0; p <= 1; p += 0.01) {
    const g = fireflyGlow(p);
    assert.ok(g >= 0 && g <= 1);
    assert.ok(Math.abs(g - fireflyGlow(p + 0.01)) < 0.1, 'no blinking: the light changes softly');
  }
  const star = GLYPHS.indexOf('*');
  assert.equal(fireflyGlyph(1, star), star);
  assert.equal(GLYPHS[fireflyGlyph(0.5, star)], '+');
  assert.equal(GLYPHS[fireflyGlyph(0.1, star)], '.');
  assert.equal(fireflyGlyph(0, star), -1);
});

test('a leaf swings from side to side on a row of cups', () => {
  assert.equal(flutterX(0, 30), 0);
  assert.ok(Math.abs(flutterX(Math.PI / 2, 30) - 30) < 1e-9);
  assert.ok(Math.abs(flutterX(-Math.PI / 2, 30) + 30) < 1e-9);
  // Lowest (largest y) in the middle of the swing, lifted at both ends.
  assert.ok(flutterY(0, 30, 0.25) > 0);
  assert.ok(Math.abs(flutterY(0, 30, 0.25) - flutterY(Math.PI, 30, 0.25)) < 1e-9);
  assert.ok(flutterY(Math.PI / 2, 30, 0.25) < 0 && flutterY(-Math.PI / 2, 30, 0.25) < 0);
  assert.ok(Math.abs(flutterY(0.7, 30, 0.25)) <= 30 * 0.25);
});

test('pools grow with the window but stay capped', () => {
  assert.equal(poolFactor(1280, 800, 1), 1);
  assert.ok(poolFactor(400, 300, 0.85) < 1);
  assert.ok(poolFactor(8000, 5000, 2) <= 1.6);
  for (const [w, h] of [[320, 200], [800, 600], [1920, 1080], [3840, 2160], [7680, 4320]]) {
    const drift = make(fakeCanvas(w, h));
    const count = drift._snow.reduce((n, layer) => n + layer.pool.length, 0);
    assert.ok(count > 100 && count <= MAX_FLAKES, `${w}x${h}: ${count} flakes`);
    assert.ok(drift._leaves.pool.length >= 1 && drift._leaves.pool.length <= MAX_LEAVES);
    assert.ok(drift._petals.pool.length >= 1 && drift._petals.pool.length <= MAX_PETALS);
    assert.equal(drift._flies.pool.length, FIREFLIES);
  }
});

test('nothing in the air costs nothing', () => {
  const canvas = fakeCanvas();
  const drift = make(canvas);
  assert.equal(drift.empty, true);
  const before = { ...canvas.stats };
  run(drift, 5);
  drift.setScene({ wind: 1, daylight: 0 }); // wind alone puts nothing in the air
  run(drift, 5);
  assert.equal(canvas.stats.draws, 0);
  assert.equal(canvas.stats.clears, before.clears, 'the canvas is not even cleared');
  assert.equal(total(drift), 0);
});

test('counts rise with the amounts and are zero at zero', () => {
  for (const kind of ['snow', 'leaves', 'petals', 'fireflies']) {
    let last = 0;
    for (const amount of [0, 0.3, 0.65, 1]) {
      const drift = make(fakeCanvas(1280, 800));
      drift.setScene({ ...NOTHING, [kind]: amount });
      run(drift, 3);
      const n = drift.counts[kind];
      if (amount === 0) assert.equal(n, 0);
      else assert.ok(n > last, `${kind} at ${amount}: ${n} > ${last}`);
      assert.equal(total(drift), n, 'the other kinds stay out of it');
      last = n;
    }
  }
  const drift = make(fakeCanvas(1280, 800));
  drift.setScene({ ...NOTHING, fireflies: 1 });
  run(drift, 2);
  assert.equal(drift.counts.fireflies, FIREFLIES);
});

test('the first scene applies at once; later ones ease in', () => {
  const canvas = fakeCanvas(1280, 800);
  const drift = make(canvas);
  drift.setScene({ snow: 1, daylight: 0.5 });
  drift.step(1 / 60);
  const full = drift.counts.snow;
  assert.ok(full > 500, 'heavy snow is dense from the first frame');
  assert.ok(flakes(drift).every((f) => f.fade === 1));
  assert.ok(flakes(drift).some((f) => f.y > 400), 'as if it had been snowing for a while');
  assert.ok(canvas.stats.draws >= full);

  const late = make(fakeCanvas(1280, 800));
  late.setScene({ snow: 0 });
  late.setScene({ snow: 1 });
  late.step(1 / 60);
  assert.ok(late.counts.snow > 0 && late.counts.snow < full * 0.1, 'only a little at first');
  assert.ok(flakes(late).every((f) => f.fade < 0.1), 'and it fades in');
  run(late, 1);
  const soon = late.counts.snow;
  assert.ok(soon < full * 0.7);
  run(late, 20);
  assert.equal(late.counts.snow, full);
  assert.ok(flakes(late).every((f) => f.fade === 1));
});

test('missing fields keep their value and odd ones are ignored', () => {
  const drift = make(fakeCanvas());
  drift.setScene({ snow: 0.5, wind: 0.4, daylight: 0.2 });
  drift.setScene({ leaves: 0.3 });
  drift.setScene({ snow: 'x', wind: null, daylight: undefined, petals: NaN });
  drift.setScene();
  drift.setScene(null);
  assert.deepEqual(drift._want, { snow: 0.5, leaves: 0.3, petals: 0, fireflies: 0, wind: 0.4, daylight: 0.2 });
  drift.setScene({ snow: 5, leaves: -3, fireflies: '0.25' });
  assert.deepEqual(drift._want, { snow: 1, leaves: 0, petals: 0, fireflies: 0.25, wind: 0.4, daylight: 0.2 });
});

test('it empties out after the amounts go to nothing, and then stops drawing', () => {
  const canvas = fakeCanvas(1280, 800);
  const drift = make(canvas);
  drift.setScene({ snow: 1, leaves: 1, petals: 1, fireflies: 1, wind: 0.3 });
  run(drift, 10);
  const before = total(drift);
  assert.ok(before > 500);
  assert.equal(drift.empty, false);

  drift.setScene(NOTHING);
  run(drift, 1);
  assert.ok(total(drift) > before * 0.4, 'particles finish their fade rather than vanish');
  run(drift, 25);
  assert.equal(total(drift), 0);
  assert.equal(drift.empty, true);
  assert.equal(everything(drift).length, 0);

  const { draws, clears } = canvas.stats;
  run(drift, 5);
  assert.equal(canvas.stats.draws, draws);
  assert.equal(canvas.stats.clears, clears);

  drift.setScene({ snow: 0.5 }); // and it starts again
  run(drift, 10);
  assert.ok(drift.counts.snow > 50);
  assert.ok(canvas.stats.draws > draws);
});

test('wind moves the snow sideways', () => {
  const travel = (wind, seconds = 2) => {
    const drift = make(fakeCanvas(1280, 800));
    drift.setScene({ snow: 1, wind });
    drift.step(1 / 60);
    const near = drift._snow[drift._snow.length - 1];
    const tracked = near.pool.filter((f) => f.active).map((f) => ({ f, x: f.x, y: f.y }));
    run(drift, seconds, 1 / 60);
    // Only flakes that neither wrapped round nor started again at the top.
    const moved = tracked.filter(({ f, x, y }) => f.y > y && f.x >= x);
    assert.ok(moved.length > tracked.length * 0.3);
    const mean = (pick) => moved.reduce((sum, m) => sum + pick(m), 0) / moved.length;
    return { dx: mean(({ f, x }) => f.x - x), dy: mean(({ f, y }) => f.y - y) };
  };
  const calm = travel(0), breeze = travel(0.5), gale = travel(1);
  assert.ok(calm.dy > 80, 'it falls');
  assert.ok(calm.dx < calm.dy * 0.12, 'nearly straight down in still air');
  assert.ok(breeze.dx > calm.dx * 5 && gale.dx > breeze.dx * 2);
  assert.ok(gale.dx > gale.dy, 'a blizzard goes more sideways than down');
  assert.ok(gale.dy > calm.dy, 'and comes down harder');
});

test('snow sways gently and never leaves the window sideways for good', () => {
  const drift = make(fakeCanvas(1280, 800));
  drift.setScene({ snow: 1, wind: 1 });
  run(drift, 60);
  for (const f of flakes(drift)) {
    assert.ok(f.x > -40 && f.x < 1320, `x ${f.x}`);
    assert.ok(f.y < 840);
    assert.ok(Math.abs(f.px - f.x) <= f.amp + 1e-9);
  }
  const xs = flakes(drift).map((f) => f.x);
  assert.ok(xs.filter((x) => x < 640).length > xs.length * 0.35, 'the left half does not empty in a gale');
});

test('reduced motion means far fewer, much slower particles and steady fireflies', () => {
  const scene = { snow: 1, leaves: 1, petals: 1, fireflies: 1, wind: 0.2 };
  const full = make(fakeCanvas(1280, 800));
  const calm = make(fakeCanvas(1280, 800), { reducedMotion: true });
  full.setScene(scene);
  calm.setScene(scene);
  run(full, 1);
  run(calm, 1);
  assert.equal(calm.reducedMotion, true);
  for (const kind of ['snow', 'leaves', 'petals']) {
    assert.ok(calm.counts[kind] > 0 && calm.counts[kind] < full.counts[kind] * 0.45, kind);
  }
  assert.equal(calm.counts.fireflies, FIREFLIES);

  const fallen = (drift) => {
    const tracked = flakes(drift).map((f) => ({ f, y: f.y }));
    run(drift, 2);
    const moved = tracked.filter(({ f, y }) => f.active && f.y > y);
    return moved.reduce((sum, { f, y }) => sum + f.y - y, 0) / moved.length;
  };
  const fast = fallen(full), slow = fallen(calm);
  assert.ok(slow > 0 && slow < fast * 0.4, `${slow} vs ${fast}`);
  assert.ok(Math.abs(slow / fast - REDUCED_SPEED) < 0.12);

  // Steady light: every firefly is drawn in every frame.
  const canvas = fakeCanvas(1280, 800);
  const flies = make(canvas, { reducedMotion: true });
  flies.setScene({ ...NOTHING, fireflies: 1 });
  run(flies, 3);
  for (let i = 0; i < 200; i++) {
    const before = canvas.stats.draws;
    flies.step(1 / 30);
    assert.equal(canvas.stats.draws - before, FIREFLIES);
  }
  // Blinking otherwise: some are dark at any moment, and each one is lit at some point.
  const blinking = fakeCanvas(1280, 800);
  const lively = make(blinking);
  lively.setScene({ ...NOTHING, fireflies: 1 });
  let least = Infinity, most = 0;
  for (let i = 0; i < 300; i++) {
    const before = blinking.stats.draws;
    lively.step(1 / 30);
    least = Math.min(least, blinking.stats.draws - before);
    most = Math.max(most, blinking.stats.draws - before);
  }
  assert.ok(least < FIREFLIES && most > least && most <= FIREFLIES);

  // Switching it on later thins the air out gradually.
  full.setReducedMotion(true);
  run(full, 15);
  assert.ok(full.counts.snow < calm.counts.snow * 1.2);
});

test('fireflies stay in the lower part of the window', () => {
  const drift = make(fakeCanvas(1000, 700));
  drift.setScene({ ...NOTHING, fireflies: 1, wind: 1, daylight: 0 });
  for (let i = 0; i < 4000; i++) {
    drift.step(1 / 20);
    if (i % 50) continue;
    for (const f of drift._flies.pool) {
      assert.ok(f.active);
      assert.ok(f.py >= 700 * FIREFLY_TOP - 1e-6 && f.py <= 700, `y ${f.py}`);
      assert.ok(f.px >= 0 && f.px <= 1000, `x ${f.px}`);
    }
  }
  assert.ok(FIREFLY_TOP >= 0.55);
});

test('some leaves come to rest near the bottom and fade', () => {
  const drift = make(fakeCanvas(1280, 800));
  drift.setScene({ ...NOTHING, leaves: 1, wind: 0.2 });
  let rested = 0, fading = 0;
  for (let i = 0; i < 3000; i++) {
    drift.step(1 / 30);
    for (const f of drift._leaves.pool) {
      if (!f.active || !f.resting) continue;
      rested++;
      assert.ok(f.py > 800 * 0.88 && f.py < 800);
      if (f.fade < 1) fading++;
    }
  }
  assert.ok(rested > 0 && fading > 0);
  assert.equal(drift.counts.leaves, drift._leaves.pool.length, 'and new ones keep coming');
});

test('positions stay finite with odd time steps', () => {
  const canvas = fakeCanvas(1024, 640);
  const drift = make(canvas);
  drift.setScene({ snow: 1, leaves: 1, petals: 1, fireflies: 1, wind: 1, daylight: 0.3 });
  const steps = [0, -1, NaN, Infinity, 1e-9, 0.001, 1 / 60, 0.016, 0.1, 5, 1e6, undefined, '0.02', null];
  for (let i = 0; i < 6000; i++) {
    drift.step(steps[i % steps.length]);
    if (i === 2000) drift.setScene({ snow: 0.2, wind: 0 });
    if (i === 3000) drift.setReducedMotion(true);
    if (i === 4000) { drift.setReducedMotion(false); drift.setScene({ snow: 1, wind: 0.7 }); }
  }
  const all = everything(drift);
  assert.ok(all.length > 300);
  for (const f of all) {
    for (const key of ['x', 'y', 'px', 'py', 'fade', 'phase']) assert.ok(Number.isFinite(f[key]), `${key}: ${f[key]}`);
    assert.ok(f.fade >= 0 && f.fade <= 1);
    assert.ok(f.px > -200 && f.px < 1224 && f.py > -400 && f.py < 900, `${f.px}, ${f.py}`);
  }
  assert.equal(canvas.stats.bad, 0);
});

test('themes, resizing and a hidden window', () => {
  const canvas = fakeCanvas(900, 600);
  const drift = make(canvas, { theme: 'nope' });
  assert.equal(drift.theme, 'green');
  drift.setScene({ snow: 0.6, leaves: 0.5, petals: 0.5, fireflies: 0.5, wind: 0.3 });
  run(drift, 2);
  const made = canvas.stats.canvases;
  for (const name of THEME_NAMES) {
    drift.setTheme(name);
    assert.equal(drift.theme, name);
    run(drift, 0.5);
  }
  assert.ok(canvas.stats.canvases > made, 'the atlases are made again for a new theme');
  const settled = canvas.stats.canvases;
  drift.setTheme('unknown');
  drift.setTheme(drift.theme);
  drift.resize(); // same size: nothing to do
  run(drift, 2);
  assert.equal(canvas.stats.canvases, settled, 'and not otherwise');

  const before = flakes(drift).length;
  canvas.clientWidth = 1800;
  canvas.clientHeight = 300;
  drift.resize();
  assert.equal(drift.width, 1800);
  assert.equal(canvas.width, 1800);
  assert.ok(flakes(drift).length <= before, 'particles are carried over, not made up');
  for (const f of everything(drift)) assert.ok(f.x <= 1900 && f.y <= 340, `${f.x}, ${f.y}`);
  run(drift, 5);

  canvas.clientWidth = 0; // minimised
  drift.resize();
  assert.equal(drift.width, 0);
  const draws = canvas.stats.draws;
  run(drift, 2);
  assert.equal(canvas.stats.draws, draws);
  canvas.clientWidth = 640;
  canvas.clientHeight = 480;
  drift.resize();
  run(drift, 5);
  assert.ok(canvas.stats.draws > draws);
  assert.equal(canvas.stats.bad, 0);

  // A scene set while there is no window still applies when there is one.
  const hidden = fakeCanvas(0, 0);
  const later = make(hidden);
  later.setScene({ snow: 1 });
  later.step(1 / 60);
  hidden.clientWidth = 800;
  hidden.clientHeight = 600;
  later.resize();
  later.step(1 / 60);
  assert.ok(later.counts.snow > 300);
  assert.ok(flakes(later).every((f) => f.fade === 1));
});

test('start and stop follow the animation frames', () => {
  const frames = [];
  const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  globalThis.cancelAnimationFrame = () => { frames.length = 0; };
  try {
    const canvas = fakeCanvas();
    const drift = make(canvas);
    drift.setScene({ snow: 1 });
    drift.start();
    drift.start();
    assert.equal(drift.running, true);
    assert.equal(frames.length, 1);
    let now = 1000;
    for (let i = 0; i < 30; i++) frames.shift()(now += 16);
    assert.ok(canvas.stats.draws > 0);
    assert.ok(flakes(drift).some((f) => f.py !== f.y || f.y > 0));
    drift.stop();
    drift.stop();
    assert.equal(drift.running, false);
    assert.equal(frames.length, 0);
  } finally {
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.caf;
  }
});
