'use strict';
/*
 * RainSound: soft weather, synthesized entirely in code (no recordings).
 * The scene decides how much of each of its parts is heard:
 *
 *   rain   body     warm filtered noise: distant rain          \  seamless loops, each
 *          air      brighter, quieter noise: the hiss of it     | crossfading to a random place
 *          patter   hundreds of tiny drops per second           | every few seconds, so there is
 *          patter2  a denser layer, brought in by intensity    /   no repeat to notice
 *          live     randomly scheduled near drops and soft, rounder drips
 *   birds  a few songbirds at different distances, each singing its own short
 *          phrases with pauses between them, in the echo of a glade
 *   night  a field of crickets (a loop, wandering like the rain's) and, rarely, an owl
 *   wind   a low breeze and a rustle of leaves, rising and falling in slow gusts
 *   snow   a hush: dark, steady air, the faintest tick of flakes landing and,
 *          now and then, snow sliding off a branch
 *   drips  water falling from eaves and leaves when no rain does: round drips
 *          nearby, at no regular interval, small ones farther off, and damp, still air
 *   cicadas  the drone of a hot afternoon: a few groups, each swelling and fading
 *   frogs  spring peepers, each peeping at its own pitch and pace, and a rare croak
 *   storm  nothing to hear by itself: it holds the thunder ready for thunder()
 *
 * The rain goes through a short dark room and a gentle lowpass; everything
 * then shares a compressor and a safety limiter.
 *
 * The render* functions are pure. A part is rendered only when the scene first
 * asks for it, and is taken out of the graph again once it has been silent for
 * a while. RainSound.buildGraph() accepts any BaseAudioContext, so an
 * OfflineAudioContext renders exactly what the app plays.
 */
(function (root) {
  const TAU = Math.PI * 2;
  const SAMPLE_RATE = 48000;

  const clamp01 = (x, fallback = 0) => {
    const n = Number(x);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  /** 0 to 1 with no corner at either end. */
  const ease = (x) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)));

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

  /**
   * One channel of a short, dark room response that gives near drops a place to be.
   * With a longer decay and more brightness it is the echo of open woodland.
   */
  function renderRoom({
    sampleRate = SAMPLE_RATE, seconds = 0.55, seed = 1, channel = 0,
    decay = 0.11, dark = 600, bright = 3400, settle = 0.1, lowCut = 200,
  } = {}) {
    const n = Math.round(seconds * sampleRate);
    const random = createRandom(seed + 104729 * (channel + 1));
    const out = new Float32Array(n);
    const start = Math.round(0.007 * sampleRate);
    let low = 0;
    let rumble = 0;
    const hp = onePole(lowCut, sampleRate);
    for (let i = start; i < n; i++) {
      const t = (i - start) / sampleRate;
      const lp = onePole(dark + bright * Math.exp(-t / settle), sampleRate);
      low += lp * (random() * 2 - 1 - low);
      rumble += hp * (low - rumble);
      out[i] = (low - rumble) * Math.exp(-t / decay) * (1 - i / n);
    }
    return normalizeRms(out, 0.05);
  }

  /**
   * One sung note, added into `out`: a sine whose pitch glides from one frequency
   * to another, with faint overtones and an envelope that has no corners.
   */
  function addNote(out, sampleRate, {
    at = 0, seconds = 0.1, from = 4000, to = 4000, bend = 1, arch = 0, level = 1,
    attack = 0.25, release = 0.4, vibrato = 0, vibratoRate = 30, overtone = 0.08,
  }) {
    const n = Math.max(2, Math.round(seconds * sampleRate));
    const start = Math.round(at * sampleRate);
    // An overtone above the highest representable frequency would fold back down.
    const top = Math.max(from, to) + Math.max(0, arch);
    const second = 2 * top < 0.45 * sampleRate ? overtone : 0;
    const third = 3 * top < 0.45 * sampleRate ? overtone * 0.4 : 0;
    // Pitch and envelope move slowly next to the wave itself: work them out
    // every few samples and go in straight lines between.
    const STEP = 16;
    const ratio = Math.log(to / from);
    const shape = (i) => {
      const u = Math.min(1, i / n);
      let f = from * Math.exp(ratio * (bend === 1 ? u : Math.pow(u, bend))) + arch * Math.sin(Math.PI * u);
      if (vibrato) f *= 1 + vibrato * Math.sin((TAU * vibratoRate * i) / sampleRate);
      return [(TAU * f) / sampleRate, level * ease(u / attack) * ease((1 - u) / release)];
    };
    let [turn, envelope] = shape(0);
    let turnStep = 0;
    let envelopeStep = 0;
    let phase = 0;
    const length = Math.min(n, out.length - start);
    for (let i = 0; i < length; i++) {
      if (i % STEP === 0) {
        const [nextTurn, nextEnvelope] = shape(i + STEP);
        turnStep = (nextTurn - turn) / STEP;
        envelopeStep = (nextEnvelope - envelope) / STEP;
      }
      phase += turn;
      let y = Math.sin(phase);
      if (second) y += second * Math.sin(2 * phase);
      if (third) y += third * Math.sin(3 * phase);
      out[start + i] += envelope * y;
      turn += turnStep;
      envelope += envelopeStep;
    }
  }

  /*
   * How each kind of bird sings. `own` draws what makes one bird itself (its
   * pitch, its pace, its notes) and is the same every time it sings; `random`
   * draws how this one phrase goes. Each returns a list of notes for addNote.
   */
  const BIRDS = {
    /** Cheeps and chirrups, a few at a time, unevenly spaced. */
    sparrow: {
      level: 0.8,
      sing(own, random) {
        const pitch = lerp(3000, 4100, own());
        const seconds = lerp(0.07, 0.11, own());
        const lift = lerp(700, 1500, own());
        const notes = [];
        let at = 0;
        for (let count = 2 + Math.floor(random() * 5); count > 0; count--) {
          notes.push({
            at, seconds, from: pitch * 0.85, to: pitch * 0.72, arch: lift,
            level: lerp(0.55, 1, random()), attack: 0.3, release: 0.5, overtone: 0.12,
          });
          at += seconds;
          if (random() < 0.3) {
            at += 0.03;
            notes.push({
              at, seconds: seconds * 0.7, from: pitch * 0.95, to: pitch * 0.8, arch: lift * 0.5,
              level: lerp(0.4, 0.7, random()), attack: 0.3, release: 0.5, overtone: 0.12,
            });
            at += seconds * 0.7;
          }
          at += lerp(0.16, 0.5, random());
        }
        return notes;
      },
    },
    /** Two or three clear whistled notes, the later ones lower. */
    whistler: {
      level: 0.5,
      sing(own, random) {
        const pitch = lerp(3200, 4000, own());
        const drop = lerp(1.12, 1.26, own());
        const paired = own() < 0.5; // "tea-cher, tea-cher" rather than "fee-bee"
        const seconds = paired ? lerp(0.13, 0.17, own()) : lerp(0.26, 0.4, own());
        const notes = [];
        let at = 0;
        const count = paired ? 2 * (2 + Math.floor(random() * 3)) : 2 + Math.floor(random() * 1.7);
        for (let k = 0; k < count; k++) {
          const high = paired ? k % 2 === 0 : k === 0;
          const f = high ? pitch : pitch / drop;
          notes.push({
            at, seconds: seconds * lerp(0.94, 1.06, random()), from: f * 1.015, to: f * 0.985,
            level: high ? 1 : 0.85, attack: 0.2, release: 0.35, overtone: 0.03,
          });
          at += seconds + (paired ? lerp(0.04, 0.07, random()) : lerp(0.08, 0.14, random()));
          if (paired && !high) at += 0.05;
        }
        return notes;
      },
    },
    /** One quick falling (or rising) note, repeated many times a second. */
    triller: {
      level: 0.65,
      sing(own, random) {
        const pitch = lerp(3800, 5300, own());
        const rate = lerp(11, 19, own());
        const sweep = Math.sqrt(lerp(1.15, 1.4, own()));
        const rising = own() < 0.3;
        const count = Math.max(4, Math.round(lerp(0.6, 1.6, random()) * rate));
        const drift = lerp(-0.04, 0.04, random());
        const notes = [];
        for (let k = 0; k < count; k++) {
          const u = k / (count - 1);
          const p = pitch * (1 + drift * u);
          notes.push({
            at: k / rate, seconds: 0.62 / rate, bend: 0.8,
            from: rising ? p / sweep : p * sweep, to: rising ? p * sweep : p / sweep,
            level: (0.35 + 0.65 * ease(u / 0.35)) * (1 - 0.35 * Math.max(0, (u - 0.8) / 0.2)),
            attack: 0.25, release: 0.45, overtone: 0.06,
          });
        }
        return notes;
      },
    },
    /** A flowing run of varied, sliding notes drawn from the bird's own small set. */
    warbler: {
      level: 0.8,
      sing(own, random) {
        const pitch = lerp(2300, 3100, own());
        const motifs = [];
        for (let k = 0; k < 7; k++) {
          motifs.push({
            seconds: lerp(0.07, 0.22, own()),
            from: pitch * lerp(0.85, 1.8, own()),
            to: pitch * lerp(0.85, 1.8, own()),
            arch: own() < 0.4 ? lerp(-400, 700, own()) : 0,
            vibrato: own() < 0.35 ? lerp(0.02, 0.05, own()) : 0,
            vibratoRate: lerp(25, 45, own()),
            bend: lerp(0.6, 1.6, own()),
            overtone: 0.1,
          });
        }
        const notes = [];
        let at = 0;
        for (let count = 4 + Math.floor(random() * 6); count > 0; count--) {
          const motif = motifs[Math.floor(random() * motifs.length)];
          for (let again = random() < 0.25 ? 2 : 1; again > 0; again--) {
            notes.push({ ...motif, at, level: lerp(0.6, 1, random()) });
            at += motif.seconds + lerp(0.03, 0.1, random());
          }
          if (random() < 0.15) at += 0.2;
        }
        return notes;
      },
    },
    /** Thin, very high notes, sometimes ending in a tiny flourish. */
    tit: {
      level: 0.38,
      sing(own, random) {
        const pitch = lerp(5800, 6800, own());
        const seconds = lerp(0.09, 0.14, own());
        const notes = [];
        let at = 0;
        const count = 3 + Math.floor(random() * 3);
        for (let k = 0; k < count; k++) {
          notes.push({
            at, seconds, from: pitch * 1.03, to: pitch * 0.97,
            level: lerp(0.6, 1, k / (count - 1)), attack: 0.3, release: 0.4, overtone: 0.02,
          });
          at += seconds + lerp(0.07, 0.11, random());
        }
        if (random() < 0.6) {
          for (let k = 0; k < 5; k++) {
            notes.push({
              at: at + k * 0.05, seconds: 0.035, from: pitch * 0.86, to: pitch * 0.72,
              level: 0.8 - 0.08 * k, attack: 0.3, release: 0.5, overtone: 0.02,
            });
          }
        }
        return notes;
      },
    },
    /** Two short notes, a higher and a lower, in an unhurried and uneven alternation. */
    chiffchaff: {
      level: 0.65,
      sing(own, random) {
        const high = lerp(4300, 5200, own());
        const low = high * lerp(0.74, 0.84, own());
        const every = lerp(0.26, 0.34, own());
        const seconds = lerp(0.08, 0.12, own());
        const notes = [];
        let at = 0;
        let up = random() < 0.5;
        for (let count = 4 + Math.floor(random() * 6); count > 0; count--) {
          const f = up ? high : low;
          notes.push({
            at, seconds, from: f * 1.12, to: f * 0.92, bend: 0.6,
            level: lerp(0.7, 1, random()), attack: 0.2, release: 0.5, overtone: 0.07,
          });
          at += every * lerp(0.93, 1.07, random());
          if (random() < 0.75) up = !up;
        }
        return notes;
      },
    },
  };

  /**
   * One phrase of birdsong. `kind` is a name in BIRDS, `voice` picks the
   * individual and `seed` the phrase, so one bird has many phrases that are
   * recognisably its own. Mono, peak 1, silent at both ends.
   */
  function renderBirdPhrase({ sampleRate = SAMPLE_RATE, kind = 'sparrow', voice = 0, seed = 1 } = {}) {
    const bird = BIRDS[kind] || BIRDS.sparrow;
    const notes = bird.sing(createRandom(0x51ed + 7717 * voice), createRandom(seed));
    const end = notes.reduce((max, note) => Math.max(max, note.at + note.seconds), 0);
    const out = new Float32Array(Math.round((end + 0.01) * sampleRate));
    for (const note of notes) addNote(out, sampleRate, note);
    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
    return out;
  }

  /**
   * A distant owl: a few soft, low hoots, the last one longer and quavering.
   * Mono, peak 1, silent at both ends.
   */
  function renderOwl({ sampleRate = SAMPLE_RATE, seed = 1 } = {}) {
    const random = createRandom(seed);
    const pitch = lerp(330, 420, random());
    const hoots = [{ at: 0, seconds: lerp(0.32, 0.42, random()), quaver: 0 }];
    let at = hoots[0].seconds + lerp(0.45, 0.8, random());
    for (let count = Math.floor(random() * 3); count > 0; count--) {
      const seconds = lerp(0.14, 0.22, random());
      hoots.push({ at, seconds, quaver: 0 });
      at += seconds + lerp(0.07, 0.12, random());
    }
    hoots.push({ at, seconds: lerp(0.5, 0.8, random()), quaver: lerp(0.15, 0.3, random()) });
    const last = hoots[hoots.length - 1];
    const out = new Float32Array(Math.round((last.at + last.seconds + 0.01) * sampleRate));
    const lp = onePole(900, sampleRate);
    for (const hoot of hoots) {
      const n = Math.round(hoot.seconds * sampleRate);
      const start = Math.round(hoot.at * sampleRate);
      const level = hoot === last ? 1 : lerp(0.6, 0.9, random());
      let phase = 0;
      let breath = 0;
      for (let i = 0; i < n; i++) {
        const u = i / n;
        const t = i / sampleRate;
        phase += (TAU * pitch * (1 + 0.05 * Math.sin(Math.PI * u) - 0.04 * u)) / sampleRate;
        breath += lp * (random() * 2 - 1 - breath);
        const envelope = ease(u / 0.25) * ease((1 - u) / 0.5)
          * (1 - hoot.quaver * ease(u / 0.3) * (0.5 + 0.5 * Math.sin(TAU * 7.5 * t)));
        out[start + i] += level * envelope
          * (Math.sin(phase) + 0.1 * Math.sin(2 * phase) + 0.03 * Math.sin(3 * phase) + 0.12 * breath);
      }
    }
    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
    return out;
  }

  /**
   * One channel of a seamlessly looping field of crickets. Each one has its own
   * pitch and pace and sings for a part of the loop, coming and going softly;
   * most are far off, so together they shimmer and no single one keeps time.
   * Chirps that cross the end of the loop carry on at its beginning.
   */
  function renderCrickets({
    sampleRate = SAMPLE_RATE, seconds = 12.7, seed = 1, channel = 0, count = 44, rms = 0.02,
  } = {}) {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    const random = createRandom(seed);
    const out = new Float32Array(n);
    for (let k = 0; k < count; k++) {
      // Always draw the same numbers for both channels.
      const at = random() * n;
      const sings = lerp(0.3, 0.85, random()) * seconds;
      const pitch = lerp(4100, 5100, random());
      const stroke = lerp(0.026, 0.036, random()); // seconds from one wing stroke to the next
      const strokes = 2 + Math.floor(random() * 3); // in one chirp
      const every = lerp(0.36, 0.75, random()); // seconds from one chirp to the next
      const near = random();
      const pan = random() * 2 - 1;
      const timing = createRandom(seed + 7919 * (k + 1));

      const side = channel === 0 ? -pan : pan;
      const gain = (0.2 + 0.8 * near * near) * Math.sin((Math.PI / 4) * (1 + 0.85 * side));
      const delay = side < 0 ? -side * 0.0004 * sampleRate : 0;
      // One wing stroke, made once and used for every stroke of this cricket.
      const wing = new Float32Array(Math.min(n, Math.round(stroke * 0.7 * sampleRate)));
      for (let i = 0; i < wing.length; i++) {
        const u = i / wing.length;
        const envelope = Math.sin(Math.PI * u);
        wing[i] = envelope * envelope * Math.sin(((TAU * pitch * i) / sampleRate) * (1 - 0.012 * u));
      }
      const edge = Math.min(1.2, sings / 2);
      for (let t = 0; t < sings; t += every * lerp(0.95, 1.05, timing())) {
        const level = gain * ease(t / edge) * ease((sings - t) / edge);
        for (let s = 0; s < strokes; s++) {
          let index = Math.floor(at + delay + (t + s * stroke) * sampleRate) % n;
          const strokeLevel = level * (s === 0 ? 0.6 : 1);
          for (let i = 0; i < wing.length; i++) {
            out[index] += strokeLevel * wing[i];
            if (++index === n) index = 0;
          }
        }
      }
    }
    return normalizeRms(out, rms);
  }

  /**
   * One channel of a seamlessly looping rustle of leaves: bright noise that
   * flutters, louder and softer many times a second, as leaves do when they
   * turn in moving air. Filters and flutter are settled at the loop point.
   */
  function renderLeaves({
    sampleRate = SAMPLE_RATE, seconds = 7.9, seed = 1, channel = 0,
    lowCut = 1300, highCut = 2800, width = 0.9, rms = 0.02,
  } = {}) {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    const own = createRandom(seed + 7919 * (channel + 1));
    const shared = createRandom(seed);
    const ownGain = Math.sqrt(clamp01(width));
    const sharedGain = Math.sqrt(1 - clamp01(width));
    const noise = new Float32Array(n);
    const stir = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      noise[i] = ownGain * (own() * 2 - 1) + sharedGain * (shared() * 2 - 1);
      stir[i] = (own() * 2 - 1) + (shared() * 2 - 1); // the leaves on both sides stir partly together
    }
    const lp = onePole(highCut, sampleRate);
    const hp = onePole(lowCut, sampleRate);
    const slow = onePole(11, sampleRate);
    const warmup = Math.min(n, Math.round(0.4 * sampleRate));
    const flutter = new Float32Array(n);
    let f1 = 0, f2 = 0, power = 0;
    for (let i = -warmup; i < n; i++) {
      f1 += slow * (stir[i < 0 ? i + n : i] - f1);
      f2 += slow * (f1 - f2);
      if (i >= 0) {
        flutter[i] = Math.abs(f2);
        power += f2 * f2;
      }
    }
    const typical = Math.sqrt(power / n) || 1;
    const out = new Float32Array(n);
    let l1 = 0, l2 = 0, h1 = 0, h2 = 0;
    for (let i = -warmup; i < n; i++) {
      const j = i < 0 ? i + n : i;
      let x = noise[j];
      h1 += hp * (x - h1); x -= h1;
      h2 += hp * (x - h2); x -= h2;
      l1 += lp * (x - l1);
      l2 += lp * (l1 - l2);
      if (i >= 0) {
        const lively = flutter[j] / typical;
        out[i] = l2 * (0.3 + Math.min(3, lively * Math.sqrt(lively)));
      }
    }
    return normalizeRms(out, rms);
  }

  /** Scale so the loudest sample is 1. In place. */
  function normalizePeak(out) {
    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
    return out;
  }

  /**
   * Snow letting go of a branch: a breath of sliding, a low dull thud where it
   * lands and a short soft tail. Mono, peak 1, silent at both ends.
   */
  function renderFlump({ sampleRate = SAMPLE_RATE, seed = 1 } = {}) {
    const random = createRandom(seed);
    const slide = lerp(0.12, 0.3, random()); // seconds before it lands
    const pitch = lerp(62, 95, random());
    const thudTau = lerp(0.05, 0.09, random());
    const tailTau = lerp(0.12, 0.24, random());
    const hiss = lerp(0.3, 0.55, random());
    const lp = onePole(lerp(400, 700, random()), sampleRate);
    const out = new Float32Array(Math.round((slide + 0.9) * sampleRate));
    const fade = 0.15 * sampleRate;
    let n1 = 0, n2 = 0, phase = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sampleRate;
      const e = t - slide;
      n1 += lp * (random() * 2 - 1 - n1);
      n2 += lp * (n1 - n2);
      const rising = ease(t / slide);
      let y = hiss * 5 * n2 * (e < 0 ? 0.5 * rising * rising : (1 - 0.5 * Math.exp(-e / 0.012)) * Math.exp(-e / tailTau));
      if (e >= 0) {
        phase += (TAU * pitch * (1 + 0.6 * Math.exp(-e / 0.03))) / sampleRate;
        y += (1 - Math.exp(-e / 0.008)) * Math.sin(phase) * Math.exp(-e / thudTau);
      }
      out[i] = y * ease((out.length - 1 - i) / fade);
    }
    return normalizePeak(out);
  }

  /**
   * One channel of a distant thunder: low noise that swells in slowly (there
   * is no crack), rolls unevenly through a few later swells and dies away. The
   * swells are the same in both channels; `width` is how unrelated the noise is.
   * It holds nothing above a few hundred Hz, so a low `sampleRate` is enough.
   * Silent at both ends.
   */
  function renderThunder({ sampleRate = SAMPLE_RATE, seed = 1, channel = 0, width = 0.5, rms = 0.08 } = {}) {
    const shape = createRandom(seed);
    const rolls = lerp(4, 9, shape()); // seconds
    const seconds = rolls + 4;
    const n = Math.round(seconds * sampleRate);
    const swells = [{ at: 0, rise: lerp(0.5, 1, shape()), tau: lerp(1.5, 3, shape()), level: 1 }];
    const count = 2 + Math.floor(shape() * 2);
    for (let k = 0; k < count; k++) {
      swells.push({
        at: rolls * lerp(0.15, 0.8, (k + shape()) / count), rise: lerp(0.35, 0.9, shape()),
        tau: lerp(1.3, 2.6, shape()), level: lerp(0.4, 0.9, shape()),
      });
    }
    // The swells move slowly next to the rumble itself: work them out a few
    // hundred times a second and go in straight lines between.
    const STEP = Math.max(1, Math.round(sampleRate / 750));
    const wobble = createRandom(seed + 31);
    const slow = onePole(2.2, sampleRate / STEP);
    const typical = Math.sqrt(slow / 12); // what the wobble's two filters leave of the noise
    let w1 = 0, w2 = 0;
    const shapeAt = (i) => {
      const t = i / sampleRate;
      let envelope = 0;
      for (const swell of swells) {
        const e = t - swell.at;
        if (e > 0) envelope += swell.level * ease(e / swell.rise) ** 2 * Math.exp(-Math.max(0, e - swell.rise) / swell.tau);
      }
      // The rolling: it is never the same from one moment to the next.
      w1 += slow * (wobble() * 2 - 1 - w1);
      w2 += slow * (w1 - w2);
      return envelope * Math.max(0.3, 1 + (0.45 * w2) / typical) * ease((seconds - t) / 3.5);
    };

    const own = createRandom(seed + 7919 * (channel + 1));
    const shared = createRandom(seed + 17);
    const ownGain = Math.sqrt(clamp01(width));
    const sharedGain = Math.sqrt(1 - clamp01(width));
    const deep = onePole(70, sampleRate);
    const hp = onePole(28, sampleRate);
    const out = new Float32Array(n);
    let envelope = shapeAt(0);
    let envelopeStep = 0;
    let lp = 0;
    let d1 = 0, d2 = 0, b1 = 0, b2 = 0, h1 = 0, h2 = 0, power = 0;
    for (let i = 0; i < n; i++) {
      if (i % STEP === 0) {
        envelopeStep = (shapeAt(i + STEP) - envelope) / STEP;
        // The body opens up with each swell and closes again as it passes.
        lp = onePole(90 + 260 * Math.min(1, envelope), sampleRate);
      }
      const x = ownGain * (own() * 2 - 1) + sharedGain * (shared() * 2 - 1);
      d1 += deep * (x - d1);
      d2 += deep * (d1 - d2);
      b1 += lp * (x - b1);
      b2 += lp * (b1 - b2);
      let y = 4 * d2 + b2;
      h1 += hp * (y - h1); y -= h1;
      h2 += hp * (y - h2); y -= h2;
      out[i] = envelope * y;
      power += out[i] * out[i];
      envelope += envelopeStep;
    }
    const scale = power > 0 ? rms / Math.sqrt(power / n) : 0;
    for (let i = 0; i < n; i++) out[i] *= scale;
    return out;
  }

  /**
   * One channel of a seamlessly looping group of cicadas, far off in the heat:
   * each is a narrow band of hiss, buzzing at its own rate. Every buzz fits the
   * loop a whole number of times and the filters are settled at the loop point.
   */
  function renderCicadas({
    sampleRate = SAMPLE_RATE, seconds = 5.3, seed = 1, channel = 0, count = 2,
    lowPitch = 4300, highPitch = 8400, rms = 0.01,
  } = {}) {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    const random = createRandom(seed);
    const out = new Float32Array(n);
    const noise = new Float32Array(n);
    const warmup = Math.min(n, Math.round(0.05 * sampleRate));
    for (let k = 0; k < count; k++) {
      // Always draw the same numbers for both channels.
      const pitch = lowPitch * Math.pow(highPitch / lowPitch, random());
      const q = lerp(4, 8, random());
      const buzz = Math.max(1, Math.round(lerp(95, 210, random()) * (n / sampleRate))) / n; // cycles per sample
      const start = random();
      const near = random();
      const pan = random() * 2 - 1;
      const hiss = createRandom(seed + 7919 * (k + 1));
      for (let i = 0; i < n; i++) noise[i] = hiss() * 2 - 1;

      const side = channel === 0 ? -pan : pan;
      const gain = (0.5 + 0.5 * near) * Math.sin((Math.PI / 4) * (1 + 0.85 * side));
      const delay = side < 0 ? Math.round(-side * 0.0004 * sampleRate) : 0;
      // The same band-pass twice over.
      const w = (TAU * Math.min(pitch, 0.45 * sampleRate)) / sampleRate;
      const alpha = Math.sin(w) / (2 * q);
      const b0 = alpha / (1 + alpha);
      const a1 = (-2 * Math.cos(w)) / (1 + alpha);
      const a2 = (1 - alpha) / (1 + alpha);
      // The buzz as a turning pointer, which needs no sine for each sample.
      const turnC = Math.cos(TAU * buzz);
      const turnS = Math.sin(TAU * buzz);
      let c = Math.cos(TAU * (start - warmup * buzz));
      let s = Math.sin(TAU * (start - warmup * buzz));
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
      let index = (n - warmup + delay) % n;
      for (let i = -warmup; i < n; i++) {
        const x = noise[i < 0 ? i + n : i];
        const y = b0 * (x - x2) - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x;
        const z = b0 * (y - y2) - a1 * z1 - a2 * z2;
        y2 = y1; y1 = y;
        z2 = z1; z1 = z;
        if (i >= 0) {
          const pulse = 0.5 + 0.5 * s;
          out[index] += gain * z * (0.12 + pulse * pulse);
        }
        if (++index === n) index = 0;
        const turned = c * turnC - s * turnS;
        s = s * turnC + c * turnS;
        c = turned;
      }
    }
    return normalizeRms(out, rms);
  }

  /**
   * One peep of a spring peeper: a short whistle that rises. `voice` picks the
   * frog, which decides its pitch and length. Mono, peak 1, silent at both ends.
   */
  function renderPeep({ sampleRate = SAMPLE_RATE, voice = 0 } = {}) {
    const own = createRandom(0xf706 + 7717 * voice);
    const pitch = lerp(2500, 3200, own());
    const seconds = lerp(0.09, 0.15, own());
    const rise = Math.sqrt(lerp(1.08, 1.2, own()));
    const out = new Float32Array(Math.round((seconds + 0.01) * sampleRate));
    addNote(out, sampleRate, {
      at: 0.005, seconds, from: pitch / rise, to: pitch * rise, bend: 0.7, attack: 0.3, release: 0.5, overtone: 0.04,
    });
    return normalizePeak(out);
  }

  /**
   * One croak of a larger frog: a low note broken into a quick run of pulses.
   * Mono, peak 1, silent at both ends.
   */
  function renderCroak({ sampleRate = SAMPLE_RATE, seed = 1 } = {}) {
    const random = createRandom(seed);
    const pitch = lerp(380, 620, random());
    const rate = lerp(28, 45, random()); // pulses per second
    const count = Math.round(lerp(0.25, 0.5, random()) * rate);
    const lift = lerp(0.02, 0.1, random());
    const length = Math.round((0.85 / rate) * sampleRate);
    const out = new Float32Array(Math.round(((count - 1) / rate) * sampleRate) + length + 1);
    for (let k = 0; k < count; k++) {
      const u = count > 1 ? k / (count - 1) : 0.5;
      const level = (0.3 + 0.7 * ease(u / 0.3)) * (0.3 + 0.7 * ease((1 - u) / 0.4));
      const turn = (TAU * pitch * (1 + lift * u)) / sampleRate;
      const start = Math.round((k / rate) * sampleRate);
      for (let i = 0; i < length; i++) {
        const envelope = Math.sin((Math.PI * i) / length);
        const phase = turn * i;
        out[start + i] += level * envelope * envelope
          * (Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.12 * Math.sin(3 * phase));
      }
    }
    return normalizePeak(out);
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

  /** Generator rendering the rain in small pieces; each yield is a safe pause. */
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

  // The birds, nearest first. `far` 0 is close by and 1 well across the garden;
  // a bird sings only while the scene's birds level is above its `above`.
  const FLOCK = [
    { kind: 'sparrow', far: 0.25, pan: -0.35, above: 0 },
    { kind: 'whistler', far: 0.6, pan: 0.6, above: 0.04 },
    { kind: 'warbler', far: 0.4, pan: 0.2, above: 0.1 },
    { kind: 'triller', far: 0.75, pan: -0.75, above: 0.2 },
    { kind: 'chiffchaff', far: 0.85, pan: 0.85, above: 0.35 },
    { kind: 'tit', far: 0.5, pan: -0.1, above: 0.5 },
    { kind: 'sparrow', far: 0.8, pan: 0.45, above: 0.65 },
    { kind: 'warbler', far: 0.9, pan: -0.6, above: 0.8 },
  ];
  const PHRASES = 4; // each bird knows this many
  const OWLS = 3;
  const GLADE = { seconds: 1.4, decay: 0.3, dark: 1200, bright: 5000, settle: 0.3, lowCut: 350 };
  const CRICKETS = { seconds: 12.7, count: 44, rms: 0.0285 };
  const WIND_LAYERS = [
    { name: 'breeze', render: renderBed, seconds: 9.413, lowCut: 90, highCut: 1400, width: 0.8, rms: 0.07 },
    { name: 'leaves', render: renderLeaves, seconds: 7.919, rms: 0.038 },
  ];

  function renderGlade(sampleRate, seed) {
    return [0, 1].map((channel) => renderRoom({ ...GLADE, sampleRate, seed: seed + 8000, channel }));
  }

  function* renderBirdAssets(sampleRate, seed) {
    const assets = { sampleRate, phrases: [], glade: [] };
    for (let voice = 0; voice < FLOCK.length; voice++) {
      const phrases = [];
      for (let k = 0; k < PHRASES; k++) {
        // The voice depends on the seed too: another day, another garden.
        phrases.push(renderBirdPhrase({
          sampleRate, kind: FLOCK[voice].kind, voice: seed + voice, seed: seed + 11000 + 10 * voice + k,
        }));
        yield;
      }
      assets.phrases.push(phrases);
    }
    assets.glade = renderGlade(sampleRate, seed);
    return assets;
  }

  function* renderNightAssets(sampleRate, seed) {
    const assets = { sampleRate, crickets: [], owls: [], glade: [] };
    for (let channel = 0; channel < 2; channel++) {
      assets.crickets.push(renderCrickets({ ...CRICKETS, sampleRate, channel, seed: seed + 12000 }));
      yield;
    }
    for (let i = 0; i < OWLS; i++) assets.owls.push(renderOwl({ sampleRate, seed: seed + 13000 + i }));
    yield;
    assets.glade = renderGlade(sampleRate, seed);
    return assets;
  }

  function* renderWindAssets(sampleRate, seed) {
    const assets = { sampleRate, layers: {} };
    for (let k = 0; k < WIND_LAYERS.length; k++) {
      const { name, render, ...options } = WIND_LAYERS[k];
      const channels = [];
      for (let channel = 0; channel < 2; channel++) {
        if (k || channel) yield;
        channels.push(render({ ...options, sampleRate, channel, seed: seed + 14000 + 1000 * k }));
      }
      assets.layers[name] = channels;
    }
    return assets;
  }

  const SNOW_LAYERS = [
    { name: 'hush', render: renderBed, seconds: 8.117, lowCut: 90, highCut: 420, width: 0.6, rms: 0.025 },
    { name: 'flakes', render: renderPatter, seconds: 9.341, density: 26, lowPitch: 2200, highPitch: 5200, rms: 0.0015 },
  ];
  const FLUMPS = 4;
  // The still, damp air the drips fall through: without it there would be
  // nothing at all between one drip and the next.
  const MIST = { seconds: 7.331, lowCut: 120, highCut: 900, width: 0.75, rms: 0.03 };
  // Small drips all around, too far off to tell apart.
  const TRICKLE = { seconds: 9.719, density: 14, lowPitch: 800, highPitch: 3400, rms: 0.0022 };
  const EAVE_DRIPS = 12;
  const CICADA_GROUPS = [
    { seconds: 5.303, count: 2, rms: 0.017 },
    { seconds: 6.143, count: 2, rms: 0.014 },
    { seconds: 4.789, count: 2, rms: 0.011 },
  ];
  // The peepers, nearest first, as the birds are in FLOCK.
  const PEEPERS = [
    { far: 0.5, pan: 0.3, above: 0 },
    { far: 0.8, pan: -0.6, above: 0.15 },
    { far: 0.65, pan: -0.2, above: 0.35 },
    { far: 0.9, pan: 0.75, above: 0.5 },
    { far: 0.75, pan: 0.5, above: 0.65 },
    { far: 0.95, pan: -0.85, above: 0.8 },
  ];
  const CROAKS = 3;
  const THUNDERS = 5;

  function* renderSnowAssets(sampleRate, seed) {
    const assets = { sampleRate, layers: {}, flumps: [] };
    for (let k = 0; k < SNOW_LAYERS.length; k++) {
      const { name, render, ...options } = SNOW_LAYERS[k];
      const channels = [];
      for (let channel = 0; channel < 2; channel++) {
        channels.push(render({ ...options, sampleRate, channel, seed: seed + 20000 + 1000 * k }));
        yield;
      }
      assets.layers[name] = channels;
    }
    for (let i = 0; i < FLUMPS; i++) assets.flumps.push(renderFlump({ sampleRate, seed: seed + 22000 + i }));
    return assets;
  }

  function* renderDripAssets(sampleRate, seed) {
    const assets = { sampleRate, mist: [], trickle: [], drips: [], room: [] };
    for (let channel = 0; channel < 2; channel++) {
      assets.mist.push(renderBed({ ...MIST, sampleRate, channel, seed: seed + 23500 }));
      yield;
    }
    for (let channel = 0; channel < 2; channel++) {
      assets.trickle.push(renderPatter({ ...TRICKLE, sampleRate, channel, seed: seed + 23000 }));
      yield;
    }
    for (let i = 0; i < EAVE_DRIPS; i++) {
      assets.drips.push(renderDrip({ sampleRate, seed: seed + 24000 + i }));
      if (i % 4 === 3) yield;
    }
    // The room the rain's drops are in.
    for (let channel = 0; channel < 2; channel++) assets.room.push(renderRoom({ sampleRate, seed: seed + 7000, channel }));
    return assets;
  }

  function* renderCicadaAssets(sampleRate, seed) {
    const assets = { sampleRate, groups: [] };
    for (let k = 0; k < CICADA_GROUPS.length; k++) {
      const channels = [];
      for (let channel = 0; channel < 2; channel++) {
        if (k || channel) yield;
        channels.push(renderCicadas({ ...CICADA_GROUPS[k], sampleRate, channel, seed: seed + 25000 + 1000 * k }));
      }
      assets.groups.push(channels);
    }
    return assets;
  }

  function* renderFrogAssets(sampleRate, seed) {
    const assets = { sampleRate, peeps: [], croaks: [], glade: [] };
    // The voice depends on the seed too: another spring, another pond.
    for (let voice = 0; voice < PEEPERS.length; voice++) assets.peeps.push(renderPeep({ sampleRate, voice: seed + voice }));
    yield;
    for (let i = 0; i < CROAKS; i++) {
      assets.croaks.push(renderCroak({ sampleRate, seed: seed + 28000 + i }));
      yield;
    }
    assets.glade = renderGlade(sampleRate, seed);
    return assets;
  }

  /** Thunder is all low, so a quarter of the samples hold it; the context plays it at its own rate. */
  function thunderRate(sampleRate) {
    return Math.min(sampleRate, Math.max(8000, Math.round(sampleRate / 4)));
  }

  function* renderStormAssets(sampleRate, seed) {
    const assets = { sampleRate, thunderRate: thunderRate(sampleRate), thunders: [] };
    for (let i = 0; i < THUNDERS; i++) {
      const channels = [];
      for (let channel = 0; channel < 2; channel++) {
        if (i || channel) yield;
        channels.push(renderThunder({ sampleRate: assets.thunderRate, channel, seed: seed + 29000 + 100 * i }));
      }
      assets.thunders.push(channels);
    }
    return assets;
  }

  /** The parts of a scene, and the generator that renders what each one needs. */
  const PARTS = {
    rain: renderAssets, birds: renderBirdAssets, night: renderNightAssets, wind: renderWindAssets,
    snow: renderSnowAssets, drips: renderDripAssets, cicadas: renderCicadaAssets, frogs: renderFrogAssets,
    storm: renderStormAssets,
  };
  const PART_NAMES = Object.keys(PARTS);
  const DEFAULT_SCENE = { rain: 1, birds: 0, night: 0, wind: 0, snow: 0, drips: 0, cicadas: 0, frogs: 0, storm: 0 };

  /** A scene with every level present and within 0..1; `base` supplies what is missing. */
  function completeScene(scene, base = DEFAULT_SCENE) {
    const complete = {};
    for (const name of PART_NAMES) complete[name] = clamp01(scene && scene[name] != null ? scene[name] : undefined, base[name]);
    return complete;
  }

  // These, and the levels of the crickets and the wind's layers, were chosen by
  // measuring whole scenes, so that a sunny day, a cloudy day and rain are about
  // equally loud and the night a little softer.
  const BIRD_GAIN = 0.36;
  const BIRD_ECHO = 1.4;
  const OWL_GAIN = 0.16;
  // The same was done for these. Snow is meant to be the quietest scene there is.
  const FLUMP_GAIN = 0.07;
  const EAVE_DRIP_GAIN = 0.22;
  const FROG_GAIN = 0.16;
  const FROG_ECHO = 1.2;
  const CROAK_GAIN = 0.5; // next to a peep
  const THUNDER_GAIN = 0.32;

  /** Everything that follows from a scene. More of a part never makes any of it less. */
  function sceneMix(scene) {
    const { rain, birds, night, wind, snow, drips, cicadas, frogs, storm } = completeScene(scene);
    return {
      rain, // 1 is the rain exactly as it is by itself
      birds: BIRD_GAIN * Math.sqrt(birds),
      birdCount: birds > 0 ? FLOCK.filter((bird) => birds > bird.above).length : 0,
      birdPace: birds > 0 ? lerp(0.3, 1, birds) : 0, // 1 is the liveliest: the shortest pauses
      night: Math.pow(night, 0.75),
      owlPace: night > 0 ? lerp(0.4, 1, night) : 0,
      // Up to 0.8 the level is the gain. Above, it is the gusts that grow (see
      // `gale`), so the gain itself rises only half as fast.
      wind: Math.min(wind, 0.8) + 0.5 * Math.max(0, wind - 0.8),
      gale: Math.max(0, (wind - 0.8) / 0.2), // what makes a windy day of it; nothing up to 0.8
      snow: Math.sqrt(snow),
      flumpPace: snow > 0 ? lerp(0.4, 1, snow) : 0,
      drips: Math.sqrt(drips),
      dripPace: drips > 0 ? lerp(0.35, 1, drips) : 0,
      cicadas: Math.pow(cicadas, 0.75),
      frogs: FROG_GAIN * Math.sqrt(frogs),
      frogCount: frogs > 0 ? PEEPERS.filter((frog) => frogs > frog.above).length : 0,
      frogPace: frogs > 0 ? lerp(0.5, 1, frogs) : 0,
      storm, // only keeps the thunder loaded
    };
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

  const SCENE_TAU = 1; // seconds; a change of scene is 95% done after 3 s
  const SLEEP_AFTER = 8; // seconds of silence before a part leaves the graph

  /**
   * The complete sound on any BaseAudioContext. Silent until fadeTo(1, ...).
   * `assets` holds what the parts need, by name ({ rain, birds, night, ... },
   * each as its generator in PARTS returns it), or is the rain's alone. A part
   * without assets is silent until load() brings them; missing() lists those.
   */
  function buildGraph(ctx, assets, { volume = 0.6, intensity = 0.5, seed = 1, scene } = {}) {
    const random = createRandom(seed + 9000);
    const gainNode = (value) => {
      const node = ctx.createGain();
      node.gain.value = value;
      return node;
    };
    const glide = (param, value, tau) => param.setTargetAtTime(value, ctx.currentTime, tau);
    const lowpass = (frequency) => {
      const node = ctx.createBiquadFilter();
      node.type = 'lowpass';
      node.frequency.value = frequency;
      node.Q.value = -3; // dB for a lowpass: no bump at the corner
      return node;
    };

    let mix = mixFor(intensity);
    let wanted = completeScene(scene);
    let levels = sceneMix(wanted);

    // parts -> compressor -> limiter -> fade -> volume -> out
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
    squeeze.connect(limit).connect(fade).connect(master).connect(ctx.destination);

    const voices = new Set();
    /** Track a source and take its whole chain out of the graph when it ends. */
    function release(source, ...rest) {
      voices.add(source);
      source.onended = () => {
        for (const node of [source, ...rest]) node.disconnect();
        voices.delete(source);
      };
    }

    /**
     * A stereo loop that plays into `destination` once wander() has started it.
     * `sway` is how far its level drifts by itself: 1 is the rain's.
     */
    function makeLayer(channels, sampleRate, gain, destination, sway = 1) {
      const level = gainNode(gain);
      // Each layer swells and settles by itself, slowly and never in step.
      const swell = gainNode(1);
      for (const [slow, fast, depth] of [[0.017, 0.035, 0.13], [0.05, 0.11, 0.08]]) {
        const wave = ctx.createOscillator();
        wave.frequency.value = lerp(slow, fast, random());
        wave.connect(gainNode((random() < 0.5 ? -depth : depth) * sway)).connect(swell.gain);
        wave.start();
      }
      level.connect(swell).connect(destination);
      return { level, buffer: toBuffer(ctx, channels, sampleRate), current: null, next: 0 };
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

    function keepWandering(layer, now, until) {
      while (layer.next < until) wander(layer, Math.max(layer.next, now + 0.05));
    }

    /** Stop a layer's loop. Only for a layer that can no longer be heard. */
    function rest(layer) {
      if (!layer.current) return;
      layer.current.source.stop();
      layer.current = null;
    }

    /** Play a buffer once, from `time`, into `destination`. */
    function play(buffer, time, { rate = 1, level = 1, pan = null }, destination) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const chain = [gainNode(level)];
      if (pan !== null) {
        chain.push(ctx.createStereoPanner());
        chain[1].pan.value = pan;
      }
      chain.reduce((from, to) => from.connect(to), source).connect(destination);
      release(source, ...chain);
      source.start(time);
    }

    /** An echo of open woodland: what goes into the returned node comes out of `bus`, later. */
    function makeGlade(part, level, bus) {
      const echo = ctx.createConvolver();
      echo.buffer = toBuffer(ctx, part.glade, part.sampleRate);
      echo.connect(gainNode(level)).connect(bus);
      return echo;
    }

    /*
     * Each builder makes the nodes of one part, all ending in `bus`, and returns
     *   wake(time)            start what always plays
     *   schedule(now, until)  queue what happens in that time
     *   sleep()               stop it all; the part is silent and about to be disconnected
     */
    const builders = {
      rain(part, bus) {
        // drops and beds -> tone -> bus
        const tone = lowpass(mix.cutoff);
        tone.connect(bus);
        const near = gainNode(1);
        near.connect(tone);
        const room = ctx.createConvolver();
        room.buffer = toBuffer(ctx, part.room, part.sampleRate);
        near.connect(room).connect(gainNode(0.5)).connect(tone);

        const layers = {};
        for (const { name } of LAYERS) layers[name] = makeLayer(part.layers[name], part.sampleRate, mix[name], tone);
        const droplets = part.droplets.map((data) => toBuffer(ctx, [data], part.sampleRate));
        const drips = part.drips.map((data) => toBuffer(ctx, [data], part.sampleRate));
        const dropletClock = new DropClock(random);
        const dripClock = new DropClock(random);
        const playDrop = (buffers, time, level, spread) => play(buffers[Math.floor(random() * buffers.length)], time, {
          rate: lerp(0.84, 1.16, random()), level, pan: (random() * 2 - 1) * spread,
        }, near);

        return {
          wake(time) {
            for (const { name } of LAYERS) wander(layers[name], time);
          },
          schedule(now, until) {
            for (const { name } of LAYERS) keepWandering(layers[name], now, until);
            if (!levels.rain) return;
            for (const time of dropletClock.take(now, until, mix.dropletRate)) {
              playDrop(droplets, time, mix.droplet * lerp(0.2, 1, Math.pow(random(), 2.5)), 0.9);
            }
            for (const time of dripClock.take(now, until, mix.dripRate)) {
              playDrop(drips, time, mix.drip * lerp(0.35, 1, random()), 0.7);
            }
          },
          sleep() {
            for (const { name } of LAYERS) rest(layers[name]);
          },
          setIntensity() {
            for (const { name } of LAYERS) glide(layers[name].level.gain, mix[name], 0.4);
            glide(tone.frequency, mix.cutoff, 0.4);
          },
        };
      },

      birds(part, bus) {
        const glade = makeGlade(part, BIRD_ECHO, bus);
        const flock = FLOCK.map(({ kind, far, pan, above }, i) => {
          // The farther a bird, the softer and duller it is and the more of it is echo.
          const air = lowpass(lerp(11000, 4500, far));
          const place = ctx.createStereoPanner();
          place.pan.value = pan;
          air.connect(place);
          place.connect(gainNode(lerp(1, 0.22, far))).connect(bus);
          place.connect(gainNode(lerp(0.3, 0.55, far))).connect(glade);
          return {
            above, air, level: BIRDS[kind].level, next: null, left: 0, last: -1,
            phrases: part.phrases[i].map((data) => toBuffer(ctx, [data], part.sampleRate)),
          };
        });

        return {
          wake() {
            for (const bird of flock) bird.next = null;
          },
          schedule(now, until) {
            const pace = levels.birdPace;
            let singing = 0;
            for (const bird of flock) {
              if (!pace || wanted.birds <= bird.above) {
                bird.next = null;
                continue;
              }
              // Having been away, the nearest bird starts soon and the others drift in.
              if (bird.next === null || bird.next < now) {
                bird.next = now + (singing ? lerp(1, 9, random()) / pace : lerp(0.3, 1, random()));
                bird.left = Math.floor(random() * 3);
              }
              singing++;
              while (bird.next < until) {
                let k = Math.floor(random() * (bird.phrases.length - (bird.last >= 0 ? 1 : 0)));
                if (bird.last >= 0 && k >= bird.last) k++; // never the same phrase twice running
                bird.last = k;
                const rate = lerp(0.97, 1.03, random());
                play(bird.phrases[k], bird.next, { rate, level: bird.level * lerp(0.65, 1, random()) }, bird.air);
                // A few phrases with short pauses, then a longer silence.
                // At a low level it is the silences that grow most.
                const pause = bird.left > 0 ? lerp(1.2, 3.5, random()) / pace : lerp(8, 22, random()) / (pace * pace);
                bird.left = bird.left > 0 ? bird.left - 1 : 1 + Math.floor(random() * 4);
                bird.next += bird.phrases[k].duration / rate + pause;
              }
            }
          },
          sleep() {},
        };
      },

      night(part, bus) {
        const crickets = makeLayer(part.crickets, part.sampleRate, 1, bus);
        const owls = part.owls.map((data) => toBuffer(ctx, [data], part.sampleRate));
        const far = gainNode(1);
        far.connect(gainNode(0.5)).connect(bus);
        far.connect(makeGlade(part, 1, bus));
        let nextOwl = null;

        return {
          wake(time) {
            wander(crickets, time);
            nextOwl = null;
          },
          schedule(now, until) {
            keepWandering(crickets, now, until);
            const pace = levels.owlPace;
            if (!pace) return;
            if (nextOwl === null || nextOwl < now) nextOwl = now + lerp(8, 30, random()) / pace;
            while (nextOwl < until) {
              play(owls[Math.floor(random() * owls.length)], nextOwl, {
                rate: lerp(0.94, 1.06, random()), level: OWL_GAIN * lerp(0.6, 1, random()), pan: lerp(-0.6, 0.6, random()),
              }, far);
              nextOwl += lerp(25, 70, random()) / pace;
            }
          },
          sleep() {
            rest(crickets);
          },
        };
      },

      wind(part, bus) {
        // breeze -> dark \
        //                 gust -> bus      a gust is louder, brighter and has more leaves in it
        // leaves -> stir /
        const gust = gainNode(0.95);
        gust.connect(bus);
        const dark = lowpass(650);
        dark.connect(gust);
        const stir = gainNode(0.5);
        stir.connect(gust);
        const breeze = makeLayer(part.layers.breeze, part.sampleRate, 1, dark, 0.4); // the gusts do the moving
        const leaves = makeLayer(part.layers.leaves, part.sampleRate, 1, stir, 0.4);
        let nextGust = 0;

        return {
          wake(time) {
            wander(breeze, time);
            wander(leaves, time);
            nextGust = time;
          },
          schedule(now, until) {
            keepWandering(breeze, now, until);
            keepWandering(leaves, now, until);
            if (nextGust < now) nextGust = now;
            while (nextGust < until) {
              // Above a level of 0.8 it is a windy day: the gusts go deeper, reach
              // higher and take longer. Up to there `gale` is 0 and changes nothing.
              const { gale } = levels;
              const strength = Math.pow(random(), 1 - 0.25 * gale); // and more of them are strong
              const tau = lerp(0.9, 2.2, random()) * (1 + 0.8 * gale);
              gust.gain.setTargetAtTime(lerp(0.8 - 0.3 * gale, 1.05 + 0.05 * gale, strength), nextGust, tau);
              dark.frequency.setTargetAtTime(lerp(500, 800 + 200 * gale, strength), nextGust, tau);
              stir.gain.setTargetAtTime(lerp(0.25, 1.2 + 0.15 * gale, strength * strength), nextGust, tau);
              nextGust += lerp(2.5, 7, random()) * (1 + 0.6 * gale);
            }
          },
          sleep() {
            rest(breeze);
            rest(leaves);
          },
        };
      },

      snow(part, bus) {
        // Snow takes the echo out of everything, so there is no room here.
        const hush = makeLayer(part.layers.hush, part.sampleRate, 1, bus, 0.3); // steady
        const soft = lowpass(4200);
        soft.connect(bus);
        const flakes = makeLayer(part.layers.flakes, part.sampleRate, 1, soft, 0.6);
        const flumps = part.flumps.map((data) => toBuffer(ctx, [data], part.sampleRate));
        let nextFlump = null;

        return {
          wake(time) {
            wander(hush, time);
            wander(flakes, time);
            nextFlump = null;
          },
          schedule(now, until) {
            keepWandering(hush, now, until);
            keepWandering(flakes, now, until);
            const pace = levels.flumpPace;
            if (!pace) return;
            if (nextFlump === null || nextFlump < now) nextFlump = now + lerp(6, 25, random()) / pace;
            while (nextFlump < until) {
              play(flumps[Math.floor(random() * flumps.length)], nextFlump, {
                rate: lerp(0.85, 1.15, random()), level: FLUMP_GAIN * lerp(0.5, 1, random()), pan: lerp(-0.7, 0.7, random()),
              }, bus);
              nextFlump += lerp(20, 60, random()) / pace;
            }
          },
          sleep() {
            rest(hush);
            rest(flakes);
          },
        };
      },

      drips(part, bus) {
        const near = gainNode(1);
        near.connect(bus);
        const room = ctx.createConvolver();
        room.buffer = toBuffer(ctx, part.room, part.sampleRate);
        near.connect(room).connect(gainNode(0.6)).connect(bus);
        const mist = makeLayer(part.mist, part.sampleRate, 1, bus, 0.5);
        const trickle = makeLayer(part.trickle, part.sampleRate, 1, near);
        const drips = part.drips.map((data) => toBuffer(ctx, [data], part.sampleRate));
        let nextDrip = null;

        return {
          wake(time) {
            wander(mist, time);
            wander(trickle, time);
            nextDrip = null;
          },
          schedule(now, until) {
            keepWandering(mist, now, until);
            keepWandering(trickle, now, until);
            const pace = levels.dripPace;
            if (!pace) return;
            if (nextDrip === null || nextDrip < now) nextDrip = now + lerp(0.2, 1.5, random());
            while (nextDrip < until) {
              const buffer = drips[Math.floor(random() * drips.length)];
              const rate = lerp(0.8, 1.2, random());
              const level = EAVE_DRIP_GAIN * lerp(0.35, 1, random());
              const pan = lerp(-0.8, 0.8, random());
              play(buffer, nextDrip, { rate, level, pan }, near);
              // Sometimes a second drop follows the first off the same leaf.
              if (random() < 0.25) {
                play(buffer, nextDrip + lerp(0.14, 0.4, random()), {
                  rate: rate * lerp(1.02, 1.1, random()), level: level * lerp(0.4, 0.8, random()), pan,
                }, near);
              }
              nextDrip += lerp(1, 4, random()) / pace;
            }
          },
          sleep() {
            rest(mist);
            rest(trickle);
          },
        };
      },

      cicadas(part, bus) {
        // Far off: the air has taken the top away.
        const air = lowpass(9500);
        air.connect(bus);
        const groups = part.groups.map((channels, k) => {
          // Each group swells and fades by itself. The first never quite stops.
          const swell = gainNode(k ? 0.4 : 0.8);
          swell.connect(air);
          return { swell, floor: k ? 0.08 : 0.45, next: 0, layer: makeLayer(channels, part.sampleRate, 1, swell, 0.5) };
        });

        return {
          wake(time) {
            for (const group of groups) {
              wander(group.layer, time);
              group.next = time + lerp(0, 12, random());
            }
          },
          schedule(now, until) {
            for (const group of groups) {
              keepWandering(group.layer, now, until);
              if (group.next < now) group.next = now;
              while (group.next < until) {
                group.swell.gain.setTargetAtTime(lerp(group.floor, 1, random()), group.next, lerp(2.5, 7, random()));
                group.next += lerp(10, 30, random());
              }
            }
          },
          sleep() {
            for (const group of groups) rest(group.layer);
          },
        };
      },

      frogs(part, bus) {
        const glade = makeGlade(part, FROG_ECHO, bus);
        const place = (far, pan) => {
          // As with the birds: the farther off, the softer, the duller and the more echo.
          const air = lowpass(lerp(9000, 4200, far));
          const where = ctx.createStereoPanner();
          where.pan.value = pan;
          air.connect(where);
          where.connect(gainNode(lerp(1, 0.25, far))).connect(bus);
          where.connect(gainNode(lerp(0.3, 0.55, far))).connect(glade);
          return air;
        };
        const peepers = PEEPERS.map(({ far, pan, above }, i) => ({
          above, air: place(far, pan), peep: toBuffer(ctx, [part.peeps[i]], part.sampleRate),
          every: lerp(0.8, 1.3, random()), next: null, left: 0,
        }));
        const croaker = place(0.7, -0.4);
        const croaks = part.croaks.map((data) => toBuffer(ctx, [data], part.sampleRate));
        let nextCroak = null;

        return {
          wake() {
            for (const frog of peepers) frog.next = null;
            nextCroak = null;
          },
          schedule(now, until) {
            const pace = levels.frogPace;
            let peeping = 0;
            for (const frog of peepers) {
              if (!pace || wanted.frogs <= frog.above) {
                frog.next = null;
                continue;
              }
              // Having been away, the nearest frog starts soon and the others join it.
              if (frog.next === null || frog.next < now) {
                frog.next = now + (peeping ? lerp(1, 8, random()) / pace : lerp(0.3, 1, random()));
                frog.left = 8 + Math.floor(random() * 30);
              }
              peeping++;
              while (frog.next < until) {
                play(frog.peep, frog.next, { rate: lerp(0.99, 1.01, random()), level: lerp(0.7, 1, random()) }, frog.air);
                // A long run of peeps, never quite in time, then a rest.
                frog.next += frog.every * lerp(0.93, 1.07, random());
                if (--frog.left <= 0) {
                  frog.next += lerp(3, 12, random()) / pace;
                  frog.left = 12 + Math.floor(random() * 40);
                }
              }
            }
            if (!pace) return;
            if (nextCroak === null || nextCroak < now) nextCroak = now + lerp(4, 15, random()) / pace;
            while (nextCroak < until) {
              const buffer = croaks[Math.floor(random() * croaks.length)];
              const rate = lerp(0.92, 1.08, random());
              let at = nextCroak;
              for (let count = 1 + Math.floor(random() * 3); count > 0; count--) {
                play(buffer, at, { rate, level: CROAK_GAIN * lerp(0.6, 1, random()) }, croaker);
                at += buffer.duration / rate + lerp(0.25, 0.5, random());
              }
              nextCroak = at + lerp(8, 25, random()) / pace;
            }
          },
          sleep() {},
        };
      },

      storm(part) {
        // Nothing plays until thunder() is called, and that goes around the
        // part's own level: thunder that has begun rolls on to its end.
        const thunders = part.thunders.map((channels) => toBuffer(ctx, channels, part.thunderRate));
        const chance = createRandom(seed + 9500); // its own, so thunder disturbs nothing else
        let last = -1;

        return {
          wake() {},
          schedule() {},
          sleep() {},
          thunder(time, strength) {
            let k = Math.floor(chance() * (thunders.length - (last >= 0 ? 1 : 0)));
            if (last >= 0 && k >= last) k++; // never the same one twice running
            last = k;
            const source = ctx.createBufferSource();
            source.buffer = thunders[k];
            source.playbackRate.value = lerp(0.86, 1.14, chance());
            // The farther off, the softer and the darker.
            const level = gainNode(THUNDER_GAIN * strength * lerp(0.8, 1, chance()));
            const dark = lowpass(lerp(140, 700, strength));
            const where = ctx.createStereoPanner();
            where.pan.value = lerp(-0.5, 0.5, chance());
            source.connect(level).connect(dark).connect(where).connect(squeeze);
            release(source, level, dark, where);
            source.start(time);
          },
        };
      },
    };

    const parts = {};

    /** Bring a loaded part to the level the scene wants, in or out of the graph as needed. */
    function follow(name, atOnce = false) {
      const part = parts[name];
      if (!part) return;
      const now = ctx.currentTime;
      const level = part.bus.gain;
      if (levels[name] > 0) {
        if (!part.awake) {
          level.cancelScheduledValues(now);
          level.setValueAtTime(0, now);
          part.bus.connect(squeeze);
          part.wake(now);
          part.awake = true;
        }
        part.sleepAt = Infinity;
      } else if (part.awake && part.sleepAt === Infinity) {
        part.sleepAt = now + SLEEP_AFTER;
      }
      if (atOnce) {
        level.cancelScheduledValues(now);
        level.setValueAtTime(levels[name], now);
      } else {
        glide(level, levels[name], SCENE_TAU);
      }
    }

    /** Give a part its assets. It fades in, or with `atOnce` is there immediately. */
    function load(name, part, atOnce = false) {
      if (parts[name] || !builders[name]) return;
      const bus = gainNode(0);
      parts[name] = { bus, awake: false, sleepAt: Infinity, ...builders[name](part, bus) };
      follow(name, atOnce);
    }

    if (assets) {
      const given = assets.layers ? { rain: assets } : assets;
      for (const name of PART_NAMES) if (given[name]) load(name, given[name], true);
    }

    return {
      voices,
      load,
      /** The parts the scene wants but which have no assets yet, the most wanted first. */
      missing() {
        return PART_NAMES.filter((name) => !parts[name] && wanted[name] > 0).sort((a, b) => wanted[b] - wanted[a]);
      },
      /** The parts that are in the graph and using processor time. */
      awake() {
        return PART_NAMES.filter((name) => parts[name] && parts[name].awake);
      },
      /** Queue everything that happens between now and `until` (context time). */
      schedule(until) {
        const now = ctx.currentTime;
        for (const name of PART_NAMES) {
          const part = parts[name];
          if (!part || !part.awake) continue;
          if (now >= part.sleepAt) {
            part.sleep();
            part.bus.disconnect();
            part.awake = false;
            part.sleepAt = Infinity;
          } else {
            part.schedule(now, until);
          }
        }
      },
      /**
       * One distant thunder, from `time` (context time). `strength` 0.3 is far
       * off and barely there, 1 as near as it comes. False, and nothing is
       * heard, while the storm part has no assets.
       */
      thunder(time = ctx.currentTime, strength = 1) {
        const level = clamp01(strength, 1);
        if (!parts.storm) return false;
        if (level > 0) parts.storm.thunder(Math.max(time, ctx.currentTime), level);
        return true;
      },
      /** Glide to another scene; fields left out keep their level. */
      setScene(next) {
        wanted = completeScene(next, wanted);
        levels = sceneMix(wanted);
        for (const name of PART_NAMES) follow(name);
      },
      setIntensity(value) {
        mix = mixFor(value);
        if (parts.rain) parts.rain.setIntensity();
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
    constructor({ volume = 0.6, intensity = 0.5, scene, seed = (Math.random() * 0x7fffffff) | 0 } = {}) {
      this._volume = clamp01(volume, 0.6);
      this._intensity = clamp01(intensity, 0.5);
      this._scene = completeScene(scene);
      this._seed = seed;
      this._graph = null;
      this._loading = null;
      this._heard = false;
      this._thunders = []; // asked for while the thunder was still being rendered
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
          this._graph = buildGraph(this.context, null, {
            volume: this._volume, intensity: this._intensity, scene: this._scene, seed: this._seed,
          });
        }
        // Wait only for the first part of the scene; the rest join when ready.
        const loading = this._load();
        if (this._graph.awake().length) loading.catch(() => {});
        else await loading;
        if (!this.running) return false;
        this._play();
        await Promise.race([resumed, new Promise((resolve) => setTimeout(resolve, 500))]);
      } catch (error) {
        this.running = false;
        throw error;
      }
      return this.running && this.context.state === 'running';
    }

    /**
     * Render what the scene wants and does not have yet, the most wanted part
     * first. Resolves when that one is in; any others follow behind the sound.
     */
    _load() {
      if (this._loading) return this._loading;
      const name = this._graph.missing()[0];
      if (!name) return Promise.resolve();
      const done = () => {
        this._loading = null;
      };
      this._loading = this._render(name);
      this._loading.then(done, done);
      return this._loading.then(() => {
        if (this.running) this._load().catch(() => {});
      });
    }

    async _render(name) {
      const work = PARTS[name](this.context.sampleRate, this._seed);
      let step;
      do {
        await breathe();
        step = work.next();
      } while (!step.done);
      await breathe();
      // Before anything has been heard there is nothing to glide from.
      this._graph.load(name, step.value, !this._heard);
      if (name !== 'storm') return;
      const waiting = this._thunders;
      this._thunders = [];
      if (this.running) for (const { at, strength } of waiting) this._graph.thunder(at, strength);
    }

    _play() {
      if (this._ticker !== null) return;
      this._heard = true;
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
      this._thunders = [];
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

    /** How hard it rains. The other parts of a scene are not affected. */
    setIntensity(value) {
      this._intensity = clamp01(value, this._intensity);
      if (this._graph) this._graph.setIntensity(this._intensity);
    }

    /**
     * What is heard, each from 0 to 1: { rain, birds, night, wind, snow, drips,
     * cicadas, frogs }, and `storm`, which makes no sound but has the thunder
     * rendered and ready. Fields left out keep their level. Glides over a few
     * seconds; before the first start() it simply decides what the sound begins with.
     */
    setScene(scene) {
      this._scene = completeScene(scene, this._scene);
      if (!this._graph) return;
      this._graph.setScene(this._scene);
      if (this.running) this._load().catch(() => {});
    }

    /**
     * One distant thunder, `delay` seconds from now. `strength` 0.3 is far off
     * and barely there, 1 as near as it comes: still soft, and never a crack.
     * Does nothing while the sound is off. If the scene's `storm` was not set
     * beforehand, this sets it, and the first thunder is late by the time it
     * takes to render.
     */
    thunder({ delay = 0, strength = 1 } = {}) {
      if (!this.running || !this._graph) return;
      const wait = Number(delay);
      const at = this.context.currentTime + (wait > 0 && Number.isFinite(wait) ? wait : 0);
      const level = clamp01(strength, 1);
      if (!level || this._graph.thunder(at, level)) return;
      if (this._thunders.length < 4) this._thunders.push({ at, strength: level });
      this.setScene({ storm: 1 });
    }
  }

  Object.assign(RainSound, {
    SAMPLE_RATE, LAYERS, WIND_LAYERS, FLOCK, BIRDS, PARTS, DropClock, createRandom, renderBed, renderPatter,
    renderDroplet, renderDrip, renderRoom, renderBirdPhrase, renderOwl, renderCrickets, renderLeaves,
    renderLimitCurve, renderAssets, renderBirdAssets, renderNightAssets, renderWindAssets, volumeToGain,
    mixFor, sceneMix, buildGraph,
    SNOW_LAYERS, CICADA_GROUPS, PEEPERS, renderFlump, renderThunder, renderCicadas, renderPeep, renderCroak,
    renderSnowAssets, renderDripAssets, renderCicadaAssets, renderFrogAssets, renderStormAssets, thunderRate,
  });

  root.RainSound = RainSound;
  if (typeof module !== 'undefined') module.exports = RainSound;
})(globalThis);
