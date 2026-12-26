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
  sound.setScene({ rain: 0, birds: 1, wind: 0.25 });
  sound.setScene({ night: 2, wind: 'breezy' });
  sound.setScene();
  sound.stop();
  assert.equal(sound.running, false);
  assert.equal(sound.context, null);
});

for (const [name, render, options] of [
  ['renderBed', RainSound.renderBed, { seconds: 1, rms: 0.05 }],
  ['renderPatter', RainSound.renderPatter, { seconds: 1, rms: 0.02 }],
  ['renderCrickets', RainSound.renderCrickets, { seconds: 1, rms: 0.03 }],
  ['renderLeaves', RainSound.renderLeaves, { seconds: 1, rms: 0.04 }],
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

/** Average pitch of whatever is sounding: upward zero crossings per second, silences left out. */
function pitchOf(x, rate = RATE) {
  const BLOCK = 64;
  const quiet = 0.02 * peak(x);
  let crossings = 0;
  let sounding = 0;
  for (let start = 0; start + BLOCK <= x.length; start += BLOCK) {
    if (peak(x.subarray(start, start + BLOCK)) < quiet) continue;
    sounding += BLOCK;
    for (let i = Math.max(1, start); i < start + BLOCK; i++) if (x[i - 1] < 0 && x[i] >= 0) crossings++;
  }
  return { pitch: crossings / (sounding / rate), sounding: sounding / x.length };
}

test('bird phrases and owls start and end in silence and never jump', () => {
  const renders = Object.keys(RainSound.BIRDS).map((kind) => (seed) => RainSound.renderBirdPhrase({ kind, voice: 3, seed }));
  renders.push((seed) => RainSound.renderOwl({ seed }));
  for (const render of renders) {
    for (let seed = 0; seed < 12; seed++) {
      const phrase = render(seed);
      assert.ok(phrase instanceof Float32Array);
      assert.ok(phrase.every(Number.isFinite));
      assert.ok(Math.abs(peak(phrase) - 1) < 1e-6);
      assert.ok(Math.abs(phrase[0]) < 1e-3);
      assert.ok(Math.abs(phrase[phrase.length - 1]) < 1e-3);
      // No faster than the highest note of any bird (7 kHz) at full level.
      assert.ok(biggestStep(phrase) < 1, `step ${biggestStep(phrase)}`);
      assert.ok(phrase.length > 0.2 * RATE && phrase.length <= 5 * RATE, `${phrase.length / RATE} s`);
      const level = rms(phrase);
      assert.ok(level > 0.05 && level < 0.6, `rms ${level}`);
    }
  }
});

test('birds sing where birds sing, in phrases with gaps', () => {
  for (const kind of Object.keys(RainSound.BIRDS)) {
    for (let voice = 0; voice < 6; voice++) {
      const { pitch, sounding } = pitchOf(RainSound.renderBirdPhrase({ kind, voice, seed: 40 + voice }));
      assert.ok(pitch > 1500 && pitch < 8000, `${kind} ${voice}: ${pitch} Hz`);
      assert.ok(sounding < 0.97, `${kind} ${voice}: sounding ${sounding} of the time`);
    }
  }
});

test('a bird keeps its voice from phrase to phrase, and no two phrases are alike', () => {
  for (const kind of Object.keys(RainSound.BIRDS)) {
    const phrase = (voice, seed) => RainSound.renderBirdPhrase({ kind, voice, seed });
    assert.deepEqual(phrase(1, 5), phrase(1, 5));
    assert.notDeepEqual(phrase(1, 5), phrase(1, 6));
    assert.notDeepEqual(phrase(1, 5), phrase(2, 5));
    const own = [5, 6, 7, 8].map((seed) => pitchOf(phrase(1, seed)).pitch);
    assert.ok(Math.max(...own) / Math.min(...own) < 1.3, `${kind}: ${own}`);
  }
  const pitches = new Set();
  for (let voice = 0; voice < 8; voice++) pitches.add(Math.round(pitchOf(RainSound.renderBirdPhrase({ kind: 'sparrow', voice, seed: 1 })).pitch / 50));
  assert.ok(pitches.size >= 4, 'different sparrows have different pitches');
  assert.ok(RainSound.renderBirdPhrase({ kind: 'no such bird', seed: 1 }).length > 0);
});

test('owls are low, crickets high, leaves bright and a breeze dark', () => {
  for (let seed = 0; seed < 6; seed++) {
    const owl = pitchOf(RainSound.renderOwl({ seed })).pitch;
    assert.ok(owl > 250 && owl < 600, `owl ${owl} Hz`);
    assert.deepEqual(RainSound.renderOwl({ seed }), RainSound.renderOwl({ seed }));
    assert.notDeepEqual(RainSound.renderOwl({ seed }), RainSound.renderOwl({ seed: seed + 1 }));
    const crickets = pitchOf(RainSound.renderCrickets({ seconds: 2, seed })).pitch;
    assert.ok(crickets > 3500 && crickets < 6000, `crickets ${crickets} Hz`);
  }
  const [breeze, leaves] = RainSound.WIND_LAYERS.map(({ name, render, ...options }) => pitchOf(render({ ...options, seconds: 2 })).pitch);
  assert.ok(breeze < 900, `breeze ${breeze} Hz`);
  assert.ok(leaves > 1800 && leaves < 6000, `leaves ${leaves} Hz`);
});

test('crickets shimmer: the field is never silent and never a single beat', () => {
  const field = RainSound.renderCrickets({ seed: 9 });
  const windows = [];
  for (let start = 0; start + RATE / 2 <= field.length; start += RATE / 2) windows.push(rms(field.subarray(start, start + RATE / 2)));
  assert.ok(Math.min(...windows) > 0.25 * Math.max(...windows), `quietest ${Math.min(...windows)}, loudest ${Math.max(...windows)}`);
  assert.ok(peak(field) < 12 * rms(field), `peak ${peak(field) / rms(field)} times rms`);
});

test('a scene has every part, within range, and keeps what it is not told', () => {
  const quiet = RainSound.sceneMix({ rain: 0 });
  assert.equal(RainSound.sceneMix().rain, 1); // by itself it is the rain, as it always was
  assert.equal(RainSound.sceneMix({ birds: 0.5 }).rain, 1);
  for (const key of Object.keys(quiet)) assert.equal(quiet[key], 0, key);
  assert.deepEqual(RainSound.sceneMix({ rain: 7, birds: -1, night: NaN, wind: null }), RainSound.sceneMix({ rain: 1 }));
});

test('more of a part never makes any of it less', () => {
  for (const name of Object.keys(RainSound.PARTS)) {
    let last = RainSound.sceneMix({ rain: 0, [name]: 0 });
    for (let step = 1; step <= 20; step++) {
      const mix = RainSound.sceneMix({ rain: 0, [name]: step / 20 });
      for (const key of Object.keys(mix)) assert.ok(mix[key] >= last[key], `${name} ${step / 20}: ${key}`);
      assert.ok(mix[name] > last[name], `${name} ${step / 20}`);
      last = mix;
    }
  }
  const birds = (level) => RainSound.sceneMix({ birds: level }).birdCount;
  assert.equal(birds(0), 0);
  assert.ok(birds(0.01) >= 1 && birds(0.3) > birds(0.01) && birds(0.3) < birds(1));
  assert.equal(birds(1), RainSound.FLOCK.length);
});

test('every part renders its assets in pieces', () => {
  for (const [name, render] of Object.entries(RainSound.PARTS)) {
    const work = render(8000, 1);
    let pieces = 1;
    let step = work.next();
    while (!step.done) {
      pieces++;
      step = work.next();
    }
    assert.ok(pieces >= 4, `${name}: ${pieces} pieces`);
    assert.equal(step.value.sampleRate, 8000);
  }
});

/** Enough of a BaseAudioContext to build the graph on and see what it starts and stops. */
function fakeContext(sampleRate = 8000) {
  const param = (value = 0) => ({
    value,
    setTargetAtTime(v) { this.value = v; },
    setValueAtTime(v) { this.value = v; },
    cancelScheduledValues() {},
    setValueCurveAtTime() {},
  });
  const node = (extra) => ({ connect: (to) => to, disconnect() {}, ...extra });
  const filter = () => node({ gain: param(1), frequency: param(), Q: param(), pan: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  const ctx = {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: node(),
    loops: new Set(), // looping sources now playing
    shots: 0, // sources started to play once
    buffersAtFirstShot: 0,
    buffers: 0,
    createGain: filter,
    createBiquadFilter: filter,
    createStereoPanner: filter,
    createDynamicsCompressor: filter,
    createWaveShaper: filter,
    createConvolver: filter,
    createOscillator: () => node({ frequency: param(), start() {} }),
    createBuffer(channels, length, rate) {
      ctx.buffers++;
      return { duration: length / rate, copyToChannel() {} };
    },
    createBufferSource() {
      const source = node({
        loop: false,
        playbackRate: param(1),
        start() {
          if (source.loop) ctx.loops.add(source);
          else if (ctx.shots++ === 0) ctx.buffersAtFirstShot = ctx.buffers;
        },
        stop() {
          ctx.loops.delete(source);
          if (source.onended) source.onended();
        },
      });
      return source;
    },
    resume: async () => {},
    suspend: async () => {},
  };
  return ctx;
}

const assetsFor = (name, rate = 8000) => {
  const work = RainSound.PARTS[name](rate, 1);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
};

test('the graph plays the rain alone when given only the rain, as before', () => {
  const ctx = fakeContext();
  const graph = RainSound.buildGraph(ctx, assetsFor('rain'), { seed: 2 });
  assert.deepEqual(graph.awake(), ['rain']);
  assert.deepEqual(graph.missing(), []);
  assert.equal(ctx.loops.size, RainSound.LAYERS.length);
  graph.schedule(1.6);
  assert.ok(ctx.shots > 0);
  graph.setIntensity(1);
  graph.setVolume(0.2);
  graph.fadeTo(1, 0.6);
});

test('a part waits for its assets, the most wanted first, and plays once it has them', () => {
  const ctx = fakeContext();
  const graph = RainSound.buildGraph(ctx, null, { seed: 2, scene: { rain: 0, birds: 1, wind: 0.25 } });
  assert.deepEqual(graph.missing(), ['birds', 'wind']);
  assert.deepEqual(graph.awake(), []);
  graph.schedule(1.6);
  assert.equal(ctx.buffers, 0);
  graph.load('birds', assetsFor('birds'), true);
  assert.deepEqual(graph.missing(), ['wind']);
  assert.deepEqual(graph.awake(), ['birds']);
  graph.schedule(1.6);
  assert.ok(ctx.shots >= 1, 'a bird sings within the first moments');
  graph.load('wind', assetsFor('wind'));
  assert.deepEqual(graph.awake(), ['birds', 'wind']);
  assert.equal(ctx.loops.size, RainSound.WIND_LAYERS.length);
  graph.setScene({ night: 0.5 });
  assert.deepEqual(graph.missing(), ['night']);
});

test('birds keep singing without ever piling up, and more of them at a higher level', () => {
  const sung = (birds) => {
    const ctx = fakeContext();
    const graph = RainSound.buildGraph(ctx, { birds: assetsFor('birds') }, { seed: 3, scene: { rain: 0, birds } });
    for (; ctx.currentTime < 600; ctx.currentTime += 0.25) graph.schedule(ctx.currentTime + 1.6);
    return ctx.shots / 600; // phrases per second
  };
  const [few, some, many] = [0.15, 0.3, 1].map(sung);
  assert.ok(few > 0.01 && few < some && some < many, `${few} ${some} ${many}`);
  assert.ok(some < 0.3, `${some} phrases per second at 0.3`);
  assert.ok(many > 0.3 && many < 1.2, `${many} phrases per second at 1`);
});

test('a silent part schedules nothing, then leaves the graph, and comes back when wanted', () => {
  const ctx = fakeContext();
  const all = Object.fromEntries(Object.keys(RainSound.PARTS).map((name) => [name, assetsFor(name)]));
  const graph = RainSound.buildGraph(ctx, all, { seed: 4, scene: { rain: 0 } });
  for (; ctx.currentTime < 60; ctx.currentTime += 0.25) graph.schedule(ctx.currentTime + 1.6);
  assert.deepEqual(graph.awake(), []);
  assert.equal(ctx.shots, 0);
  assert.equal(ctx.loops.size, 0);

  graph.setScene({ rain: 1, night: 1 });
  assert.deepEqual(graph.awake(), ['rain', 'night']);
  graph.schedule(ctx.currentTime + 1.6);
  assert.ok(ctx.shots > 0);
  assert.equal(ctx.loops.size, RainSound.LAYERS.length + 1);

  graph.setScene({ rain: 0 });
  ctx.currentTime += 2;
  const before = ctx.shots;
  for (let i = 0; i < 12; i++, ctx.currentTime += 0.25) graph.schedule(ctx.currentTime + 1.6);
  assert.deepEqual(graph.awake(), ['rain', 'night'], 'still fading out');
  assert.equal(ctx.shots, before, 'no new drops once the rain is on its way out');

  graph.setScene({ rain: 0.5 }); // changing its mind mid-fade keeps it
  graph.setScene({ rain: 0 });
  ctx.currentTime += 10;
  graph.schedule(ctx.currentTime + 1.6);
  assert.deepEqual(graph.awake(), ['night']);
  assert.equal(ctx.loops.size, 1);

  graph.setScene({ rain: 0.3 });
  assert.deepEqual(graph.awake(), ['rain', 'night']);
  assert.equal(ctx.loops.size, RainSound.LAYERS.length + 1);
});

test('start() waits only for the main part of the scene; the rest and later scenes follow', async () => {
  const contexts = [];
  globalThis.AudioContext = function AudioContext({ sampleRate }) {
    contexts.push(fakeContext(sampleRate));
    return contexts[contexts.length - 1];
  };
  let sound = null;
  const settle = async (done) => {
    for (let i = 0; i < 2000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(done());
  };
  try {
    sound = new RainSound({ seed: 5 });
    sound.setScene({ rain: 0, birds: 1, wind: 0.25 });
    assert.equal(await sound.start(), true);
    const [ctx] = contexts;
    const birdsOnly = RainSound.FLOCK.length * 4 + 1; // phrases and the echo
    assert.equal(ctx.buffersAtFirstShot, birdsOnly, 'only the birds were rendered before the sound began');
    await settle(() => ctx.buffers === birdsOnly + RainSound.WIND_LAYERS.length);
    assert.equal(ctx.loops.size, RainSound.WIND_LAYERS.length);

    sound.setScene({ rain: 1, birds: 0, wind: 0.15 });
    await settle(() => ctx.loops.size === RainSound.WIND_LAYERS.length + RainSound.LAYERS.length);
    assert.equal(await sound.start(), true);
    assert.equal(contexts.length, 1);
    sound.stop();
    assert.equal(sound.running, false);
  } finally {
    if (sound) sound.stop(); // or its timer would keep the test alive
    delete globalThis.AudioContext;
  }
});
