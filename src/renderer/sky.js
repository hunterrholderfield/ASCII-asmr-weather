/*
 * ASCII sky: the scene behind the rain. A sun or a moon on an arc, stars, drifting clouds and the odd
 * flock of birds, all made of printable-ASCII characters on a canvas that fills the window.
 *
 * How it works
 *  - The background is a stack of flat bands (night -> day, with a warm horizon at twilight). It is
 *    opaque and repainted every frame, so this canvas sits behind the transparent rain canvas.
 *  - Clouds are height fields on a character grid: each band of cloud has a flat base and a billowing
 *    top, and `cloud` decides how much of the band is filled. A layer is drawn glyph by glyph into its
 *    own canvas only when the cover or the light changes; a frame just copies the parts that hold
 *    cloud, shifted by the drift, so each layer moves as one piece.
 *  - The sun and moon are lists of cells around a centre. Each cell asks the cloud grids whether it is
 *    covered, so the disc shows between the clouds and never through them. They and the stars change
 *    slowly, so they share a canvas that is redrawn a few times a second.
 *  - As in rain.js, every glyph is pre-rendered into small atlases (columns = characters, rows =
 *    brightness), repainted only when the light changes by a visible step. A steady frame is fillRect
 *    for the bands and a handful of whole-pixel drawImage copies: no text, no shadows, no per-frame
 *    allocation. Drawing calls are what costs without a GPU, far more than pixels.
 *
 * Classic script exposing globalThis.AsciiSky; also require()-able in Node (no DOM access at load).
 * Uses the themes and limits of rain.js, so load rain.js first.
 */
(function (root) {
  'use strict';

  const Rain = root.AsciiRain || require('./rain.js');
  const THEMES = Rain.THEMES;
  const { clampDt, scaleFor, MAX_DPR, MAX_BACKING_PIXELS } = Rain.internals;

  const FONT_STACK = // the same stack as rain.js
    'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';
  const MIN_BACKING_PIXELS = 1.6e6;
  const RETRY_SECONDS = 300;
  const SLOW_FRAME = 0.04;

  const BANDS = 48; // flat bands are the same picture as a gradient here, and far cheaper (see rain.js)
  const HORIZON = 0.74; // share of the height; below it there is only haze, for the splashes and controls
  const ZENITH = 0.17; // the highest point of the arc
  const EASE_SECONDS = 2.5; // scene values glide to their targets
  const FADE_SECONDS = 1.6; // sun <-> moon swap
  const LIGHT_ROWS = 12; // brightness rows of the sun and light atlases; row 0 is the brightest
  const SHADES = 8; // cloud rows: 0 is the lit top, the last is the shaded base
  const STARS = 260;
  const MAX_BIRDS = 14;
  const SPOKES = 16;
  const GLYPHS_PER_FRAME = 320; // cloud glyphs drawn per frame while the clouds change
  const SUN_RADIUS = 68; // CSS px at the reference window
  const MOON_RADIUS = 60;

  // The day sky stays deep and low in luminance so that bright glyphs still read as a terminal.
  // day: zenith, haze: horizon by day, dusk: horizon glow at twilight, ember: the low sun.
  const SKIES = {
    green: { day: '#0a2c22', haze: '#174939', dusk: '#5f5222', ember: '#f0d67c' },
    blue: { day: '#0b2444', haze: '#193f6c', dusk: '#6b3c40', ember: '#ffc48a' },
    amber: { day: '#342008', haze: '#5c3a12', dusk: '#7c3010', ember: '#ff9448' },
    mono: { day: '#232529', haze: '#3b3e45', dusk: '#5a5048', ember: '#f3e2c4' },
  };

  // Far to near. size/speed are CSS px (per second) at the reference window. Far clouds sit low and
  // small near the horizon, near ones high and large. bands: [base, height] as shares of the height.
  // from: the top of the layer's strip of sky. The strips don't overlap, because glyphs of two sizes
  // on top of each other read as clutter, not as depth.
  const CLOUD_LAYERS = [
    { size: 9, speed: 2.4, alpha: 0.6, from: 0.455, bands: [[0.63, 0.075], [0.545, 0.09]] },
    { size: 12, speed: 4.6, alpha: 0.8, from: 0.22, bands: [[0.45, 0.12], [0.345, 0.13]] },
    { size: 15, speed: 8, alpha: 0.96, from: 0, bands: [[0.215, 0.19], [0.095, 0.16]] },
  ];
  // Density ramp, wispy edge to solid core. Round glyphs keep the clouds soft.
  const RAMP = [".`'", '.:-', ':~-', '~=+', '+*o', 'ooO', 'O00', '08&', '8@@'];

  const SUN_RINGS = ['@@#', '@#%', '00O', 'oo*']; // centre to rim
  const CORONA = ".:'`"; // the first two are the sun's halo
  const MOON_LIT = '@@@#';
  const MOON_MARE = 'ooO';
  const MOON_EDGE = 'oO*'; // along the terminator, where a cell is only partly lit
  const MOON_DARK = '.:';
  const STAR_GLYPHS = "......''``..++*";
  const BIRD_SMALL = 'v-^-';
  const BIRD_BIG = ['\\v/', '-v-', '^v^', '-v-']; // wings up, level, down, level
  const RAY_GLYPHS = '-\\|/'; // by direction, an eighth of a turn apart (y points down)

  // One character set for all the atlases: cells and sprites store atlas columns, not characters.
  const GLYPHS = [...new Set(
    [...RAMP, ...SUN_RINGS, CORONA, MOON_LIT, MOON_MARE, MOON_EDGE, MOON_DARK, STAR_GLYPHS, BIRD_SMALL, ...BIRD_BIG, RAY_GLYPHS]
      .join(''))].join('');
  const columns = (s) => Uint8Array.from(s, (c) => GLYPHS.indexOf(c));
  const RAMP_COLS = RAMP.map(columns);
  const RING_COLS = SUN_RINGS.map(columns), CORONA_COLS = columns(CORONA);
  const LIT_COLS = columns(MOON_LIT), MARE_COLS = columns(MOON_MARE), DARK_COLS = columns(MOON_DARK);
  const EDGE_COLS = columns(MOON_EDGE);
  const STAR_COLS = columns(STAR_GLYPHS), RAY_COLS = columns(RAY_GLYPHS);
  const BIRD_SMALL_COLS = columns(BIRD_SMALL), BIRD_BIG_COLS = BIRD_BIG.map(columns);

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smooth = (lo, hi, v) => {
    const t = clamp((v - lo) / (hi - lo), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const SETTLED = 0.002; // an eased value this close to its target is there
  const glide = (v, to, ease) => (Math.abs(to - v) < SETTLED ? to : v + (to - v) * ease);
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  // A repeatable generator: shapes are made again from the same seed when the window is resized, so
  // the clouds and the faces of the sun and moon stay what they were.
  function seeded(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const unit = (v, fallback) => {
    const n = v === null || v === '' ? NaN : Number(v);
    return Number.isNaN(n) ? fallback : clamp(n, 0, 1);
  };

  function rgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  const blend = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
  const css = (c) => `rgb(${c.map(Math.round).join(',')})`;
  const hex = (c) => '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');

  // ---- pure helpers ----------------------------------------------------------------------------

  // Where the sun or moon is for progress 0 (rising, left) .. 0.5 (highest) .. 1 (setting, right).
  function bodyX(progress, width) {
    return width * (0.07 + 0.86 * clamp(progress, 0, 1));
  }
  function bodyY(progress, height) {
    return height * (HORIZON - (HORIZON - ZENITH) * Math.sin(Math.PI * clamp(progress, 0, 1)));
  }
  // 0 high in the sky .. 1 on the horizon; squared so that most of the arc counts as high.
  function lowness(progress) {
    const low = 1 - Math.sin(Math.PI * clamp(progress, 0, 1));
    return low * low;
  }

  // Is the point (u, v) of the unit moon disc sunlit? u right, v down. Waxing moons are lit on the
  // right, waning ones on the left; the terminator is half an ellipse.
  function moonLit(u, v, phase) {
    return moonDepth(u, v, phase) > 0;
  }
  // How far inside the lit part the point is, in radii (negative: in the dark part or off the disc).
  function moonDepth(u, v, phase) {
    const edge = Math.sqrt(Math.max(0, 1 - v * v));
    if (Math.abs(u) > edge) return -1;
    const p = phase - Math.floor(phase);
    const k = Math.cos(2 * Math.PI * p) * edge;
    return p < 0.5 ? u - k : -k - u;
  }
  // The "seas": a few fixed darker patches that give the face of the moon some texture.
  const SEAS = [[-0.38, -0.3, 0.3], [0.08, -0.5, 0.2], [-0.05, 0.22, 0.24], [0.45, 0.12, 0.17]];
  function moonSea(u, v) {
    return SEAS.some(([x, y, r]) => (u - x) ** 2 + (v - y) ** 2 < r * r);
  }
  // Share of the disc that is lit: 0 new, 1 full.
  function moonLight(phase) {
    return (1 - Math.cos(2 * Math.PI * phase)) / 2;
  }

  // How much daylight reaches the scene under cloud and rain (drives the background and cloud tones).
  function skyLight(daylight, cloud = 0, rain = 0) {
    return clamp(daylight, 0, 1) * (1 - 0.34 * smooth(0.35, 1, cloud)) * (1 - 0.3 * clamp(rain, 0, 1));
  }
  // The warm horizon belongs to the half-light, and fades under cloud.
  function twilightFor(daylight, cloud = 0) {
    return smooth(0.04, 0.34, daylight) * (1 - smooth(0.5, 0.86, daylight)) * (1 - 0.75 * clamp(cloud, 0, 1));
  }
  // Colour of the sky at a share of the height (0 top, 1 bottom), as [r, g, b].
  function skyColor(themeName, light, twilight, at) {
    const theme = THEMES[themeName], sky = SKIES[themeName];
    const night = blend(rgb(theme.background), rgb(theme.mist), clamp((at - 0.5) / 0.5, 0, 1));
    const day = blend(rgb(sky.day), rgb(sky.haze), smooth(0.08, 0.8, at));
    const base = blend(night, day, clamp(light, 0, 1));
    const glow = Math.exp(-(((at - HORIZON - 0.02) / (at < HORIZON ? 0.2 : 0.3)) ** 2));
    return blend(base, rgb(sky.dusk), 0.8 * twilight * glow);
  }
  function backgroundFor(themeName, daylight) {
    const name = Object.hasOwn(THEMES, themeName) ? themeName : 'green';
    return hex(blend(rgb(THEMES[name].background), rgb(SKIES[name].day), unit(daylight, 0)));
  }

  // Share of a cloud band's columns that hold cloud, and how tall the clouds stand, for a cover 0..1.
  function columnShare(cover) {
    return 0.66 * Math.pow(cover, 1.15) + 0.34 * smooth(0.7, 1, cover);
  }
  function heightFor(cover) {
    return 0.62 + 0.4 * cover + 0.45 * smooth(0.72, 1, cover);
  }

  // Smooth noise around a ring of random values, so that a cloud layer wraps without a seam.
  function ringNoise(count, random) {
    return Float32Array.from({ length: Math.max(2, count) }, () => random());
  }
  function sampleRing(ring, at) {
    const n = ring.length;
    const i = Math.floor(at);
    const f = at - i;
    const a = ring[((i % n) + n) % n], b = ring[(((i + 1) % n) + n) % n];
    return a + (b - a) * f * f * (3 - 2 * f);
  }

  // Smooth 2D texture (wrapping sideways) with a little jitter, 0..255.
  function cloudGrain(cols, rows, random) {
    const across = Math.max(2, Math.round(cols / 11)), down = Math.max(2, Math.round(rows / 4.5));
    const rings = Array.from({ length: down + 1 }, () => ringNoise(across, random));
    return Uint8Array.from({ length: cols * rows }, (_, i) => {
      const y = ((i / cols) | 0) / rows * down, x = ((i % cols) / cols) * across;
      const j = Math.floor(y), f = y - j;
      const v = lerp(sampleRing(rings[j], x), sampleRing(rings[j + 1], x), f * f * (3 - 2 * f));
      return clamp(v * 0.8 + random() * 0.2, 0, 0.999) * 256;
    });
  }

  // A layer of cloud on a cols x rows character grid. bands: [{ base, height }] in rows; fringe: the
  // band keeps a soft lower edge even as part of an overcast deck.
  // Per band and column: `where` ranks the columns (the first to cloud over have the highest value),
  // `puff` is the billowing of the top. Cells are filled in by fillClouds().
  function makeCloudLayer(cols, rows, bands, random) {
    const layer = {
      cols, rows, cover: -1, filled: 0,
      density: new Uint8Array(cols * rows), // 0..255, for hiding what is behind
      glyph: new Uint8Array(cols * rows), // atlas column + 1; 0 = empty
      shade: new Uint8Array(cols * rows), // atlas row
      grain: cloudGrain(cols, rows, random), // texture: mostly smooth, with a little per-cell jitter
      top: new Uint16Array(cols).fill(rows), // first and one past the last filled row of each column
      end: new Uint16Array(cols),
      bands: bands.map(({ base, height, fringe = false }) => {
        const wide = Math.max(2, Math.round(cols / 58)), mid = wide * 3;
        const a = ringNoise(wide, random), b = ringNoise(mid, random), c = ringNoise(mid * 3, random);
        const raw = Float32Array.from({ length: cols }, (_, i) => {
          const t = i / cols;
          return sampleRing(a, t * wide) + 0.45 * sampleRing(b, t * mid) + 0.12 * sampleRing(c, t * mid * 3);
        });
        // Ranks instead of raw noise: a cover of x then fills exactly the share columnShare(x).
        const order = Array.from(raw.keys()).sort((i, j) => raw[i] - raw[j]);
        const where = new Float32Array(cols);
        order.forEach((col, rank) => { where[col] = rank / Math.max(1, cols - 1); });
        const big = Math.max(2, Math.round(cols / 11)), small = Math.max(2, Math.round(cols / 4.5));
        const p = ringNoise(big, random), q = ringNoise(small, random);
        // |2n - 1| has round humps and sharp creases, like the top of a cumulus.
        const puff = Float32Array.from({ length: cols }, (_, i) => {
          const t = i / cols;
          return 0.68 * Math.abs(2 * sampleRing(p, t * big) - 1) + 0.32 * Math.abs(2 * sampleRing(q, t * small) - 1);
        });
        return { base, height, fringe, where, puff };
      }),
    };
    return layer;
  }

  // Fills the layer's cells for a cover 0..1 and returns how many cells hold cloud.
  function fillClouds(layer, cover) {
    const { cols, rows, density, glyph, shade, grain, top, end } = layer;
    cover = clamp(cover, 0, 1);
    density.fill(0);
    glyph.fill(0);
    top.fill(rows);
    end.fill(0);
    layer.cover = cover;
    layer.filled = 0;
    if (cover < 0.02) return 0;
    const share = columnShare(cover);
    const soft = 0.1 + 0.3 * share; // how gradually a cloud rises from its ends, in rank
    const tall = heightFor(cover);
    // Towards overcast the separate clouds merge into one deck: a soft, mottled underside without
    // crests or bases.
    const deck = smooth(0.66, 1, cover);
    for (const band of layer.bands) {
      const base = Math.min(rows - 1, Math.floor(band.base));
      for (let c = 0; c < cols; c++) {
        let rise = (band.where[c] - (1 - share)) / soft;
        if (rise <= 0) continue;
        rise = rise >= 1 ? 1 : rise * (2 - rise); // rounded shoulders
        const height = band.height * tall * rise * lerp(0.24 + 0.76 * band.puff[c], 0.8 + 0.2 * band.puff[c], deck);
        const crest = base + 0.5 - height; // y of the top edge, in rows
        const first = Math.max(0, Math.round(crest));
        // Towards its ends a cloud lifts off its base, so that it ends in a point and not in a wall.
        const lift = (1 - rise) * (1 - rise) * Math.min(2.5, height * 0.5);
        for (let r = first; r <= base - Math.floor(lift); r++) {
          const i = r * cols + c;
          const below = r + 0.5 - crest; // rows of cloud above the cell's middle
          const above = base + 0.7 - lift - r;
          const g = grain[i] / 255;
          let d = Math.min(below / 2.2, above / 2.2, 1) * (0.45 + 0.55 * rise) * (0.78 + 0.44 * g);
          d = lerp(d > 1 ? 1 : d, (0.02 + 0.66 * g) * (band.fringe ? Math.min(1, 0.3 + above / 3) : 1), deck);
          const level = Math.round(d * 255);
          if (level <= density[i] || level < 12) continue;
          density[i] = level;
          const set = RAMP_COLS[Math.min(RAMP_COLS.length - 1, (d * RAMP_COLS.length) | 0)];
          glyph[i] = set[(grain[i] * 7) % set.length] + 1;
          // Lit from above: bright crest, shaded base.
          const depth = clamp((below - 0.5) / Math.max(1.5, height * 0.85), 0, 1);
          shade[i] = Math.min(SHADES - 1, (lerp(depth, 0.25 + 0.6 * (1 - g), deck) * SHADES + g * 0.9) | 0);
          if (r < top[c]) top[c] = r;
          if (r + 1 > end[c]) end[c] = r + 1;
        }
      }
    }
    for (let i = 0; i < glyph.length; i++) if (glyph[i]) layer.filled++;
    return layer.filled;
  }

  // Cells around the middle of a disc of the given radius (CSS px), out to `reach` radii.
  // Typed arrays, one entry per cell: offset from the centre, distance in radii, and what to draw.
  function makeDisc(radius, reach, cw, ch, random) {
    const halfCols = Math.ceil((radius * reach) / cw), halfRows = Math.ceil((radius * reach) / ch);
    const max = (2 * halfCols + 1) * (2 * halfRows + 1);
    const disc = {
      count: 0, dx: new Float32Array(max), dy: new Float32Array(max), far: new Float32Array(max),
      spoke: new Uint8Array(max), // nearest ray, or 255 between rays
      ray: new Uint8Array(max), pick: new Uint8Array(max), odd: new Uint8Array(max),
    };
    const turn = (2 * Math.PI) / SPOKES;
    for (let r = -halfRows; r <= halfRows; r++) {
      for (let c = -halfCols; c <= halfCols; c++) {
        const x = c * cw, y = r * ch;
        const far = Math.hypot(x, y) / radius;
        if (far > reach) continue;
        const i = disc.count++;
        disc.dx[i] = x;
        disc.dy[i] = y;
        disc.far[i] = far;
        disc.pick[i] = (random() * 256) | 0;
        const angle = Math.atan2(y, x);
        const s = ((Math.round(angle / turn) % SPOKES) + SPOKES) % SPOKES;
        disc.odd[i] = (r + c) & 1;
        // A ray is one cell wide: per row the nearest column, or per column the nearest row if it is flat.
        const sin = Math.sin(s * turn), cos = Math.cos(s * turn);
        const on = Math.abs(sin) > 0.3 ? Math.abs(x - (y * cos) / sin) <= cw / 2 : Math.abs(y - (x * sin) / cos) <= ch / 2;
        disc.spoke[i] = on ? s : 255;
        // Main rays are drawn with strokes along their direction, the ones in between with dots.
        disc.ray[i] = s % 2 ? CORONA_COLS[disc.pick[i] % 2] : RAY_COLS[(s / 2) % 4];
      }
    }
    return disc;
  }

  // ---- the sky ---------------------------------------------------------------------------------

  class AsciiSky {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this._random = options.random || Math.random;
      this._theme = Object.hasOwn(THEMES, options.theme) ? options.theme : 'green';
      this._reduced = !!options.reducedMotion;

      // Until the first setScene(): a clear night with a full moon.
      this._target = { daylight: 0, progress: 0.5, moonPhase: 0.5, cloud: 0, rain: 0, birds: 0 };
      this._scene = { ...this._target }; // eased towards the target
      this._isDay = false;
      this._shownDay = false; // which body is on screen; it swaps while faded out
      this._bodyFade = 1;
      this._sceneSet = false;

      this.width = 0; // CSS px; 0 while the canvas has no area
      this.height = 0;
      this._ratio = 1;
      this._maxPixels = MAX_BACKING_PIXELS;
      this._slowFor = 0;
      this._smoothFor = 0;
      this._retryAfter = RETRY_SECONDS;
      this._scale = 0;
      this._time = 0; // drives shimmer, twinkle and wing beats; stands still with reduced motion
      this._stamp = 0; // changes when everything pre-rendered is out of date (size, theme, lost context)

      this._bands = new Array(BANDS).fill('');
      this._bandKey = -1;
      this._rowStyle = new Array(LIGHT_ROWS).fill('');
      this._rowAlpha = new Float32Array(LIGHT_ROWS);
      const atlas = () => ({ canvas: null, key: -1, sw: 0, sh: 0, ox: 0, oy: 0 });
      this._light = atlas(); // moon, stars, birds
      this._sunAtlas = atlas();
      this._cloudKey = -1;
      this._cw = 1; // cell of the sun, moon, stars and birds, CSS px
      this._ch = 1;
      this._sun = null;
      this._moon = null;
      this._spokes = new Float32Array(SPOKES);
      // Stars and the sun or moon: pre-rendered a few times a second, drawn as one image.
      this._heavens = { canvas: null, ctx: null, age: Infinity, stars: false, body: false, x: 0, y: 0, half: 0 };
      this._seed = (this._random() * 0x7fffffff) | 0;
      this._clouds = CLOUD_LAYERS.map((spec) => ({
        spec, seed: (this._random() * 0x7fffffff) | 0, grid: null, atlas: atlas(), canvas: null, ctx: null,
        stamp: -1, // of the last complete drawing: a new size or theme needs all of it at once
        stale: false, // the light has changed: draw it again, a part per frame
        cursor: 0, stride: 1, todo: 0, // columns still to draw, and the order they are taken in
        cw: 1, ch: 1, cwPx: 1, chPx: 1, top: 0, period: 1, offset: this._random(),
        runs: new Int32Array(0), runCount: 0,
      }));
      this._nextLayer = 0;
      // Places are shares of the sky, so that the stars stay put when the window is resized.
      this._stars = Array.from({ length: STARS }, () => {
        const rnd = this._random;
        const bright = rnd() * rnd();
        return {
          x: rnd(), y: Math.pow(rnd(), 1.25), rate: 0.25 + rnd() * 0.9, phase: rnd() * 6.283,
          row: 2 + (((1 - bright) * 6) | 0), sway: 1 + rnd() * 2.5,
          col: STAR_COLS[bright > 0.5 ? 12 + ((rnd() * 3) | 0) : (rnd() * 12) | 0],
        };
      });
      this._birds = Array.from({ length: MAX_BIRDS }, () => ({
        active: false, big: false, x: 0, y: 0, vx: 0, beat: 0, rate: 0, bob: 0,
      }));
      this._flockIn = 3 + this._random() * 5;

      this._raf = 0;
      this._running = false;
      this._last = 0;
      this._frame = (now) => {
        if (!this._running) return;
        this._raf = root.requestAnimationFrame(this._frame);
        const dt = this._last ? (now - this._last) / 1000 : 0;
        this._last = now;
        this.step(dt);
        this._watchPace(dt);
      };
      // A graphics reset hands back blank canvases; everything pre-rendered has to be made again.
      canvas.addEventListener?.('contextrestored', () => {
        this._stamp++;
        this._draw();
      });
      this.resize();
    }

    get running() { return this._running; }
    get theme() { return this._theme; }
    get reducedMotion() { return this._reduced; }
    // The base colour of the sky as drawn now ('#rrggbb'), dimmed by cloud and rain.
    get background() {
      const s = this._scene;
      return backgroundFor(this._theme, skyLight(s.daylight, s.cloud, s.rain));
    }

    start() {
      if (this._running) return;
      this._running = true;
      this._last = 0;
      this._raf = root.requestAnimationFrame(this._frame);
    }

    stop() {
      if (!this._running) return;
      this._running = false;
      root.cancelAnimationFrame(this._raf);
    }

    // Same policy as rain.js: after two slow seconds lower the backing resolution a notch, and try
    // full resolution again after a long smooth stretch.
    _watchPace(dt) {
      if (dt > 0.25) return;
      this._slowFor = dt > SLOW_FRAME ? this._slowFor + dt : Math.max(0, this._slowFor - dt * 2);
      this._smoothFor = dt > SLOW_FRAME ? 0 : this._smoothFor + dt;
      if (this._maxPixels < MAX_BACKING_PIXELS && this._smoothFor > this._retryAfter) {
        this._smoothFor = 0;
        this._retryAfter *= 2;
        this._maxPixels = MAX_BACKING_PIXELS;
        this.resize();
        return;
      }
      const pixels = this.canvas.width * this.canvas.height;
      if (this._slowFor < 2 || pixels <= MIN_BACKING_PIXELS) return;
      this._slowFor = 0;
      this._maxPixels = Math.max(MIN_BACKING_PIXELS, pixels * 0.6);
      this.resize();
    }

    // Missing or unusable fields keep their value. The first scene applies at once, later ones ease in.
    setScene(scene) {
      const next = scene || {};
      const t = this._target;
      for (const key of Object.keys(t)) t[key] = unit(next[key], t[key]);
      if (next.isDay !== undefined && next.isDay !== null) this._isDay = !!next.isDay;
      if (this._sceneSet) return;
      this._sceneSet = true;
      Object.assign(this._scene, t);
      this._shownDay = this._isDay;
      this._bodyFade = 1;
      this._heavens.age = Infinity;
      this._draw();
    }

    setTheme(name) {
      if (!Object.hasOwn(THEMES, name) || name === this._theme) return;
      this._theme = name;
      this._stamp++;
      this._draw();
    }

    setReducedMotion(on) {
      this._reduced = !!on;
      if (this._reduced) for (const b of this._birds) b.active = false;
    }

    resize() {
      const w = Math.max(0, Math.floor(this.canvas.clientWidth || 0));
      const h = Math.max(0, Math.floor(this.canvas.clientHeight || 0));
      if (!w || !h) {
        this.width = this.height = 0;
        return;
      }
      const dpr = root.devicePixelRatio > 0 ? root.devicePixelRatio : 1;
      const ratio = Math.min(dpr, MAX_DPR, Math.sqrt(this._maxPixels / (w * h)));
      const bw = Math.max(1, Math.round(w * ratio));
      const bh = Math.max(1, Math.round(h * ratio));
      if (w === this.width && h === this.height && ratio === this._ratio &&
          this.canvas.width === bw && this.canvas.height === bh) return;

      const kx = this.width ? w / this.width : 1, ky = this.height ? h / this.height : 1;
      this.canvas.width = bw;
      this.canvas.height = bh;
      this.width = w;
      this.height = h;
      this._ratio = ratio;
      this._scale = scaleFor(w, h);
      this._layout();
      for (const b of this._birds) { b.x *= kx; b.y *= ky; }
      this._draw(); // setting canvas.width cleared it; repaint now so that resizing doesn't flicker
    }

    step(dtSeconds) {
      const dt = clampDt(dtSeconds);
      if (!this.width) return;
      if (dt) this._advance(dt);
      this._draw();
    }

    // ---- setup -------------------------------------------------------------------------------

    // Makes or resizes a helper canvas (resizing also clears it).
    _canvas(old, w, h) {
      const c = old || (this.canvas.ownerDocument || root.document).createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    }

    // Grids, cell lists and helper canvases for the current window size. Cloud offsets are shares of
    // a layer's width and the shapes come from fixed seeds, so clouds keep their place and (as far as
    // the new grid allows) their shape across a resize.
    _layout() {
      const ratio = this._ratio;
      this._stamp++;
      const px = 12 * this._scale;
      this._cw = px * 0.6;
      this._ch = px;
      this._sun = makeDisc(SUN_RADIUS * this._scale, 3, this._cw, this._ch, seeded(this._seed));
      this._moon = makeDisc(MOON_RADIUS * this._scale, 1.75, this._cw, this._ch, seeded(this._seed + 1));
      const sky = this._heavens;
      sky.canvas = this._canvas(sky.canvas, this.canvas.width, Math.ceil(this.height * (HORIZON + 0.02) * ratio));
      sky.ctx = sky.canvas.getContext('2d');
      for (const layer of this._clouds) {
        const { size, from, bands } = layer.spec;
        // Cells are whole device pixels, so a layer can be drawn without resampling.
        layer.cwPx = Math.max(2, Math.round(size * this._scale * 0.6 * ratio));
        layer.chPx = Math.max(2, Math.round(size * this._scale * 1.02 * ratio));
        layer.cw = layer.cwPx / ratio;
        layer.ch = layer.chPx / ratio;
        layer.top = Math.round(from * this.height * ratio) / ratio;
        const cols = Math.ceil(this.width / layer.cw) + 1; // one cell wider than the window
        const lowest = Math.max(...bands.map(([base]) => base)) * this.height - layer.top;
        const rows = Math.ceil(lowest / layer.ch) + 1;
        layer.period = cols * layer.cw;
        layer.grid = makeCloudLayer(cols, rows, bands.map(([base, height], i) => ({
          base: (base * this.height - layer.top) / layer.ch, height: (height * this.height) / layer.ch,
          fringe: layer === this._clouds[0] && i === 0, // the lowest cloud of all thins out towards the haze
        })), seeded(layer.seed));
        layer.canvas = this._canvas(layer.canvas, cols * layer.cwPx, rows * layer.chPx);
        layer.ctx = layer.canvas.getContext('2d');
        layer.runs = new Int32Array(cols * 2 + 4);
        layer.cursor = 0;
        layer.stride = Math.max(1, Math.round(cols * 0.618));
        while (gcd(layer.stride, cols) > 1) layer.stride++; // so that every column gets its turn
      }
    }

    // Paints the rows of an atlas from _rowStyle/_rowAlpha. The canvas is reused: no garbage piles up
    // while the light changes.
    _paint(atlas, key, px, rows, weight) {
      atlas.key = key;
      const size = px * this._ratio;
      const sw = Math.ceil(size * 0.62) + 2, sh = Math.ceil(size * 1.2) + 2;
      atlas.canvas = this._canvas(atlas.canvas, sw * GLYPHS.length, sh * rows);
      const g = atlas.canvas.getContext('2d');
      g.font = `${weight} ${size}px ${FONT_STACK}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (let row = 0; row < rows; row++) {
        g.fillStyle = this._rowStyle[row];
        g.globalAlpha = this._rowAlpha[row];
        for (let i = 0; i < GLYPHS.length; i++) g.fillText(GLYPHS[i], (i + 0.5) * sw, (row + 0.5) * sh);
      }
      atlas.sw = sw;
      atlas.sh = sh;
      atlas.ox = sw / 2;
      atlas.oy = sh / 2;
    }

    // Brings bands and atlases up to date with the light. Everything is keyed by quantised values,
    // so a steady scene repaints nothing and a changing one repaints a few times a second at most.
    _tone(light, twilight, heavy, low) {
      const theme = THEMES[this._theme], sky = SKIES[this._theme];
      const stamp = this._stamp * 1e6;

      const bandKey = stamp + Math.round(light * 96) * 100 + Math.round(twilight * 48);
      if (bandKey !== this._bandKey) {
        this._bandKey = bandKey;
        for (let i = 0; i < BANDS; i++) {
          this._bands[i] = css(skyColor(this._theme, light, twilight, (i + 0.5) / BANDS));
        }
      }

      const head = rgb(theme.head), body = rgb(theme.body), tail = rgb(theme.tail);
      if (this._light.key !== stamp) {
        for (let row = 0; row < LIGHT_ROWS; row++) {
          const t = row / (LIGHT_ROWS - 1);
          this._rowStyle[row] = css(t < 0.45 ? blend(head, body, t / 0.45) : blend(body, tail, (t - 0.45) / 0.55));
          this._rowAlpha[row] = 0.1 + 0.9 * (1 - t) ** 1.3;
        }
        this._paint(this._light, stamp, 12 * this._scale, LIGHT_ROWS, 500);
        this._heavens.age = Infinity;
      }

      const warm = Math.round(low * 8);
      if (this._sunAtlas.key !== stamp + warm) {
        const ember = rgb(sky.ember);
        const core = blend(head, ember, 0.2 + 0.7 * (warm / 8));
        const mid = blend(body, ember, 0.25 + 0.45 * (warm / 8));
        const edge = blend(tail, ember, 0.2 * (warm / 8));
        for (let row = 0; row < LIGHT_ROWS; row++) {
          const t = row / (LIGHT_ROWS - 1);
          this._rowStyle[row] = css(t < 0.4 ? blend(core, mid, t / 0.4) : blend(mid, edge, (t - 0.4) / 0.6));
          this._rowAlpha[row] = 0.12 + 0.88 * (1 - t) ** 1.15;
        }
        this._paint(this._sunAtlas, stamp + warm, 12 * this._scale, LIGHT_ROWS, 600);
        this._heavens.age = Infinity;
      }

      const lit24 = Math.round(light * 24), heavy8 = Math.round(heavy * 8);
      const cloudKey = stamp + lit24 * 100 + heavy8;
      if (this._cloudKey !== cloudKey) {
        this._cloudKey = cloudKey;
        const back = rgb(theme.background);
        const l = lit24 / 24, hv = heavy8 / 8;
        // By day the tops catch the light; at night clouds are dim shapes against the stars.
        let lit = blend(blend(tail, body, 0.3), blend(body, head, 0.72), l);
        const dark = blend(blend(back, tail, 0.5), blend(tail, body, 0.42), l);
        lit = blend(lit, dark, 0.6 * hv);
        const strength = lerp(0.62, 1, l) * (1 - 0.3 * hv);
        for (const layer of this._clouds) {
          const { size, alpha } = layer.spec;
          for (let row = 0; row < SHADES; row++) {
            const t = row / (SHADES - 1);
            this._rowStyle[row] = css(blend(lit, dark, t));
            this._rowAlpha[row] = alpha * strength * (1 - 0.3 * t);
          }
          this._paint(layer.atlas, cloudKey, size * this._scale, SHADES, size >= 15 ? 500 : 400);
          layer.stale = true;
        }
      }
    }

    // Fills a layer's grid for the cover and notes where the cloud is, as runs of columns:
    // [first column, one past the last, first row, one past the last]. Only those rectangles are
    // copied to the screen.
    _fillLayer(layer, cover) {
      const { grid, runs } = layer;
      const { cols, top, end } = grid;
      fillClouds(grid, cover);
      let n = 0, open = false;
      for (let c = 0; c < cols; c++) {
        if (top[c] >= end[c]) { open = open && c - runs[n - 3] < 3; continue; } // small gaps stay in the run
        if (!open) {
          open = true;
          runs[n] = c;
          runs[n + 2] = top[c];
          runs[n + 3] = end[c];
          n += 4;
        }
        runs[n - 3] = c + 1;
        if (top[c] < runs[n - 2]) runs[n - 2] = top[c];
        if (end[c] > runs[n - 1]) runs[n - 1] = end[c];
      }
      layer.runCount = n / 4;
      layer.todo = cols;
    }

    // Draws columns of the grid into the layer's own canvas until the budget of glyphs is used up,
    // and returns what is left of it. This is the only place where cloud glyphs are drawn one by one.
    // Columns are taken in a scattered order, so that a change of cover or light that takes a few
    // frames to draw dissolves in instead of sweeping across.
    _paintLayer(layer, budget) {
      const { grid, ctx: g, cwPx, chPx } = layer;
      const { cols, glyph, shade, top, end } = grid;
      const { sw, sh, canvas } = layer.atlas;
      // Glyphs are cut to their cell, so a column can be redrawn without touching its neighbours.
      const w = Math.min(sw, cwPx), h = Math.min(sh, chPx);
      const mx = (sw - w) >> 1, my = (sh - h) >> 1, ox = (cwPx - w) >> 1, oy = (chPx - h) >> 1;
      while (layer.todo > 0 && budget > 0) {
        const c = layer.cursor;
        layer.cursor = (c + layer.stride) % cols;
        layer.todo--;
        budget--;
        g.clearRect(c * cwPx, 0, cwPx, layer.canvas.height);
        for (let r = top[c]; r < end[c]; r++) {
          const i = r * cols + c;
          if (!glyph[i]) continue;
          g.drawImage(canvas, (glyph[i] - 1) * sw + mx, shade[i] * sh + my, w, h, c * cwPx + ox, r * chPx + oy, w, h);
          budget--;
        }
      }
      return budget;
    }

    // ---- simulation --------------------------------------------------------------------------

    _advance(dt) {
      const s = this._scene, t = this._target;
      const ease = 1 - Math.exp(-dt / EASE_SECONDS);
      s.daylight = glide(s.daylight, t.daylight, ease);
      s.cloud = glide(s.cloud, t.cloud, ease);
      s.rain = glide(s.rain, t.rain, ease);
      s.birds = glide(s.birds, t.birds, ease);
      // The phase is a circle: go the short way round.
      const turn = ((t.moonPhase - s.moonPhase + 1.5) % 1) - 0.5;
      s.moonPhase = Math.abs(turn) < SETTLED ? t.moonPhase : (s.moonPhase + turn * ease + 1) % 1;

      // The sun and moon never slide across the sky: for a swap or a jump they fade out, move, fade in.
      if (this._isDay !== this._shownDay || Math.abs(t.progress - s.progress) > 0.2) {
        this._bodyFade -= dt / FADE_SECONDS;
        if (this._bodyFade <= 0) {
          this._bodyFade = 0;
          this._shownDay = this._isDay;
          s.progress = t.progress;
        }
      } else {
        this._bodyFade = Math.min(1, this._bodyFade + dt / FADE_SECONDS);
        s.progress = glide(s.progress, t.progress, ease);
      }

      const drift = this._reduced ? 0.08 : 1;
      if (!this._reduced) this._time += dt;
      this._heavens.age += dt;
      for (const layer of this._clouds) {
        // offset is a share of the layer's width
        layer.offset = (layer.offset + (layer.spec.speed * this._scale * drift * dt) / layer.period) % 1;
      }

      if (this._reduced) return;
      if (t.birds > 0.02) {
        this._flockIn -= dt;
        if (this._flockIn <= 0) {
          this._flockIn = lerp(42, 11, t.birds) * (0.6 + 0.8 * this._random());
          this._spawnFlock();
        }
      }
      const margin = 240 * this._scale;
      for (let i = 0; i < MAX_BIRDS; i++) {
        const b = this._birds[i];
        if (!b.active) continue;
        b.x += b.vx * dt;
        b.beat += b.rate * dt;
        b.bob += dt * 1.3;
        if (b.x < -margin || b.x > this.width + margin) b.active = false;
      }
    }

    // A small flock in a loose V, entering from either side.
    _spawnFlock() {
      const rnd = this._random;
      const k = this._scale;
      const dir = rnd() < 0.5 ? 1 : -1;
      const count = 2 + ((rnd() * 5) | 0);
      const big = rnd() < 0.55;
      const speed = (big ? 46 : 34) * k * (0.85 + rnd() * 0.3);
      const y = this.height * (0.13 + rnd() * 0.3);
      const gap = (big ? 30 : 20) * k;
      let placed = 0;
      for (let i = 0; i < MAX_BIRDS && placed < count; i++) {
        const b = this._birds[i];
        if (b.active) continue;
        const rank = (placed + 1) >> 1, side = placed % 2 ? 1 : -1;
        b.active = true;
        b.big = big;
        b.x = (dir > 0 ? -gap : this.width + gap) - dir * (rank + rnd() * 0.7) * gap;
        b.y = y + side * rank * gap * (0.38 + rnd() * 0.2);
        b.vx = dir * speed;
        b.beat = rnd() * 4;
        b.rate = 4.4 + rnd() * 1.4; // wing shapes per second
        b.bob = rnd() * 6.283;
        placed++;
      }
    }

    // How thick the cloud is over a point (CSS px), 0..1.
    _cloudAt(x, y) {
      let most = 0;
      for (let l = 0; l < this._clouds.length; l++) {
        const layer = this._clouds[l], grid = layer.grid;
        const r = Math.floor((y - layer.top) / layer.ch);
        if (r < 0 || r >= grid.rows) continue;
        let cx = x - layer.offset * layer.period;
        if (cx < 0) cx += layer.period;
        const d = grid.density[r * grid.cols + Math.min(grid.cols - 1, (cx / layer.cw) | 0)] * layer.spec.alpha;
        if (d > most) most = d;
      }
      return most / 255;
    }

    // ---- drawing -----------------------------------------------------------------------------

    _draw() {
      if (!this.width) return;
      const ctx = this.ctx, s = this._scene, t = this._target;
      const bw = this.canvas.width, bh = this.canvas.height;
      const light = skyLight(s.daylight, s.cloud, s.rain);
      const heavy = Math.max(s.rain, 0.7 * smooth(0.55, 1, s.cloud));
      const low = lowness(s.progress);
      this._tone(light, twilightFor(s.daylight, s.cloud), heavy, this._shownDay ? low : 0);

      ctx.globalAlpha = 1;
      for (let i = 0; i < BANDS; i++) {
        const y0 = Math.floor((i * bh) / BANDS);
        ctx.fillStyle = this._bands[i];
        ctx.fillRect(0, y0, bw, Math.floor(((i + 1) * bh) / BANDS) - y0);
      }

      // Clouds are drawn again when the cover or the light has changed by a visible step: a few
      // hundred glyphs per frame, so that frames stay even while the weather changes.
      let budget = GLYPHS_PER_FRAME;
      this._nextLayer = (this._nextLayer + 1) % this._clouds.length;
      for (let i = 0; i < this._clouds.length; i++) {
        const layer = this._clouds[(this._nextLayer + i) % this._clouds.length];
        const moved = Math.abs(layer.grid.cover - s.cloud);
        if (layer.stamp !== this._stamp) {
          layer.stamp = this._stamp;
          layer.stale = false;
          this._fillLayer(layer, s.cloud);
          this._paintLayer(layer, Infinity);
        } else if (moved >= 1 / 64 || (moved > 0 && s.cloud === t.cloud)) {
          this._fillLayer(layer, s.cloud);
          this._heavens.age = Infinity; // what the clouds hide has changed
        } else if (layer.stale) {
          layer.todo = layer.grid.cols;
        }
        layer.stale = false;
        if (layer.todo) budget = this._paintLayer(layer, budget);
      }

      // Cloud and rain take the sun or moon away as a whole, on top of what each cloud hides.
      const night = clamp(1 - s.daylight * 2.4, 0, 1);
      const veil = this._bodyFade * (1 - 0.86 * smooth(0.62, 1, s.cloud)) * (1 - 0.8 * s.rain) *
        (this._shownDay ? 1 : 0.35 + 0.65 * night);
      const starlight = night * night * (1 - 0.6 * s.rain) * (1 - smooth(0.55, 0.95, s.cloud));
      const sky = this._heavens;
      const busy = this._bodyFade < 1 || s.daylight !== t.daylight || s.cloud !== t.cloud || s.rain !== t.rain;
      if (sky.age >= (busy ? 0.04 : 0.2)) this._renderHeavens(starlight, veil, low);
      if (sky.stars) {
        ctx.drawImage(sky.canvas, 0, 0);
      } else if (sky.body) { // by day only the patch around the sun is copied
        const x = Math.max(0, sky.x - sky.half), y = Math.max(0, sky.y - sky.half);
        const w = Math.min(sky.canvas.width, sky.x + sky.half) - x, h = Math.min(sky.canvas.height, sky.y + sky.half) - y;
        if (w > 0 && h > 0) ctx.drawImage(sky.canvas, x, y, w, h, x, y, w, h);
      }

      for (let l = 0; l < this._clouds.length; l++) {
        if (l === 2) this._drawBirds();
        this._drawClouds(this._clouds[l]);
      }
      ctx.globalAlpha = 1;
    }

    // Stars and the sun or moon change slowly, so they are drawn into their own canvas a few times a
    // second (every frame while the scene is changing) instead of glyph by glyph in every frame.
    _renderHeavens(starlight, veil, low) {
      const sky = this._heavens, g = sky.ctx, s = this._scene;
      g.globalAlpha = 1;
      g.clearRect(0, 0, sky.canvas.width, sky.canvas.height);
      sky.age = 0;
      sky.stars = starlight > 0.02;
      sky.body = veil > 0.02;
      const cx = bodyX(s.progress, this.width), cy = bodyY(s.progress, this.height);
      if (sky.stars) this._drawStars(g, starlight, cx, cy);
      if (!sky.body) return;
      const reach = this._shownDay ? SUN_RADIUS * 3 : MOON_RADIUS * 1.75;
      sky.x = Math.round(cx * this._ratio);
      sky.y = Math.round(cy * this._ratio);
      sky.half = Math.ceil((reach * this._scale + this._cw) * this._ratio) + 2;
      if (this._shownDay) this._drawSun(g, cx, cy, veil, low);
      else this._drawMoon(g, cx, cy, veil, s.moonPhase);
    }

    _drawStars(g, alpha, moonX, moonY) {
      const ratio = this._ratio;
      const { sw, sh, ox, oy, canvas } = this._light;
      const sky = this.height * (HORIZON - 0.03);
      const clear = this._shownDay ? 0 : (MOON_RADIUS * 1.12 * this._scale) ** 2 * this._bodyFade; // none on the moon
      for (let i = 0; i < STARS; i++) {
        const star = this._stars[i];
        const x = star.x * this.width, y = star.y * sky;
        const dx = x - moonX, dy = y - moonY;
        if (dx * dx + dy * dy < clear) continue;
        const cover = this._cloudAt(x, y);
        if (cover > 0.3) continue;
        let row = (star.row + star.sway * (0.5 + 0.5 * Math.sin(this._time * star.rate + star.phase))) | 0;
        if (row >= LIGHT_ROWS) row = LIGHT_ROWS - 1;
        // Stars thin out towards the horizon haze.
        g.globalAlpha = alpha * (1 - cover * 3) * (1 - 0.75 * star.y * star.y);
        g.drawImage(canvas, star.col * sw, row * sh, sw, sh, Math.round(x * ratio - ox), Math.round(y * ratio - oy), sw, sh);
      }
    }

    // Alpha of a cell of the sun or moon: hidden by cloud, and sinking into the haze at the horizon.
    _cellAlpha(x, y) {
      const sink = (this.height * (HORIZON + 0.015) - y) / (this.height * 0.07);
      if (sink <= 0) return 0;
      // Any cloud glyph that reaches into the cell hides it: glyphs on top of each other are clutter.
      const w = this._cw * 0.5, h = this._ch * 0.45;
      if (this._cloudAt(x, y) || this._cloudAt(x - w, y - h) || this._cloudAt(x + w, y - h) ||
          this._cloudAt(x - w, y + h) || this._cloudAt(x + w, y + h)) return 0;
      return sink < 1 ? sink : 1;
    }

    _drawSun(g, cx, cy, alpha, low) {
      const ratio = this._ratio, disc = this._sun;
      const { sw, sh, ox, oy, canvas } = this._sunAtlas;
      const size = 1 + 0.2 * low; // the low sun looks larger
      const reach = lerp(1, 0.72, low); // and its rays are shorter in the haze
      for (let s = 0; s < SPOKES; s++) {
        const shimmer = 0.5 * Math.sin(this._time * 0.33 + s * 2.4) + 0.25 * Math.sin(this._time * 0.71 + s * 5.1);
        this._spokes[s] = (s % 2 ? 1.75 : 2.45) * reach + (s % 2 ? 0.3 : 0.5) * shimmer;
      }
      const breathe = 0.5 + 0.5 * Math.sin(this._time * 0.5);
      for (let i = 0; i < disc.count; i++) {
        const q = disc.far[i] / size;
        let col, row;
        if (q < 1.02) { // rings of ever lighter glyphs make a ball rather than a plate
          const ring = q < 0.5 ? 0 : q < 0.72 ? 1 : q < 0.88 ? 2 : 3;
          const set = RING_COLS[ring];
          col = set[disc.pick[i] % set.length];
          row = ring;
        } else {
          const spoke = disc.spoke[i];
          const end = spoke === 255 ? 0 : this._spokes[spoke];
          if (q > 1.2 && q < end) {
            col = disc.ray[i];
            row = 3 + (((q - 1.2) / (end - 1.2)) * (LIGHT_ROWS - 3.5)) | 0;
          } else if (q < 1.24) { // a glow around the rim that breathes
            col = CORONA_COLS[1];
            row = 5;
          } else if (q < 1.5 + 0.14 * breathe && disc.odd[i]) {
            col = CORONA_COLS[0];
            row = 7 + (((q - 1.24) / 0.4) * 3) | 0;
          } else continue;
        }
        const x = cx + disc.dx[i], y = cy + disc.dy[i];
        const a = this._cellAlpha(x, y) * alpha;
        if (a < 0.02) continue;
        // Behind thin cloud or haze the disc is a soft glow rather than a hard shape.
        if (alpha < 0.6 && row < 4) row += 2;
        g.globalAlpha = a;
        g.drawImage(canvas, col * sw, (row < LIGHT_ROWS ? row : LIGHT_ROWS - 1) * sh, sw, sh,
          x * ratio - ox, y * ratio - oy, sw, sh);
      }
    }

    _drawMoon(g, cx, cy, alpha, phase) {
      const ratio = this._ratio, disc = this._moon;
      const { sw, sh, ox, oy, canvas } = this._light;
      const radius = MOON_RADIUS * this._scale;
      const half = (this._cw / radius) * 0.5; // half a cell, in radii
      const glow = moonLight(phase);
      for (let i = 0; i < disc.count; i++) {
        const q = disc.far[i];
        let col, row;
        if (q < 0.985) { // a cell right on the edge would stick out as a nub
          const u = disc.dx[i] / radius, v = disc.dy[i] / radius;
          const depth = moonDepth(u, v, phase);
          if (depth > half) {
            const mare = moonSea(u, v);
            col = mare ? MARE_COLS[disc.pick[i] % MARE_COLS.length] : LIT_COLS[disc.pick[i] % LIT_COLS.length];
            row = (mare ? 4 : 0) + (q > 0.8 ? 2 : q > 0.55 ? 1 : 0);
          } else if (depth > -half) {
            col = EDGE_COLS[disc.pick[i] % EDGE_COLS.length];
            row = 3;
          } else {
            col = DARK_COLS[disc.odd[i]]; // earthshine: the dark part is faint, not missing
            row = LIGHT_ROWS - 3;
          }
        } else {
          if (glow < 0.15 || q < 1.05 || (disc.pick[i] & 3) === 0 || q > 1.2 + 0.5 * glow) continue;
          col = CORONA_COLS[disc.pick[i] % CORONA_COLS.length];
          row = 7 + (((q - 1) / 0.7) * 5) | 0;
        }
        const x = cx + disc.dx[i], y = cy + disc.dy[i];
        const a = this._cellAlpha(x, y) * alpha;
        if (a < 0.02) continue;
        g.globalAlpha = a;
        g.drawImage(canvas, col * sw, (row < LIGHT_ROWS ? row : LIGHT_ROWS - 1) * sh, sw, sh,
          x * ratio - ox, y * ratio - oy, sw, sh);
      }
    }

    // Copies the layer's runs of cloud to the screen, shifted by the drift and wrapped around.
    _drawClouds(layer) {
      if (!layer.runCount) return;
      const ctx = this.ctx, bw = this.canvas.width;
      const { cwPx, chPx, runs, canvas } = layer;
      const period = canvas.width;
      // Whole pixels: a copy is far cheaper than a resampled one, and the glyphs stay crisp.
      const shift = Math.round(layer.offset * period) % period;
      const top = Math.round(layer.top * this._ratio);
      ctx.globalAlpha = 1;
      for (let i = 0; i < layer.runCount * 4; i += 4) {
        const sx = runs[i] * cwPx, w = runs[i + 1] * cwPx - sx;
        const sy = runs[i + 2] * chPx, h = runs[i + 3] * chPx - sy;
        let dx = sx + shift;
        if (dx >= period) dx -= period;
        const fits = Math.min(w, period - dx); // the rest wraps round to the left edge
        if (dx < bw) ctx.drawImage(canvas, sx, sy, fits, h, dx, top + sy, fits, h);
        if (fits < w) ctx.drawImage(canvas, sx + fits, sy, w - fits, h, 0, top + sy, w - fits, h);
      }
    }

    _drawBirds() {
      const ctx = this.ctx, ratio = this._ratio;
      const { sw, sh, ox, oy, canvas } = this._light;
      const step = Math.round(this._cw * ratio);
      for (let i = 0; i < MAX_BIRDS; i++) {
        const b = this._birds[i];
        if (!b.active) continue;
        const frame = (b.beat | 0) & 3;
        const x = Math.round(b.x * ratio - ox);
        const y = Math.round((b.y + Math.sin(b.bob) * 3 * this._scale) * ratio - oy);
        if (x < -3 * sw || x > this.canvas.width + 3 * sw) continue;
        // Birds fly behind the clouds, not through their glyphs.
        const reach = b.big ? this._cw * 1.5 : this._cw * 0.5;
        if (this._cloudAt(b.x - reach, b.y) || this._cloudAt(b.x, b.y) || this._cloudAt(b.x + reach, b.y)) continue;
        if (b.big) {
          const shape = BIRD_BIG_COLS[frame];
          ctx.globalAlpha = 0.9;
          ctx.drawImage(canvas, shape[0] * sw, 2 * sh, sw, sh, x - step, y, sw, sh);
          ctx.drawImage(canvas, shape[1] * sw, 2 * sh, sw, sh, x, y, sw, sh);
          ctx.drawImage(canvas, shape[2] * sw, 2 * sh, sw, sh, x + step, y, sw, sh);
        } else {
          ctx.globalAlpha = 0.8;
          ctx.drawImage(canvas, BIRD_SMALL_COLS[frame] * sw, 4 * sh, sw, sh, x, y, sw, sh);
        }
      }
    }
  }

  AsciiSky.backgroundFor = backgroundFor;
  AsciiSky.SKIES = SKIES;
  // Pure helpers, exposed for tests.
  AsciiSky.internals = {
    CLOUD_LAYERS, RAMP, GLYPHS, HORIZON, ZENITH, STARS, MAX_BIRDS, EASE_SECONDS, GLYPHS_PER_FRAME,
    bodyX, bodyY, lowness, moonLit, moonDepth, moonLight, skyLight, twilightFor, skyColor,
    columnShare, heightFor, sampleRing, makeCloudLayer, fillClouds, makeDisc,
  };

  root.AsciiSky = AsciiSky;
  if (typeof module !== 'undefined') module.exports = AsciiSky;
})(globalThis);
