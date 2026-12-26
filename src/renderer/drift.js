/*
 * ASCII drift: the slow things in the air. Snow, autumn leaves, spring petals and fireflies, made of
 * printable-ASCII characters on a transparent canvas that lies over the sky, next to the rain.
 *
 * How it works
 *  - Snow falls in a few depth layers, far to near (small, slow, dim and many -> large, bright and
 *    few). Each flake sways on its own and all of them lean with a shared wind that gusts slowly.
 *  - Leaves and petals flutter down on a swinging path (a row of shallow cups, like a real falling
 *    leaf); a gust now and then catches one and carries it sideways. Some come to rest and fade.
 *  - Fireflies wander near the ground and pulse on and off, each in its own time.
 *  - As in rain.js, every glyph is pre-rendered into small atlases (columns = characters, rows =
 *    brightness or tint) and every pool is fixed. A frame is only drawImage calls: no text, no
 *    shadows, no per-frame allocation. When nothing is in the air a frame costs nothing at all.
 *
 * Classic script exposing globalThis.AsciiDrift; also require()-able in Node (no DOM access at load).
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

  const TAU = Math.PI * 2;
  const EASE_SECONDS = 2.2; // scene values glide to their targets
  const FADE_SECONDS = 2.2; // a particle appearing in mid-air, or melting away when there is less of its kind
  const SHADES = 6; // brightness rows of a snow atlas; row 0 is the brightest
  const TINTS = 3; // colour rows of the leaf and petal atlases
  const GLOW_ROWS = 8; // firefly atlas rows; row 0 is the full glow
  const MAX_FLAKES = 1500; // over all snow layers
  const MAX_LEAVES = 44;
  const MAX_PETALS = 100;
  const FIREFLIES = 14;
  const FIREFLY_TOP = 0.56; // fireflies stay below this share of the height
  const REDUCED_COUNT = 0.3;
  const REDUCED_SPEED = 0.28;

  // Far to near. size/speed/sway are CSS px (per second) at the reference window; count is the pool
  // at the reference window; wind: how much of the shared wind the layer takes (near things cross the
  // window faster). tumble: flakes turn slowly between two glyphs.
  const SNOW_LAYERS = [
    { size: 9, speed: 27, vary: 0.22, count: 520, alpha: 0.58, wind: 0.45, sway: 4, glyphs: ".'.`.,", tumble: false, glow: 0 },
    { size: 12, speed: 41, vary: 0.24, count: 340, alpha: 0.76, wind: 0.62, sway: 7, glyphs: "*.'*+.*o", tumble: false, glow: 0 },
    { size: 16, speed: 59, vary: 0.24, count: 150, alpha: 0.9, wind: 0.82, sway: 10, glyphs: '**+*', tumble: true, glow: 0 },
    { size: 21, speed: 83, vary: 0.2, count: 40, alpha: 1, wind: 1.05, sway: 14, glyphs: '**+', tumble: true, glow: 0.3 },
  ];
  // Things that flutter down. pairs: [gliding, turning] glyphs; the leaf shows the second at the ends
  // of its swing and when it lies on the ground. dip: depth of the cups, as a share of the swing.
  // drift: sideways speed in still air. settle: share that comes to rest inside the window.
  // gusts: how readily one is caught and carried.
  const LEAF = {
    size: 18, count: 30, speed: [34, 60], amp: [18, 46], rate: [1.5, 2.5], drift: [-4, 8], wind: 0.75,
    dip: 0.27, settle: 0.4, gusts: 1, alpha: 0.95, pairs: ['~,', "~'", 'v;', '&%', '%,', '~"', 'v,'],
  };
  const PETAL = {
    size: 15, count: 72, speed: [15, 31], amp: [10, 26], rate: [0.9, 1.7], drift: [9, 28], wind: 0.85,
    dip: 0.16, settle: 0.12, gusts: 0.35, alpha: 1, pairs: ["*'", '*.', "*`", "',", '`,', "'.", ',`', "*,"],
  };
  const FLY_BRIGHT = '*o';
  const FLY_LIT = 0.66; // share of its cycle a firefly shows any light
  const FLY_SIZE = 17;

  // Leaves lean the theme towards autumn, petals towards pale blossom, fireflies towards a warm lamp.
  const PALETTES = {
    green: { leaf: ['#e6b85c', '#d98f4e', '#b9c768'], petal: ['#f6e6ee', '#efc9dc', '#e2f5e6'], fly: '#eaff9c' },
    blue: { leaf: ['#e8c796', '#d9a58f', '#b9b4dc'], petal: ['#f1e8ff', '#e3cdf3', '#ffffff'], fly: '#fff2b4' },
    amber: { leaf: ['#ff9a52', '#ffc86c', '#d0682e'], petal: ['#ffeeda', '#ffd3bd', '#fff8ee'], fly: '#fff0a0' },
    mono: { leaf: ['#d9ccb8', '#b9a996', '#efe6d8'], petal: ['#f4f4f7', '#dcdce4', '#ffffff'], fly: '#ffffff' },
  };

  // One character set for all the atlases: particles store atlas columns, not characters.
  const GLYPHS = [...new Set(
    [...SNOW_LAYERS.map((l) => l.glyphs), ...LEAF.pairs, ...PETAL.pairs, FLY_BRIGHT, '+.'].join(''))].join('');
  const columns = (s) => Uint8Array.from(s, (c) => GLYPHS.indexOf(c));
  const SNOW_COLS = SNOW_LAYERS.map((l) => columns(l.glyphs));
  const LEAF_COLS = LEAF.pairs.map(columns), PETAL_COLS = PETAL.pairs.map(columns);
  const FLY_COLS = columns(FLY_BRIGHT);
  const PLUS = GLYPHS.indexOf('+'), DOT = GLYPHS.indexOf('.');

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const SETTLED = 0.003; // an eased value this close to its target is there
  const glide = (v, to, ease) => (Math.abs(to - v) < SETTLED ? to : v + (to - v) * ease);
  const unit = (v, fallback) => {
    const n = v === null || v === '' ? NaN : Number(v);
    return Number.isNaN(n) ? fallback : clamp(n, 0, 1);
  };
  function rgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  function mix(a, b, t) {
    return `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], t))).join(',')})`;
  }

  // ---- pure helpers ----------------------------------------------------------------------------

  // Share of a snow pool that is in the air: flurries are sparse, and the last third thickens fast.
  function snowShare(amount) {
    const a = clamp(amount, 0, 1);
    return a * (0.42 + 0.58 * a);
  }
  // How many of a pool should be in the air. Anything above nothing shows at least one.
  function liveCount(pool, share, reduced) {
    if (!(share > 0) || !pool) return 0;
    return Math.max(1, Math.round(pool * Math.min(1, share) * (reduced ? REDUCED_COUNT : 1)));
  }
  // Sideways speed of the air, CSS px per second at the reference window, before gusts.
  function windSpeed(wind) {
    const w = clamp(wind, 0, 1);
    return 3 + 245 * w * Math.sqrt(w);
  }
  // Gusts: two slow swells that never quite repeat. Around 1; wider the harder it blows; never still.
  function gustAt(time, wind) {
    const depth = lerp(0.18, 0.72, clamp(wind, 0, 1));
    return 1 + depth * (0.6 * Math.sin(time * 0.21) + 0.4 * Math.sin(time * 0.57 + 2));
  }
  // Snow falls a little faster when it is driven.
  function fallFor(wind) {
    return 1 + 0.4 * clamp(wind, 0, 1);
  }
  // A firefly's light over one cycle (phase 0..1): a soft swell, then dark for the rest.
  function fireflyGlow(phase) {
    const p = phase - Math.floor(phase);
    if (p >= FLY_LIT) return 0;
    const s = Math.sin((Math.PI * p) / FLY_LIT);
    return s * Math.sqrt(s);
  }
  // Atlas column of a firefly for its light, or -1 while it is dark.
  function fireflyGlyph(glow, bright) {
    return glow > 0.62 ? bright : glow > 0.3 ? PLUS : glow > 0.06 ? DOT : -1;
  }
  // The swinging path: where a leaf is relative to its line of fall. It is lowest in the middle of
  // the swing and lifts at both ends, so the track is a row of cups.
  function flutterX(phase, amp) { return amp * Math.sin(phase); }
  function flutterY(phase, amp, dip) { return amp * dip * Math.cos(2 * phase); }
  // Pools grow with the window, in glyphs rather than pixels (larger windows get larger glyphs).
  function poolFactor(width, height, scale) {
    return clamp((width * height) / (1280 * 800 * scale * scale), 0.4, 1.6);
  }
  const particle = () => ({
    active: false, fade: 0, x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, phase: 0, rate: 0, amp: 0, k: 1,
    col: 0, alt: 0, row: 0, t: 0, resting: false, ground: 0, carry: 0, span: 1, push: 0,
  });
  const fitPool = (old, count) => Array.from({ length: count }, (_, i) => old[i] || particle());

  class AsciiDrift {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: true });
      this._random = options.random || Math.random;
      this._theme = Object.hasOwn(THEMES, options.theme) ? options.theme : 'green';
      this._reduced = !!options.reducedMotion;
      this._pace = this._reduced ? REDUCED_SPEED : 1; // eased speed of everything

      // What was asked for, and what is shown: the amounts glide, so weather comes and goes gradually.
      this._want = { snow: 0, leaves: 0, petals: 0, fireflies: 0, wind: 0, daylight: 1 };
      this._now = { ...this._want };
      this._set = false; // no scene yet: the first one applies at once
      this._instant = false; // the next frame fills the air at once instead of fading in
      this._wanted = false; // something is asked for
      this._empty = true; // nothing is in the air and the canvas is clear
      this._time = 0;

      this.width = 0; // CSS px; 0 while the canvas has no area
      this.height = 0;
      this._refW = 0; // last usable size, to carry particles across a resize
      this._refH = 0;
      this._ratio = 1;
      this._maxPixels = MAX_BACKING_PIXELS;
      this._slowFor = 0;
      this._smoothFor = 0;
      this._retryAfter = RETRY_SECONDS;
      this._scale = 0;
      this._atlasKey = '';

      const sheet = () => ({ atlas: null, sw: 0, sh: 0, ox: 0, oy: 0 });
      this._snow = SNOW_LAYERS.map((spec, i) => ({ spec, cols: SNOW_COLS[i], pool: [], sheet: sheet() }));
      this._leaves = { spec: LEAF, cols: LEAF_COLS, pool: [], sheet: sheet() };
      this._petals = { spec: PETAL, cols: PETAL_COLS, pool: [], sheet: sheet() };
      this._flies = { pool: Array.from({ length: FIREFLIES }, particle), sheet: sheet() };
      this._count = { snow: 0, leaves: 0, petals: 0, fireflies: 0 };

      this._raf = 0;
      this._running = false;
      this._last = 0;
      this._frame = (now) => {
        if (!this._running) return;
        this._raf = root.requestAnimationFrame(this._frame);
        const dt = this._last ? (now - this._last) / 1000 : 0;
        this._last = now;
        this.step(dt);
        if (!this._empty) this._watchPace(dt);
      };
      // A graphics reset hands back blank canvases: make the atlases again (see rain.js).
      canvas.addEventListener?.('contextrestored', () => {
        this._atlasKey = '';
        this._buildAtlases();
        this._draw();
      });
      this.resize();
    }

    get running() { return this._running; }
    get theme() { return this._theme; }
    get reducedMotion() { return this._reduced; }
    /** Nothing is in the air and the canvas is clear. */
    get empty() { return this._empty; }
    /** How many particles of each kind are in the air (one object, reused). */
    get counts() { return this._count; }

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

    // The same bargain as rain.js: after two slow seconds lower the backing resolution a notch, and
    // try full resolution again after a long smooth stretch.
    _watchPace(dt) {
      if (dt > 0.25) return; // a pause, not a slow frame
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

    /**
     * What is in the air, each 0..1: snow, leaves, petals, fireflies; wind (how hard it blows) and
     * daylight (particles are lit by day and dim at night). Missing fields keep their value. Amounts
     * glide to the new values; the first scene applies at once.
     */
    setScene(scene) {
      const want = this._want;
      const s = scene || {};
      for (const key in want) want[key] = unit(s[key], want[key]);
      this._wanted = want.snow > 0 || want.leaves > 0 || want.petals > 0 || want.fireflies > 0;
      if (this._set) return;
      this._set = true;
      Object.assign(this._now, want);
      this._instant = this._wanted; // a first scene with nothing in it must not make the next one sudden
    }

    setTheme(name) {
      if (!Object.hasOwn(THEMES, name) || name === this._theme) return;
      this._theme = name;
      this._buildAtlases();
      this._draw();
    }

    setReducedMotion(on) { this._reduced = !!on; }

    resize() {
      const w = Math.max(0, Math.floor(this.canvas.clientWidth || 0));
      const h = Math.max(0, Math.floor(this.canvas.clientHeight || 0));
      if (!w || !h) {
        this.width = this.height = 0; // particles are kept, so a restored window carries on
        return;
      }
      const dpr = root.devicePixelRatio > 0 ? root.devicePixelRatio : 1;
      const ratio = Math.min(dpr, MAX_DPR, Math.sqrt(this._maxPixels / (w * h)));
      const bw = Math.max(1, Math.round(w * ratio));
      const bh = Math.max(1, Math.round(h * ratio));
      if (w === this.width && h === this.height && ratio === this._ratio &&
          this.canvas.width === bw && this.canvas.height === bh) return;

      this.canvas.width = bw;
      this.canvas.height = bh;
      this.width = w;
      this.height = h;
      this._ratio = ratio;
      this._scale = scaleFor(w, h);
      this._buildAtlases();
      this._fitPools();
      this._refW = w;
      this._refH = h;
      this._draw(); // setting canvas.width cleared it; repaint now so that resizing doesn't flicker
    }

    step(dtSeconds) {
      const dt = clampDt(dtSeconds);
      if (!this.width) return;
      if (this._empty && !this._wanted) return; // still air: nothing to move or to paint
      if (dt) this._advance(dt);
      this._draw();
    }

    // ---- setup -------------------------------------------------------------------------------

    _makeCanvas(w, h) {
      const c = (this.canvas.ownerDocument || root.document).createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    }

    // One atlas: every glyph in each of the given styles ({ color, alpha } per row). The glow is
    // baked in here, once.
    _buildSheet(sheet, size, weight, rows, glow, glowColor) {
      const px = size * this._scale * this._ratio;
      const pad = Math.ceil(px * glow) + 1;
      const sw = Math.ceil(px * 0.62) + pad * 2;
      const sh = Math.ceil(px * 1.2) + pad * 2;
      const atlas = this._makeCanvas(sw * GLYPHS.length, sh * rows.length);
      const g = atlas.getContext('2d');
      g.font = `${weight} ${px}px ${FONT_STACK}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (let row = 0; row < rows.length; row++) {
        g.fillStyle = rows[row].color;
        g.globalAlpha = rows[row].alpha;
        g.shadowColor = glowColor || 'transparent';
        g.shadowBlur = glow ? px * glow * (rows[row].glow ?? 1) : 0;
        for (let i = 0; i < GLYPHS.length; i++) {
          g.fillText(GLYPHS[i], (i + 0.5) * sw, (row + 0.5) * sh);
          if (rows[row].halo) g.fillText(GLYPHS[i], (i + 0.5) * sw, (row + 0.5) * sh); // a second pass thickens the halo
        }
      }
      sheet.atlas = atlas;
      sheet.sw = sw;
      sheet.sh = sh;
      sheet.ox = sw / 2;
      sheet.oy = sh / 2;
    }

    _buildAtlases() {
      if (!this.width) { this._atlasKey = ''; return; }
      const key = `${this._theme}|${this._scale}|${this._ratio}`;
      if (key === this._atlasKey) return;
      this._atlasKey = key;
      const theme = THEMES[this._theme], palette = PALETTES[this._theme];
      const head = rgb(theme.head), body = rgb(theme.body), tail = rgb(theme.tail);

      this._snow.forEach((layer, l) => {
        const { size, alpha, glow } = layer.spec;
        const depth = 1 - l / (this._snow.length - 1); // far flakes take more of the theme's colour
        const rows = Array.from({ length: SHADES }, (_, row) => {
          const t = row / (SHADES - 1);
          return { color: mix(head, body, clamp(0.12 + depth * 0.4 + t * 0.5, 0, 1)), alpha: alpha * (1 - 0.42 * t), glow: 1 - t };
        });
        this._buildSheet(layer.sheet, size, size >= 15 ? 500 : 400, rows, glow, theme.body);
      });
      for (const [kind, colors] of [[this._leaves, palette.leaf], [this._petals, palette.petal]]) {
        const rows = colors.map((c) => ({ color: c, alpha: kind.spec.alpha }));
        this._buildSheet(kind.sheet, kind.spec.size, 500, rows, 0, null);
      }
      const fly = rgb(palette.fly);
      const glowRows = Array.from({ length: GLOW_ROWS }, (_, row) => {
        const t = row / (GLOW_ROWS - 1);
        return { color: mix(fly, tail, t * 0.45), alpha: 1 - 0.6 * t, glow: 1 - 0.6 * t, halo: true };
      });
      this._buildSheet(this._flies.sheet, FLY_SIZE, 600, glowRows, 1.1, palette.fly);
    }

    _fitPools() {
      const fresh = !this._refW;
      const kx = fresh ? 1 : this.width / this._refW;
      const ky = fresh ? 1 : this.height / this._refH;
      const factor = poolFactor(this.width, this.height, this._scale);
      const move = (p) => {
        p.x *= kx; p.px *= kx;
        p.y *= ky; p.py *= ky; p.ground *= ky;
      };
      let flakes = 0;
      for (const layer of this._snow) flakes += layer.spec.count * factor;
      const cap = Math.min(1, MAX_FLAKES / flakes);
      for (const layer of this._snow) {
        layer.pool = fitPool(layer.pool, Math.max(1, Math.floor(layer.spec.count * factor * cap)));
        layer.pool.forEach(move);
      }
      for (const [kind, max] of [[this._leaves, MAX_LEAVES], [this._petals, MAX_PETALS]]) {
        kind.pool = fitPool(kind.pool, clamp(Math.round(kind.spec.count * factor), 1, max));
        kind.pool.forEach(move);
      }
      this._flies.pool.forEach(move);
    }

    // ---- simulation --------------------------------------------------------------------------

    // (Re)uses a flake. anywhere: place it as if the snow had been falling for a long time.
    _spawnFlake(layer, f, anywhere, fade) {
      const rnd = this._random;
      const { spec, cols } = layer;
      const k = this._scale;
      f.x = rnd() * this.width;
      f.y = anywhere ? rnd() * this.height : -(8 + rnd() * 0.1 * this.height) * 1;
      f.vy = spec.speed * k * (1 + (rnd() * 2 - 1) * spec.vary);
      f.amp = spec.sway * k * (0.35 + rnd() * 0.9);
      f.rate = 0.5 + rnd() * 0.9; // radians per second: a sway takes 4.5 to 12 seconds
      f.phase = rnd() * TAU;
      f.k = 0.82 + rnd() * 0.36; // light flakes are blown further
      f.col = cols[(rnd() * cols.length) | 0];
      f.alt = spec.tumble ? cols[(rnd() * cols.length) | 0] : f.col;
      f.t = 0.8 + rnd() * 2.4;
      f.row = (rnd() * rnd() * SHADES) | 0; // most are bright, a few dimmer
      f.fade = fade;
      f.px = f.x;
      f.py = f.y;
      f.active = true;
    }

    _spawnFlutter(kind, f, anywhere, fade) {
      const rnd = this._random;
      const { spec, cols } = kind;
      const k = this._scale;
      const pair = cols[(rnd() * cols.length) | 0];
      f.col = pair[0];
      f.alt = pair[1];
      f.row = (rnd() * TINTS) | 0;
      f.amp = lerp(spec.amp[0], spec.amp[1], rnd()) * k;
      // Wide swings are slow ones.
      f.rate = lerp(spec.rate[1], spec.rate[0], (f.amp / k - spec.amp[0]) / (spec.amp[1] - spec.amp[0])) * (0.85 + rnd() * 0.3);
      f.phase = rnd() * TAU;
      f.vy = lerp(spec.speed[0], spec.speed[1], rnd()) * k;
      f.vx = lerp(spec.drift[0], spec.drift[1], rnd()) * k;
      f.k = 0.8 + rnd() * 0.4;
      f.ground = rnd() < spec.settle ? this.height * (0.905 + rnd() * 0.08) : this.height + 2 * f.amp;
      f.x = rnd() * this.width;
      f.y = anywhere ? rnd() * Math.min(f.ground, this.height) * 0.94 : -f.amp - rnd() * 0.12 * this.height;
      f.resting = false;
      f.carry = 0;
      f.span = 1;
      f.push = 0;
      f.t = 0;
      f.fade = fade;
      f.px = f.x;
      f.py = f.y;
      f.active = true;
    }

    _spawnFly(f, fade) {
      const rnd = this._random;
      f.x = rnd() * this.width;
      f.y = this.height * lerp(FIREFLY_TOP + 0.03, 0.95, rnd());
      f.phase = rnd() * TAU; // heading
      f.vx = (5 + rnd() * 11) * this._scale; // speed along the heading
      f.rate = (rnd() - 0.5) * 0.8; // turning, radians per second
      f.t = 1 + rnd() * 3; // until it changes its mind
      f.carry = rnd(); // place in the light cycle, 0..1
      f.span = 3.2 + rnd() * 3.4; // seconds per cycle
      f.col = FLY_COLS[(rnd() * FLY_COLS.length) | 0];
      f.fade = fade;
      f.px = f.x;
      f.py = f.y;
      f.active = true;
    }

    _advance(dt) {
      const now = this._now, want = this._want;
      const ease = 1 - Math.exp(-dt / EASE_SECONDS);
      for (const key in now) now[key] = glide(now[key], want[key], ease);
      this._pace = glide(this._pace, this._reduced ? REDUCED_SPEED : 1, 1 - Math.exp(-dt / 0.9));
      const mdt = dt * this._pace; // motion slows in reduced motion; fades keep their time
      this._time += mdt;
      const air = windSpeed(now.wind) * gustAt(this._time, now.wind) * this._scale;
      const fresh = this._instant ? 1 : 0; // fade of a particle that appears in mid-air
      this._instant = false;
      const count = this._count;

      count.snow = 0;
      const share = snowShare(now.snow);
      if (share > 0 || !this._empty) {
        for (let l = 0; l < this._snow.length; l++) count.snow += this._advanceSnow(this._snow[l], share, air, dt, mdt, fresh);
      }
      count.leaves = this._advanceFlutter(this._leaves, now.leaves, air, dt, mdt, fresh);
      count.petals = this._advanceFlutter(this._petals, now.petals, air, dt, mdt, fresh);
      count.fireflies = this._advanceFlies(now.fireflies, air, dt, mdt, fresh);

      // The frame drawn after this one clears the canvas.
      this._empty = count.snow + count.leaves + count.petals + count.fireflies === 0;
    }

    _advanceSnow(layer, share, air, dt, mdt, fresh) {
      const { spec, pool } = layer;
      const rnd = this._random;
      const live = liveCount(pool.length, share, this._reduced);
      const fall = fallFor(this._now.wind) * mdt;
      const blow = air * spec.wind * mdt;
      const margin = 14 * this._scale;
      const span = this.width + 2 * margin, right = this.width + margin, floor = this.height + margin;
      let n = 0;
      for (let i = 0; i < pool.length; i++) {
        const f = pool[i];
        if (!f.active) {
          if (i >= live) continue;
          this._spawnFlake(layer, f, true, fresh);
        }
        if (i >= live) { // surplus after the snow eased off: melt away mid-fall
          f.fade -= dt / FADE_SECONDS;
          if (f.fade <= 0) { f.active = false; continue; }
        } else if (f.fade < 1) {
          f.fade = Math.min(1, f.fade + dt / FADE_SECONDS);
        }
        f.y += f.vy * fall;
        if (f.y > floor) {
          if (i >= live) { f.active = false; continue; }
          this._spawnFlake(layer, f, false, 1);
        }
        f.x += blow * f.k;
        if (f.x > right) f.x -= span; // blown out on one side, in on the other
        f.phase += f.rate * mdt;
        if (f.phase > TAU) f.phase -= TAU;
        if (spec.tumble) {
          f.t -= mdt;
          if (f.t <= 0) {
            f.t = 0.9 + rnd() * 2.6;
            const c = f.col;
            f.col = f.alt;
            f.alt = c;
          }
        }
        f.px = f.x + f.amp * Math.sin(f.phase);
        f.py = f.y;
        n++;
      }
      return n;
    }

    // Leaves and petals.
    _advanceFlutter(kind, amount, air, dt, mdt, fresh) {
      const { spec, pool } = kind;
      const live = liveCount(pool.length, amount, this._reduced);
      if (!live && this._empty) return 0;
      const rnd = this._random;
      const k = this._scale;
      const wind = this._now.wind;
      const blow = air * spec.wind;
      // Gusts catch leaves; more of them the harder it blows, and mostly while a gust is rising.
      const catching = spec.gusts * (0.035 + 0.5 * wind * Math.max(0, gustAt(this._time, wind) - 0.75)) * mdt;
      const margin = spec.amp[1] * k + 12;
      const span = this.width + 2 * margin, right = this.width + margin, left = -margin;
      let n = 0;
      for (let i = 0; i < pool.length; i++) {
        const f = pool[i];
        if (!f.active) {
          if (i >= live) continue;
          this._spawnFlutter(kind, f, true, fresh);
        }
        if (i >= live || (f.resting && f.t <= 0)) { // surplus, or it has lain there long enough
          f.fade -= dt / (f.resting ? 1.6 : FADE_SECONDS);
          if (f.fade <= 0) {
            if (i >= live) { f.active = false; continue; }
            this._spawnFlutter(kind, f, false, 1);
          }
        } else if (f.fade < 1) {
          f.fade = Math.min(1, f.fade + dt / FADE_SECONDS);
        }
        n++;
        if (f.resting) { f.t -= dt; continue; }

        let lift = 0; // 0..1 while a gust carries it
        if (f.carry > 0) {
          f.carry -= mdt;
          lift = Math.sin(Math.PI * clamp(1 - f.carry / f.span, 0, 1));
        } else if (rnd() < catching) {
          f.span = f.carry = 1 + rnd() * 1.7;
          f.push = (90 + rnd() * 150) * k * (0.45 + 0.75 * wind);
        }
        f.phase += f.rate * mdt * (1 - 0.55 * lift);
        if (f.phase > TAU) f.phase -= TAU;
        f.y += f.vy * (1 - 0.8 * lift) * mdt;
        f.x += (f.vx + blow * f.k + f.push * lift) * mdt;
        if (f.x > right) f.x -= span;
        else if (f.x < left) f.x += span;
        f.px = f.x + flutterX(f.phase, f.amp);
        f.py = f.y + flutterY(f.phase, f.amp, spec.dip);
        if (f.py >= f.ground) {
          if (f.ground > this.height) { // fell out of the window
            if (i >= live) { f.active = false; n--; continue; }
            this._spawnFlutter(kind, f, false, 1);
          } else {
            f.py = f.ground;
            f.resting = true;
            f.t = 2.5 + rnd() * 4.5;
          }
        }
      }
      return n;
    }

    _advanceFlies(amount, air, dt, mdt, fresh) {
      const pool = this._flies.pool;
      // Fireflies are few either way, so reduced motion keeps them all; they only hold still.
      const live = liveCount(pool.length, amount, false);
      if (!live && this._empty) return 0;
      const rnd = this._random;
      const top = this.height * FIREFLY_TOP, bottom = this.height * 0.965;
      const side = 10 * this._scale;
      let n = 0;
      for (let i = 0; i < pool.length; i++) {
        const f = pool[i];
        if (!f.active) {
          if (i >= live) continue;
          this._spawnFly(f, fresh);
        }
        if (i >= live) {
          f.fade -= dt / FADE_SECONDS;
          if (f.fade <= 0) { f.active = false; continue; }
        } else if (f.fade < 1) {
          f.fade = Math.min(1, f.fade + dt / FADE_SECONDS);
        }
        n++;
        f.t -= mdt;
        if (f.t <= 0) {
          f.t = 1.2 + rnd() * 3.2;
          f.rate = (rnd() - 0.5) * 1.1;
        }
        f.phase += f.rate * mdt;
        f.x += (Math.cos(f.phase) * f.vx + air * 0.03) * mdt;
        f.y += Math.sin(f.phase) * f.vx * 0.6 * mdt;
        // Turn back at the edges of their strip of air, without a visible bounce.
        if (f.y < top) { f.y = top; f.phase = 0.3 + rnd() * 2.5; } // heading down
        else if (f.y > bottom) { f.y = bottom; f.phase = -(0.3 + rnd() * 2.5); }
        if (f.x < side) { f.x = side; f.phase = (rnd() - 0.5) * 2.4; } // heading right
        else if (f.x > this.width - side) { f.x = this.width - side; f.phase = Math.PI + (rnd() - 0.5) * 2.4; }
        f.carry += dt / f.span; // the light keeps real time
        if (f.carry >= 1) f.carry -= 1;
        f.px = f.x;
        f.py = f.y;
      }
      return n;
    }

    // ---- drawing -----------------------------------------------------------------------------

    _draw() {
      if (!this.width) return;
      const ctx = this.ctx;
      const ratio = this._ratio;
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      if (this._empty) return;
      const day = this._now.daylight;
      const count = this._count;

      const lit = lerp(0.62, 1, day); // snow shows at night too, a little dimmer
      if (count.snow) {
        for (let l = 0; l < this._snow.length; l++) {
          const { pool, sheet } = this._snow[l];
          const { atlas, sw, sh, ox, oy } = sheet;
          for (let i = 0; i < pool.length; i++) {
            const f = pool[i];
            if (!f.active) continue;
            ctx.globalAlpha = f.fade * lit;
            // Fractional positions: flakes are slow, and must glide rather than step.
            ctx.drawImage(atlas, f.col * sw, f.row * sh, sw, sh, f.px * ratio - ox, f.py * ratio - oy, sw, sh);
          }
        }
      }

      const dim = lerp(0.42, 1, day);
      for (let k = 0; k < 2; k++) {
        if (!(k ? count.petals : count.leaves)) continue;
        const { pool, sheet } = k ? this._petals : this._leaves;
        const { atlas, sw, sh, ox, oy } = sheet;
        for (let i = 0; i < pool.length; i++) {
          const f = pool[i];
          if (!f.active) continue;
          ctx.globalAlpha = f.fade * dim;
          // Flat while it glides through the middle of the swing, on edge where it turns.
          const c = f.resting || Math.abs(Math.cos(f.phase)) < 0.5 ? f.alt : f.col;
          ctx.drawImage(atlas, c * sw, f.row * sh, sw, sh, f.px * ratio - ox, f.py * ratio - oy, sw, sh);
        }
      }

      if (count.fireflies) {
        const { pool, sheet } = this._flies;
        const { atlas, sw, sh, ox, oy } = sheet;
        const steady = this._pace < 0.6; // reduced motion: a steady light instead of blinking
        for (let i = 0; i < pool.length; i++) {
          const f = pool[i];
          if (!f.active) continue;
          const glow = steady ? 0.62 : fireflyGlow(f.carry);
          const c = fireflyGlyph(glow, f.col);
          if (c < 0) continue;
          ctx.globalAlpha = f.fade;
          const row = Math.round((1 - glow) * (GLOW_ROWS - 1));
          ctx.drawImage(atlas, c * sw, row * sh, sw, sh, Math.round(f.px * ratio - ox), Math.round(f.py * ratio - oy), sw, sh);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  // Pure helpers, exposed for tests.
  AsciiDrift.internals = {
    SNOW_LAYERS, LEAF, PETAL, PALETTES, GLYPHS, FIREFLIES, FIREFLY_TOP, FLY_LIT, MAX_FLAKES, MAX_LEAVES,
    MAX_PETALS, EASE_SECONDS, FADE_SECONDS, REDUCED_COUNT, REDUCED_SPEED,
    snowShare, liveCount, windSpeed, gustAt, fallFor, fireflyGlow, fireflyGlyph, flutterX, flutterY,
    poolFactor,
  };

  root.AsciiDrift = AsciiDrift;
  if (typeof module !== 'undefined') module.exports = AsciiDrift;
})(globalThis);
