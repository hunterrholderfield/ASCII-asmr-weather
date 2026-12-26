/*
 * ASCII rain: a canvas-2D rain made of falling printable-ASCII characters.
 *
 * How it works
 *  - A few depth layers, far to near. Each has a fixed pool of streams that is recycled, never grown.
 *  - Characters ride down with their stream (unlike a character grid), so motion is smooth. Glyphs get
 *    lighter in ink and dimmer towards the tail, which makes each stream taper like a rain streak.
 *  - Every glyph is pre-rendered into one atlas per layer (columns = characters, rows = brightness).
 *    Drawing a frame is only drawImage calls: no text, no shadows, no per-frame allocation.
 *
 * Classic script exposing globalThis.AsciiRain; also require()-able in Node (no DOM access at load).
 */
(function (root) {
  'use strict';

  const FIRST_CHAR = 33;
  const CHAR_COUNT = 94; // 33..126
  const FONT_STACK =
    'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';

  const MAX_DPR = 2;
  const MAX_BACKING_PIXELS = 10e6; // a little over 4K; larger screens are upscaled slightly
  const MIN_BACKING_PIXELS = 1.6e6;
  const RETRY_SECONDS = 300;
  const SLOW_FRAME = 0.04; // seconds; below 25 fps we trade sharpness for smoothness
  const MAX_DT = 0.1;
  const MAX_GLYPHS = 32; // per stream
  const ROWS = 18; // brightness rows per atlas; row 0 is the bright head
  const MAX_DROPLETS = 200;
  const GLOW_ROWS = 4; // only the brightest rows of the near layers glow
  // The mist near the ground spans so few 8-bit steps that flat bands are the same picture as a
  // gradient, and are far cheaper to paint without a GPU.
  const BANDS = 36;
  const MIST_TOP = 0.5;
  const SLANT = 0.055; // a breath of wind: sideways px per px fallen

  const codes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  // Ink-light characters for the tails, so that streams thin out into streaks.
  const THIN = codes("||||||||!!!!:::;;''..,`il1\\");
  const MEDIUM = codes('||!!iltjfr1?7/\\(){}[]+=*"vxczsLJTYI');
  const SPLASH = codes("..',`'.,");

  // size/speed are CSS px (per second) at the reference window; fill is the share of lanes in use.
  // lands: the layer hits the ground inside the window (and may splash) instead of falling past it.
  const LAYERS = [
    { size: 9, speed: 170, vary: 0.22, len: [4, 13], fill: 1.35, alpha: 0.5, glow: 0, lands: false },
    { size: 12, speed: 260, vary: 0.22, len: [5, 15], fill: 0.95, alpha: 0.72, glow: 0, lands: false },
    { size: 16, speed: 380, vary: 0.2, len: [5, 16], fill: 0.52, alpha: 0.9, glow: 0.3, lands: true },
    { size: 21, speed: 520, vary: 0.18, len: [5, 13], fill: 0.17, alpha: 1, glow: 0.42, lands: true },
  ];

  const THEMES = {
    green: {
      label: 'Green', background: '#030806', accent: '#5fdc97',
      mist: '#071510', head: '#dcffe9', body: '#58d891', tail: '#13694a',
    },
    blue: {
      label: 'Blue', background: '#03060c', accent: '#7ab8ee',
      mist: '#081322', head: '#e8f4ff', body: '#6fb0ea', tail: '#234f86',
    },
    amber: {
      label: 'Amber', background: '#080502', accent: '#f0b060',
      mist: '#170e05', head: '#fff1d6', body: '#e9a24c', tail: '#7d4516',
    },
    mono: {
      label: 'Mono', background: '#060607', accent: '#c9ccd2',
      mist: '#111215', head: '#ffffff', body: '#b4b8c0', tail: '#555a64',
    },
  };

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function clampDt(dt) {
    return Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_DT) : 0;
  }
  function clampIntensity(v, fallback = 0.5) {
    const n = v === null || v === '' ? NaN : Number(v);
    return Number.isNaN(n) ? fallback : clamp(n, 0, 1);
  }
  // Share of the pool that is falling, and the speed multiplier.
  function densityFor(intensity, reduced) {
    return lerp(0.3, 1, clampIntensity(intensity)) * (reduced ? 0.4 : 1);
  }
  function speedFor(intensity, reduced) {
    return lerp(0.8, 1.2, clampIntensity(intensity)) * (reduced ? 0.3 : 1);
  }
  // Larger windows get larger glyphs, so the look and the glyph count stay about the same.
  function scaleFor(width, height) {
    const s = Math.sqrt((width * height) / (1280 * 800));
    return Math.round(clamp(s, 0.85, 2) * 10) / 10;
  }

  function rgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  function mix(a, b, t) {
    return `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], t))).join(',')})`;
  }

  class AsciiRain {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      // overlay: the canvas lies over a sky that paints the background, so this one stays clear.
      this._overlay = !!options.overlay;
      this.ctx = canvas.getContext('2d', { alpha: this._overlay });
      this._amount = 1; // 0 = no rain at all; eased, so rain starts and stops gradually
      this._shown = 1;
      this._empty = false; // nothing is falling and the canvas is clear
      this._random = options.random || Math.random;
      this._theme = Object.hasOwn(THEMES, options.theme) ? options.theme : 'green';
      this._intensity = clampIntensity(options.intensity);
      this._reduced = !!options.reducedMotion;
      this._density = densityFor(this._intensity, this._reduced); // eased towards their targets
      this._speed = speedFor(this._intensity, this._reduced);

      this.width = 0; // CSS px; 0 while the canvas has no area
      this.height = 0;
      this._refW = 0; // last usable size, to carry streams across a resize
      this._refH = 0;
      this._ratio = 1;
      this._maxPixels = MAX_BACKING_PIXELS;
      this._slowFor = 0;
      this._smoothFor = 0;
      this._retryAfter = RETRY_SECONDS;
      this._scale = 0;
      this._atlasKey = '';
      this._bands = new Array(BANDS).fill('');
      this._layers = LAYERS.map((spec) => ({
        spec, streams: [], lanes: new Uint8Array(0), laneW: 1, cell: 1, atlas: null, sw: 0, sh: 0, ox: 0, oy: 0, trim: 0,
      }));
      this._droplets = Array.from({ length: MAX_DROPLETS }, () => ({
        life: 0, span: 1, x: 0, y: 0, vx: 0, vy: 0, ground: 0, code: 46, ring: false,
      }));
      this._nextDroplet = 0;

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
      // A graphics reset hands back blank canvases. The main one is redrawn every frame anyway, but
      // the glyph atlases are drawn once, so make them again.
      canvas.addEventListener?.('contextrestored', () => {
        this._atlasKey = '';
        this._buildAtlases();
        this._draw();
      });
      this.resize();
    }

    get running() { return this._running; }
    get theme() { return this._theme; }
    get intensity() { return this._intensity; }
    get reducedMotion() { return this._reduced; }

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

    // Machines without a usable GPU can't fill a 4K canvas at speed: after two slow seconds, lower the
    // backing resolution a notch. A passing hitch should not blur the rain for good, so try full
    // resolution again after a long smooth stretch, waiting twice as long after each new drop.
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

    setTheme(name) {
      if (!Object.hasOwn(THEMES, name) || name === this._theme) return;
      this._theme = name;
      this._buildAtlases();
      this._draw();
    }

    setIntensity(value) { this._intensity = clampIntensity(value, this._intensity); }

    /** How much of the rain falls, from 0 (none, once the last drops have landed) to 1. */
    setAmount(value, atOnce = false) {
      this._amount = clampIntensity(value, this._amount);
      if (atOnce) this._shown = this._amount;
    }

    setReducedMotion(on) { this._reduced = !!on; }

    resize() {
      const w = Math.max(0, Math.floor(this.canvas.clientWidth || 0));
      const h = Math.max(0, Math.floor(this.canvas.clientHeight || 0));
      if (!w || !h) {
        this.width = this.height = 0; // streams are kept, so a restored window carries on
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
      if (this._empty && !this._amount) return; // dry: nothing to move or to paint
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

    _buildAtlases() {
      if (!this.width) { this._atlasKey = ''; return; }
      const theme = THEMES[this._theme];
      const from = rgb(theme.background), to = rgb(theme.mist);
      for (let i = 0; i < BANDS; i++) this._bands[i] = mix(from, to, (i + 1) / BANDS);

      const key = `${this._theme}|${this._scale}|${this._ratio}`;
      if (key === this._atlasKey) return;
      this._atlasKey = key;
      const head = rgb(theme.head), body = rgb(theme.body), tail = rgb(theme.tail);

      for (const layer of this._layers) {
        const { size, alpha, glow } = layer.spec;
        const px = size * this._scale * this._ratio;
        const pad = Math.ceil(px * glow) + 1;
        const stretch = 1.12; // slightly tall glyphs read as falling
        const sw = Math.ceil(px * 0.62) + pad * 2;
        const sh = Math.ceil(px * 1.2 * stretch) + pad * 2;
        const atlas = this._makeCanvas(sw * CHAR_COUNT, sh * ROWS);
        const g = atlas.getContext('2d');
        g.font = `${size >= 16 ? 500 : 400} ${px}px ${FONT_STACK}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        for (let row = 0; row < ROWS; row++) {
          const t = row / (ROWS - 1); // 0 = head, 1 = end of the tail
          g.fillStyle = row === 0 ? mix(head, body, layer.spec.lands ? 0.08 : 0.4)
            : t < 0.3 ? mix(head, body, 0.45 + t * 1.8) : mix(body, tail, (t - 0.3) / 0.7);
          g.globalAlpha = alpha * (row === 0 ? 1 : 0.94 * (1 - t) + 0.04);
          // The glow is baked in here, once.
          g.shadowColor = theme.body;
          g.shadowBlur = glow && row < GLOW_ROWS ? px * glow * (1 - row / GLOW_ROWS) : 0;
          for (let i = 0; i < CHAR_COUNT; i++) {
            g.setTransform(1, 0, SLANT, stretch, (i + 0.5) * sw, (row + 0.5) * sh);
            g.fillText(String.fromCharCode(FIRST_CHAR + i), 0, 0);
          }
        }
        layer.atlas = atlas;
        layer.sw = sw;
        layer.sh = sh;
        layer.ox = sw / 2;
        layer.oy = sh / 2;
        layer.trim = pad - 1; // empty margin around glyphs without glow
      }
    }

    _fitPools() {
      const fresh = !this._refW;
      const kx = fresh ? 1 : this.width / this._refW;
      const ky = fresh ? 1 : this.height / this._refH;
      for (const layer of this._layers) {
        const { size, fill } = layer.spec;
        layer.cell = size * this._scale * 1.06;
        layer.laneW = size * this._scale * 0.78;
        const lanes = Math.max(1, Math.ceil((this.width + SLANT * this.height) / layer.laneW));
        // Tall windows need more streams per lane to look equally wet.
        const tall = clamp(this.height / (800 * this._scale), 0.6, 2.5);
        const count = Math.max(1, Math.round(lanes * fill * tall));
        const old = layer.streams;
        layer.lanes = new Uint8Array(lanes);
        layer.streams = Array.from({ length: count }, (_, i) => old[i] || {
          active: false, fade: 0, lane: -1, x: 0, y: 0, v: 0, len: 0, bright: 0, ground: 0,
          landed: false, mutate: 0, glyphs: new Uint8Array(MAX_GLYPHS),
        });
        const live = Math.round(count * this._density);
        layer.streams.forEach((s, i) => {
          if (i < old.length) {
            if (!s.active) return;
            s.x = (s.x + SLANT * s.y) * kx - SLANT * s.y * ky; // keep the on-screen place
            s.y *= ky;
            s.ground *= ky;
            s.lane = clamp(Math.floor((s.x + SLANT * this.height) / layer.laneW), 0, lanes - 1);
            layer.lanes[s.lane]++;
          } else if (i < live) {
            this._spawn(layer, s, true);
          }
        });
      }
      for (const d of this._droplets) d.life = 0;
    }

    // ---- simulation --------------------------------------------------------------------------

    _pickGlyph(position) {
      const r = this._random();
      // position: 0 at the head, 1 at the end of the tail
      if (r < 0.15 + position * 1.3) return THIN[(this._random() * THIN.length) | 0];
      if (r < 0.6 + position * 0.4) return MEDIUM[(this._random() * MEDIUM.length) | 0];
      return FIRST_CHAR + ((this._random() * CHAR_COUNT) | 0);
    }

    // (Re)uses a stream. anywhere: place it as if the rain had been falling for a long time.
    _spawn(layer, s, anywhere) {
      const rnd = this._random;
      const { spec, lanes, cell } = layer;
      let lane = (rnd() * lanes.length) | 0;
      for (let i = 0; i < 6 && lanes[lane]; i++) {
        const other = (rnd() * lanes.length) | 0;
        if (lanes[other] < lanes[lane]) lane = other;
      }
      lanes[lane]++;
      s.lane = lane;
      // x is where the path crosses the top edge; paths drift right, so lanes start left of the window.
      s.x = (lane + 0.5 + (rnd() - 0.5) * 0.5) * layer.laneW - SLANT * this.height;
      // Squaring favours short streams with a few long ones, as in real rain.
      const pick = rnd();
      s.len = Math.round(lerp(spec.len[0], spec.len[1], pick * pick * 0.6 + pick * 0.4));
      s.v = spec.speed * this._scale * (1 + (rnd() * 2 - 1) * spec.vary);
      s.bright = (rnd() * rnd() * 5) | 0; // some streams are a few rows dimmer
      s.ground = spec.lands ? this.height * (1 - 0.01 - rnd() * 0.085) : this.height + cell;
      const gap = this.height * 0.45;
      s.y = anywhere ? lerp(-gap, s.ground + s.len * cell, rnd()) : -rnd() * gap;
      s.landed = s.y >= s.ground;
      s.mutate = rnd() * 0.8;
      s.fade = 1;
      s.active = true;
      for (let i = 0; i < s.len; i++) s.glyphs[i] = this._pickGlyph(i / s.len);
    }

    _release(layer, s) {
      s.active = false;
      layer.lanes[s.lane]--;
    }

    _splash(x, y, near) {
      const rnd = this._random;
      const k = this._scale * (near ? 1 : 0.75);
      const n = (near ? 3 : 2) + ((rnd() * 2) | 0);
      for (let i = 0; i <= n; i++) {
        const d = this._droplets[this._nextDroplet];
        this._nextDroplet = (this._nextDroplet + 1) % MAX_DROPLETS;
        d.ring = i === n; // the last one is the ripple left on the ground
        const side = i % 2 ? 1 : -1;
        d.x = x;
        d.y = y;
        d.ground = y + 2 * k;
        d.vx = side * (14 + rnd() * 38) * k;
        d.vy = -(50 + rnd() * 62) * k;
        d.span = d.life = d.ring ? 0.75 + rnd() * 0.3 : 0.45 + rnd() * 0.3;
        d.code = SPLASH[(rnd() * SPLASH.length) | 0];
      }
    }

    _advance(dt) {
      const ease = 1 - Math.exp(-dt / 0.9);
      this._density += (densityFor(this._intensity, this._reduced) - this._density) * ease;
      this._speed += (speedFor(this._intensity, this._reduced) - this._speed) * ease;
      this._shown += (this._amount - this._shown) * (1 - Math.exp(-dt / 1.5));
      if (Math.abs(this._amount - this._shown) < 0.004) this._shown = this._amount;
      const rnd = this._random;
      let falling = 0;

      for (let l = 0; l < this._layers.length; l++) {
        const layer = this._layers[l];
        const live = Math.round(layer.streams.length * this._density * this._shown);
        for (let i = 0; i < layer.streams.length; i++) {
          const s = layer.streams[i];
          if (!s.active) {
            if (i < live) this._spawn(layer, s, false);
            continue;
          }
          if (i >= live) { // surplus after the rain eased off: melt away mid-fall
            s.fade -= dt / 1.8;
            if (s.fade <= 0) { this._release(layer, s); continue; }
          } else if (s.fade < 1) {
            s.fade = Math.min(1, s.fade + dt / 1.8);
          }
          falling++;
          s.y += s.v * this._speed * dt;
          if (!s.landed && s.y >= s.ground) {
            s.landed = true;
            if (layer.spec.lands && !this._reduced && s.fade === 1 && rnd() < 0.8) {
              this._splash(s.x + SLANT * s.ground, s.ground, l === this._layers.length - 1);
            }
          }
          if (s.y - s.len * layer.cell > s.ground) {
            this._release(layer, s);
            if (i < live) this._spawn(layer, s, false);
            continue;
          }
          s.mutate -= dt;
          if (s.mutate <= 0) { // never the head: a changing bright glyph would flicker
            s.mutate = 0.25 + rnd() * 1.1;
            const g = 2 + ((rnd() * (s.len - 2)) | 0);
            s.glyphs[g] = this._pickGlyph(g / s.len);
          }
        }
      }

      const gravity = 330 * this._scale;
      for (let i = 0; i < MAX_DROPLETS; i++) {
        const d = this._droplets[i];
        if (d.life <= 0) continue;
        falling++;
        d.life -= dt;
        if (d.ring) continue;
        d.vy += gravity * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        if (d.y > d.ground) { d.y = d.ground; d.vx = d.vy = 0; }
      }
      this._empty = falling === 0; // the frame drawn after this one clears the canvas
    }

    // ---- drawing -----------------------------------------------------------------------------

    _draw() {
      if (!this.width) return;
      const ctx = this.ctx;
      const ratio = this._ratio;
      ctx.globalAlpha = 1;
      const bw = this.canvas.width, bh = this.canvas.height;
      if (this._overlay) {
        ctx.clearRect(0, 0, bw, bh);
      } else {
        ctx.fillStyle = THEMES[this._theme].background;
        ctx.fillRect(0, 0, bw, bh);
        const mistTop = Math.floor(bh * MIST_TOP);
        const band = (bh - mistTop) / BANDS;
        for (let i = 0; i < BANDS; i++) {
          const y0 = mistTop + Math.floor(i * band);
          ctx.fillStyle = this._bands[i];
          ctx.fillRect(0, y0, bw, mistTop + Math.floor((i + 1) * band) - y0);
        }
      }

      for (let l = 0; l < this._layers.length; l++) {
        const layer = this._layers[l];
        const { atlas, sw, sh, ox, oy, trim, cell, streams } = layer;
        const lands = layer.spec.lands;
        const top = -cell;
        // Fast layers snap to whole pixels (crisp); slow ones need fractional positions to glide.
        const snap = layer.spec.speed * this._scale * ratio * this._speed > 200;
        for (let i = 0; i < streams.length; i++) {
          const s = streams[i];
          if (!s.active) continue;
          ctx.globalAlpha = s.fade;
          // The stream shifts sideways as one piece, so its glyphs never wobble against each other.
          const headX = Math.round((s.x + SLANT * s.y) * ratio - ox);
          for (let g = 0; g < s.len; g++) {
            const y = s.y - g * cell;
            if (y < top) break;
            if (y > s.ground) continue;
            let row = g === 0 ? s.bright : 1 + s.bright + ((g / s.len) * (ROWS - 1 - s.bright)) | 0;
            if (lands) { // soften the last stretch above the ground instead of cutting glyphs off
              const near = (s.ground - y) / cell;
              if (near < 1) row += ((1 - near) * 9) | 0;
            }
            if (row >= ROWS) row = ROWS - 1;
            const dy = y * ratio - oy;
            const m = row < GLOW_ROWS ? 0 : trim;
            ctx.drawImage(atlas, (s.glyphs[g] - FIRST_CHAR) * sw + m, row * sh + m, sw - 2 * m, sh - 2 * m,
              headX - Math.round(g * cell * SLANT * ratio) + m, (snap ? Math.round(dy) : dy) + m, sw - 2 * m, sh - 2 * m);
          }
        }
      }

      const layer = this._layers[2];
      for (let i = 0; i < MAX_DROPLETS; i++) {
        const d = this._droplets[i];
        if (d.life <= 0) continue;
        const left = d.life / d.span; // 1 -> 0
        if (d.ring) {
          // An "o" that opens into a widening, fading "-   -".
          if (left > 0.72) {
            ctx.globalAlpha = 0.7;
            this._glyph(layer, 111, 6, d.x, d.ground);
          } else {
            ctx.globalAlpha = 0.9 * left;
            const spread = (4 + (0.72 - left) * 17) * this._scale;
            this._glyph(layer, 45, 5, d.x - spread, d.ground);
            this._glyph(layer, 45, 5, d.x + spread, d.ground);
          }
        } else {
          ctx.globalAlpha = Math.min(1, left * 1.8);
          this._glyph(layer, d.code, 3, d.x, d.y);
        }
      }
      ctx.globalAlpha = 1;
    }

    _glyph(layer, code, row, x, y) {
      const { sw, sh } = layer;
      this.ctx.drawImage(layer.atlas, (code - FIRST_CHAR) * sw, row * sh, sw, sh,
        x * this._ratio - layer.ox, y * this._ratio - layer.oy, sw, sh);
    }
  }

  AsciiRain.THEMES = THEMES;
  // Pure helpers, exposed for tests.
  AsciiRain.internals = {
    LAYERS, THIN, MEDIUM, SPLASH, MAX_DT, MAX_DPR, MAX_BACKING_PIXELS, MAX_DROPLETS, MAX_GLYPHS,
    clampDt, clampIntensity, densityFor, speedFor, scaleFor,
  };

  root.AsciiRain = AsciiRain;
  if (typeof module !== 'undefined') module.exports = AsciiRain;
})(globalThis);
