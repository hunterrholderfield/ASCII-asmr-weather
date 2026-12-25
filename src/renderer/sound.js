'use strict';
/*
 * RainSound: soft rain, synthesized entirely in code (no recordings).
 *
 *   body    warm filtered noise: distant rain          \  seamless loops, each
 *   air     brighter, quieter noise: the hiss of it     | crossfading to a random place
 *   patter  hundreds of tiny drops per second           | every few seconds, so there is
 *   patter2 a denser layer, brought in by intensity    /   no repeat to notice
 *   live    randomly scheduled near drops and soft, rounder drips
 *
 * All of it goes through a short dark room, a gentle lowpass and a safety limiter.
 *
 * The render* functions are pure. RainSound.buildGraph() accepts any
 * BaseAudioContext, so an OfflineAudioContext renders exactly what the app plays.
 */
(function (root) {
  const TAU = Math.PI * 2;
  const SAMPLE_RATE = 48000;

  const clamp01 = (x, fallback = 0) => {
    const n = Number(x);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
  };
  const lerp = (a, b, t) => a + (b - a) * t;

  /** Small seeded generator (mulberry32) returning floats in [0, 1). */
  function createRandom(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function onePole(cutoff, sampleRate) {
    return 1 - Math.exp((-TAU * cutoff) / sampleRate);
  }

  /** Remove any offset, then scale to a target RMS. In place. */
  function normalizeRms(data, rms) {
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i];
    const mean = sum / data.length;
    let power = 0;
    for (let i = 0; i < data.length; i++) {
      data[i] -= mean;
      power += data[i] * data[i];
    }
    const scale = power > 0 ? rms / Math.sqrt(power / data.length) : 0;
    for (let i = 0; i < data.length; i++) data[i] *= scale;
    return data;
  }

  /**
   * One channel of a seamlessly looping bed of soft noise.
   * The filters run over the end of the loop before the start is written, so
   * they are already in the state the loop leaves them in: there is no seam.
   * Channels 0 and 1 share part of their noise; `width` 0 is mono, 1 is unrelated.
   */
  function renderBed({
    sampleRate = SAMPLE_RATE, seconds = 9, seed = 1, channel = 0,
    lowCut = 150, highCut = 900, width = 0.7, rms = 0.1,
  } = {}) {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    const own = createRandom(seed + 7919 * (channel + 1));
    const shared = createRandom(seed);
    const ownGain = Math.sqrt(clamp01(width));
    const sharedGain = Math.sqrt(1 - clamp01(width));
    const noise = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      noise[i] = ownGain * (own() * 2 - 1) + sharedGain * (shared() * 2 - 1);
    }
    const lp = onePole(highCut, sampleRate);
    const hp = onePole(lowCut, sampleRate);
    // Three leaky integrators approximate pink noise.
    const pinkA = onePole(20, sampleRate);
    const pinkB = onePole(370, sampleRate);
    const pinkC = onePole(4200, sampleRate);
    let p1 = 0, p2 = 0, p3 = 0, l1 = 0, l2 = 0, h1 = 0, h2 = 0;
    const out = new Float32Array(n);
    const warmup = Math.min(n, Math.round(0.4 * sampleRate));
    for (let i = -warmup; i < n; i++) {
      const w = noise[i < 0 ? i + n : i];
      p1 += pinkA * (w - p1);
      p2 += pinkB * (w - p2);
      p3 += pinkC * (w - p3);
      let x = p1 * 16 + p2 * 4 + p3 * 1.1 + w * 0.12;
      h1 += hp * (x - h1); x -= h1;
      h2 += hp * (x - h2); x -= h2;
      l1 += lp * (x - l1);
      l2 += lp * (l1 - l2);
      if (i >= 0) out[i] = l2;
    }
    return normalizeRms(out, rms);
  }

  /**
   * One channel of a seamlessly looping field of tiny drops. Each is a heavily
   * damped blip of only a few cycles, so it reads as a tap and never as a note.
   * Drops that cross the end of the loop carry on at its beginning.
   */
  function renderPatter({
    sampleRate = SAMPLE_RATE, seconds = 11, seed = 1, channel = 0,
    density = 200, lowPitch = 1300, highPitch = 9000, rms = 0.05,
  } = {}) {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    const random = createRandom(seed);
    const out = new Float32Array(n);
    const count = Math.round(seconds * density);
    for (let d = 0; d < count; d++) {
      // Always draw the same numbers for both channels.
      const at = random() * n;
      const pitch = lowPitch * Math.pow(highPitch / lowPitch, random());
      const cycles = 1 + 1.6 * random();
      const near = random();
      const pan = random() * 2 - 1;
      const sign = random() < 0.5 ? -1 : 1;

      // Mostly faint, some nearer. None may stand out, or its return would give the
      // loop away; the live drops, which never repeat, supply the prominent ones.
      const level = (0.3 + 0.7 * near * near) * Math.pow(lowPitch / pitch, 0.35);
      const side = channel === 0 ? -pan : pan;
      const gain = sign * level * Math.sin((Math.PI / 4) * (1 + 0.85 * side));
      const delay = side < 0 ? -side * 0.0004 * sampleRate : 0; // the far ear hears it later

      const tau = (cycles / pitch) * sampleRate;
      const length = Math.min(n, Math.ceil(tau * 7));
      const r = Math.exp(-1 / tau);
      const w = (TAU * pitch) / sampleRate;
      const a1 = 2 * r * Math.cos(w);
      const a2 = -r * r;
      let y1 = 0;
      let y2 = -gain * Math.sin(w) / r; // so the blip starts from zero
      let index = Math.floor(at + delay) % n;
      const soften = 1 - Math.exp(-1 / (0.00006 * sampleRate));
      let smooth = 0;
      for (let i = 0; i < length; i++) {
        const y = a1 * y1 + a2 * y2;
        y2 = y1;
        y1 = y;
        smooth += soften * (y - smooth);
        out[index] += smooth;
        if (++index === n) index = 0;
      }
    }
    return normalizeRms(out, rms);
  }

  function finishDrop(out, sampleRate) {
    const n = out.length;
    const fade = Math.min(n, Math.round(0.006 * sampleRate));
    for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade;
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
    if (peak > 0) for (let i = 0; i < n; i++) out[i] /= peak;
    return out;
  }

  /** One nearby raindrop: a short, soft tap with a small splash. Mono, peak 1. */
  function renderDroplet({ sampleRate = SAMPLE_RATE, seed = 1 } = {}) {
    const random = createRandom(seed);
    const out = new Float32Array(Math.round(0.045 * sampleRate));
    const pitch = 700 * Math.pow(4, random());
    const tau = (1.4 + 1.8 * random()) / pitch;
    const splashTau = 0.003 + 0.004 * random();
    const splash = 0.25 + 0.35 * random();
    const attack = 0.0007;
    const lp = onePole(2600, sampleRate);
    let noise = 0;
    let soft = 0; // filtered twice, or the splash would sound like a click
    for (let i = 0; i < out.length; i++) {
      const t = i / sampleRate;
      noise += lp * (random() * 2 - 1 - noise);
      soft += lp * (noise - soft);
      const rise = 1 - Math.exp(-t / attack);
      out[i] = rise * (Math.sin(TAU * pitch * t) * Math.exp(-t / tau)
        + splash * 2.8 * soft * Math.exp(-t / splashTau));
    }
    return finishDrop(out, sampleRate);
  }

  /**
   * One rounder drip, as when a drop lands in a little water: a small bubble
   * whose pitch rises slightly as it dies away. Mono, peak 1.
   */
  function renderDrip({ sampleRate = SAMPLE_RATE, seed = 1 } = {}) {
    const random = createRandom(seed);
    const out = new Float32Array(Math.round(0.2 * sampleRate));
    const pitch = 420 * Math.pow(2.5, random());
    const rise = 0.08 + 0.14 * random();
    const tau = 0.011 + 0.013 * random();
    const echoAt = 0.03 + 0.035 * random();
    const echoLevel = random() < 0.5 ? 0.15 + 0.2 * random() : 0;
    const lp = onePole(1800, sampleRate);
    let noise = 0;
    let soft = 0;
    let phase = 0;
    let echoPhase = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sampleRate;
      const f = pitch * (1 + rise * (1 - Math.exp(-t / 0.03)));
      phase += (TAU * f) / sampleRate;
      noise += lp * (random() * 2 - 1 - noise);
      soft += lp * (noise - soft);
      let y = (1 - Math.exp(-t / 0.0022)) * Math.sin(phase) * Math.exp(-t / tau);
      y += (1 - Math.exp(-t / 0.001)) * 0.5 * soft * Math.exp(-t / 0.007);
      if (t > echoAt) {
        const e = t - echoAt;
        echoPhase += (TAU * f * 1.27) / sampleRate;
        y += echoLevel * (1 - Math.exp(-e / 0.002)) * Math.sin(echoPhase) * Math.exp(-e / (tau * 0.7));
      }
      out[i] = y;
    }
    return finishDrop(out, sampleRate);
  }

  /** One channel of a short, dark room response that gives near drops a place to be. */
  function renderRoom({ sampleRate = SAMPLE_RATE, seconds = 0.55, seed = 1, channel = 0 } = {}) {
    const n = Math.round(seconds * sampleRate);
    const random = createRandom(seed + 104729 * (channel + 1));
    const out = new Float32Array(n);
    const start = Math.round(0.007 * sampleRate);
    let low = 0;
    let rumble = 0;
    const hp = onePole(200, sampleRate);
    for (let i = start; i < n; i++) {
      const t = (i - start) / sampleRate;
      const lp = onePole(600 + 3400 * Math.exp(-t / 0.1), sampleRate);
      low += lp * (random() * 2 - 1 - low);
      rumble += hp * (low - rumble);
      out[i] = (low - rumble) * Math.exp(-t / 0.11) * (1 - i / n);
    }
    return normalizeRms(out, 0.05);
  }

  /** Identity up to 0.7, then bends smoothly so that nothing can exceed 0.95. */
  function renderLimitCurve(points = 4097) {
    const curve = new Float32Array(points);
    const knee = 0.7;
    const room = 0.25;
    for (let i = 0; i < points; i++) {
      const x = (i / (points - 1)) * 2 - 1;
      const a = Math.abs(x);
      const y = a <= knee ? a : knee + room * Math.tanh((a - knee) / room);
      curve[i] = Math.sign(x) * y;
    }
    return curve;
  }

  // Equal power: unrelated material keeps a constant loudness through the crossfade.
  const quarterTurn = (from) => Float32Array.from({ length: 65 }, (_, i) => Math.sin((Math.PI / 2) * Math.abs(from - i / 64)));
  const FADE_IN_CURVE = quarterTurn(0);
  const FADE_OUT_CURVE = quarterTurn(1);

  /** Slider position to gain. Roughly even steps in loudness; 0 is silent. */
  function volumeToGain(volume) {
    const v = clamp01(volume);
    return v * v;
  }

  /** Everything that changes between a light drizzle (0) and full soft rain (1). */
  function mixFor(intensity) {
    const t = clamp01(intensity, 0.5);
    return {
      body: lerp(0.5, 1.15, t),
      air: lerp(0.35, 1.0, t),
      patter: lerp(0.75, 1.0, t),
      patter2: lerp(0.1, 1.0, t),
      dropletRate: lerp(5, 17, t), // per second
      dripRate: lerp(0.35, 0.6, t),
      droplet: lerp(0.17, 0.3, t),
      drip: lerp(0.14, 0.23, t),
      cutoff: lerp(9000, 12500, t),
    };
  }

  const LAYERS = [
    { name: 'body', render: renderBed, seconds: 6.637, lowCut: 190, highCut: 1500, width: 0.7, rms: 0.038 },
    { name: 'air', render: renderBed, seconds: 6.211, lowCut: 700, highCut: 7500, width: 0.85, rms: 0.026 },
    { name: 'patter', render: renderPatter, seconds: 11.273, density: 350, rms: 0.02 },
    { name: 'patter2', render: renderPatter, seconds: 8.269, density: 800, rms: 0.023 },
  ];
  const CROSSFADE = 1.2; // seconds
  const DROPLETS = 20;
  const DRIPS = 14;

  /** Generator doing the rendering in small pieces; each yield is a safe pause. */
  function* renderAssets(sampleRate, seed) {
    const assets = { sampleRate, layers: {}, droplets: [], drips: [], room: [] };
    for (let k = 0; k < LAYERS.length; k++) {
      const { name, render, ...options } = LAYERS[k];
      const channels = [];
      for (let channel = 0; channel < 2; channel++) {
        channels.push(render({ ...options, sampleRate, channel, seed: seed + 1000 * (k + 1) }));
        yield;
      }
      assets.layers[name] = channels;
    }
    for (let i = 0; i < DROPLETS; i++) {
      assets.droplets.push(renderDroplet({ sampleRate, seed: seed + 5000 + i }));
      if (i % 5 === 4) yield;
    }
    for (let i = 0; i < DRIPS; i++) {
      assets.drips.push(renderDrip({ sampleRate, seed: seed + 6000 + i }));
      if (i % 4 === 3) yield;
    }
    yield;
    for (let channel = 0; channel < 2; channel++) assets.room.push(renderRoom({ sampleRate, seed: seed + 7000, channel }));
    return assets;
  }

  /** Let the page paint and handle input. Unlike setTimeout, not throttled in the background. */
  function breathe() {
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        resolve();
      };
      port2.postMessage(0);
    });
  }

  /** Random times of independent events, produced on demand. */
  class DropClock {
    constructor(random) {
      this.random = random;
      this.next = null;
    }

    /**
     * Event times before `until`. If the caller was held up past the next event,
     * the missed ones are dropped rather than returned all at once.
     */
    take(now, until, rate) {
      const gap = () => -Math.log(1 - this.random()) / rate;
      if (this.next === null || this.next < now) this.next = now + gap();
      const times = [];
      while (this.next < until) {
        times.push(this.next);
        this.next += gap();
      }
      return times;
    }
  }

  function toBuffer(ctx, channels, sampleRate) {
    const buffer = ctx.createBuffer(channels.length, channels[0].length, sampleRate);
    channels.forEach((data, i) => buffer.copyToChannel(data, i));
    return buffer;
  }

  /** The complete sound on any BaseAudioContext. Silent until fadeTo(1, ...). */
  function buildGraph(ctx, assets, { volume = 0.6, intensity = 0.5, seed = 1 } = {}) {
    const random = createRandom(seed + 9000);
    const gainNode = (value) => {
      const node = ctx.createGain();
      node.gain.value = value;
      return node;
    };
    const glide = (param, value, tau) => param.setTargetAtTime(value, ctx.currentTime, tau);

    let mix = mixFor(intensity);

    // drops and beds -> tone -> compressor -> limiter -> fade -> volume -> out
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = mix.cutoff;
    tone.Q.value = -3; // dB for a lowpass: no bump at the corner
    const squeeze = ctx.createDynamicsCompressor();
    squeeze.threshold.value = -9;
    squeeze.knee.value = 6;
    squeeze.ratio.value = 12;
    squeeze.attack.value = 0.003;
    squeeze.release.value = 0.3;
    const limit = ctx.createWaveShaper();
    limit.curve = renderLimitCurve();
    const fade = gainNode(0);
    const master = gainNode(volumeToGain(volume));
    tone.connect(squeeze).connect(limit).connect(fade).connect(master).connect(ctx.destination);

    const near = gainNode(1);
    near.connect(tone);
    const room = ctx.createConvolver();
    room.buffer = toBuffer(ctx, assets.room, assets.sampleRate);
    near.connect(room).connect(gainNode(0.5)).connect(tone);

    const voices = new Set();
    /** Track a source and take its whole chain out of the graph when it ends. */
    function release(source, ...rest) {
      voices.add(source);
      source.onended = () => {
        for (const node of [source, ...rest]) node.disconnect();
        voices.delete(source);
      };
    }

    const layers = {};
    for (const { name } of LAYERS) {
      const level = gainNode(mix[name]);
      // Each layer swells and settles by itself, slowly and never in step.
      const swell = gainNode(1);
      for (const [slow, fast, depth] of [[0.017, 0.035, 0.13], [0.05, 0.11, 0.08]]) {
        const wave = ctx.createOscillator();
        wave.frequency.value = lerp(slow, fast, random());
        wave.connect(gainNode(random() < 0.5 ? -depth : depth)).connect(swell.gain);
        wave.start();
      }
      level.connect(swell).connect(tone);
      const buffer = toBuffer(ctx, assets.layers[name], assets.sampleRate);
      layers[name] = { level, buffer, current: null, next: 0 };
      wander(layers[name], ctx.currentTime);
    }

    /**
     * Crossfade a layer to another random place in its loop. The outgoing source
     * is stopped only here, so if a timer is late the old one simply keeps looping.
     */
    function wander(layer, time) {
      const source = ctx.createBufferSource();
      source.buffer = layer.buffer;
      source.loop = true;
      const gain = gainNode(layer.current ? 0 : 1);
      source.connect(gain).connect(layer.level);
      release(source, gain);
      if (layer.current) {
        gain.gain.setValueCurveAtTime(FADE_IN_CURVE, time, CROSSFADE);
        layer.current.gain.gain.setValueCurveAtTime(FADE_OUT_CURVE, time, CROSSFADE);
        layer.current.source.stop(time + CROSSFADE);
      }
      source.start(time, random() * layer.buffer.duration);
      layer.current = { source, gain };
      layer.next = time + lerp(4, layer.buffer.duration - CROSSFADE, random());
    }

    const droplets = assets.droplets.map((data) => toBuffer(ctx, [data], assets.sampleRate));
    const drips = assets.drips.map((data) => toBuffer(ctx, [data], assets.sampleRate));
    const dropletClock = new DropClock(random);
    const dripClock = new DropClock(random);

    function playDrop(buffers, time, level, spread) {
      const source = ctx.createBufferSource();
      source.buffer = buffers[Math.floor(random() * buffers.length)];
      source.playbackRate.value = lerp(0.84, 1.16, random());
      const gain = gainNode(level);
      const pan = ctx.createStereoPanner();
      pan.pan.value = (random() * 2 - 1) * spread;
      source.connect(gain).connect(pan).connect(near);
      release(source, gain, pan);
      source.start(time);
    }

    return {
      voices,
      /** Queue everything that happens between now and `until` (context time). */
      schedule(until) {
        const now = ctx.currentTime;
        for (const { name } of LAYERS) {
          const layer = layers[name];
          while (layer.next < until) wander(layer, Math.max(layer.next, now + 0.05));
        }
        for (const time of dropletClock.take(now, until, mix.dropletRate)) {
          playDrop(droplets, time, mix.droplet * lerp(0.2, 1, Math.pow(random(), 2.5)), 0.9);
        }
        for (const time of dripClock.take(now, until, mix.dripRate)) {
          playDrop(drips, time, mix.drip * lerp(0.35, 1, random()), 0.7);
        }
      },
      setIntensity(value) {
        mix = mixFor(value);
        for (const { name } of LAYERS) glide(layers[name].level.gain, mix[name], 0.4);
        glide(tone.frequency, mix.cutoff, 0.4);
      },
      setVolume(value) {
        glide(master.gain, volumeToGain(value), 0.04);
      },
      /** Always continues from the present level, so reversing mid-fade cannot click. */
      fadeTo(value, tau) {
        glide(fade.gain, value, tau);
      },
    };
  }

  const FADE_IN_TAU = 0.6; // 96% after 2 s
  const FADE_OUT_TAU = 0.09;
  const SUSPEND_AFTER_MS = 900; // fade-out plus output latency
  const TICK_MS = 250;
  const RESUME_EVERY_TICKS = 6;
  const LOOK_AHEAD = 1.6; // seconds; covers background timers held to one per second

  class RainSound {
    constructor({ volume = 0.6, intensity = 0.5, seed = (Math.random() * 0x7fffffff) | 0 } = {}) {
      this._volume = clamp01(volume, 0.6);
      this._intensity = clamp01(intensity, 0.5);
      this._seed = seed;
      this._graph = null;
      this._building = null;
      this._ticker = null;
      this._suspendTimer = null;
      this.context = null;
      this.running = false;
    }

    /**
     * Begin, or do nothing if already playing. Resolves to true once sound is
     * playing, false if the browser is still holding audio back (call start()
     * again from a click or key press) or stop() was called meanwhile.
     */
    async start() {
      this.running = true;
      clearTimeout(this._suspendTimer);
      this._suspendTimer = null;
      try {
        if (!this.context) {
          this.context = new root.AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' });
        }
        // Ask at once, while a user gesture still counts. This can stay pending
        // for as long as autoplay is blocked, so it is not awaited by itself.
        const resumed = this.context.resume().catch(() => {});
        if (!this._graph) {
          this._building = this._building || this._build();
          await this._building;
        }
        if (!this.running) return false;
        this._play();
        await Promise.race([resumed, new Promise((resolve) => setTimeout(resolve, 500))]);
      } catch (error) {
        this._building = null;
        this.running = false;
        throw error;
      }
      return this.running && this.context.state === 'running';
    }

    async _build() {
      const work = renderAssets(this.context.sampleRate, this._seed);
      let step = work.next();
      while (!step.done) {
        await breathe();
        step = work.next();
      }
      await breathe();
      this._graph = buildGraph(this.context, step.value, {
        volume: this._volume, intensity: this._intensity, seed: this._seed,
      });
    }

    _play() {
      if (this._ticker !== null) return;
      this._graph.fadeTo(1, FADE_IN_TAU);
      let stalled = 0;
      const tick = () => {
        // The system suspends the context when the audio output fails, for
        // example when a device goes away. Keep asking for it back.
        stalled = this.context.state === 'running' ? 0 : stalled + 1;
        if (stalled && stalled % RESUME_EVERY_TICKS === 0) this.context.resume().catch(() => {});
        this._graph.schedule(this.context.currentTime + LOOK_AHEAD);
      };
      tick();
      this._ticker = setInterval(tick, TICK_MS);
    }

    stop() {
      if (!this.running) return;
      this.running = false;
      clearInterval(this._ticker);
      this._ticker = null;
      if (this._graph) this._graph.fadeTo(0, FADE_OUT_TAU);
      // A suspended context uses no processor time.
      this._suspendTimer = setTimeout(() => {
        this._suspendTimer = null;
        this.context.suspend().catch(() => {});
      }, SUSPEND_AFTER_MS);
    }

    setVolume(value) {
      this._volume = clamp01(value, this._volume);
      if (this._graph) this._graph.setVolume(this._volume);
    }

    setIntensity(value) {
      this._intensity = clamp01(value, this._intensity);
      if (this._graph) this._graph.setIntensity(this._intensity);
    }
  }

  Object.assign(RainSound, {
    SAMPLE_RATE, LAYERS, DropClock, createRandom, renderBed, renderPatter, renderDroplet, renderDrip,
    renderRoom, renderLimitCurve, renderAssets, volumeToGain, mixFor, buildGraph,
  });

  root.RainSound = RainSound;
  if (typeof module !== 'undefined') module.exports = RainSound;
})(globalThis);
