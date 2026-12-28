import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';

// The rule that ends a recording when nobody speaks any more, on sounds and a clock that the test makes.
// tests/site/use-silence.spec.ts has the same hook in browsers.

const { outputFiles: [bundle] } = await build({ entryPoints: ['registry/use-silence.ts'], bundle: true, write: false, format: 'cjs', packages: 'external' });
const module = { exports: {} };
new Function('require', 'module', bundle.text)(createRequire(import.meta.url), module);
/** @type {{ watchSilence: (stream: MediaStream, onSilence: () => void, seconds?: number) => () => void }} */
const { watchSilence } = /** @type {any} */ (module.exports);

/** The volume of a room, and of voices in it. */
const ROOM = 0.0015, VOICE = 0.1;
/** Samples a second. A headset has 8,000 or 16,000 while its microphone is on. */
const RATES = [8_000, 16_000, 24_000, 44_100, 48_000, 96_000];

/**
 * A volume for each second, from [volume, seconds] one after the other. The last one stays.
 * @param {...[number, number?]} parts @returns {(second: number) => number}
 */
const sound = (...parts) => second => {
  let left = second;
  for (const [volume, seconds = Infinity] of parts) { if (left < seconds) return volume; left -= seconds; }
  return parts.at(-1)?.[0] ?? 0;
};

/**
 * The seconds at which the watch reports silence while it hears a sound. While the clock of the sound stands `still`,
 * nothing sounds. When it is `late`, it catches up at the next look.
 * @param {import('node:test').TestContext} t @param {(second: number) => number} volume
 * @param {{ seconds?: number, rate?: number, until?: number, every?: (second: number) => number, state?: (second: number) => { muted?: boolean, enabled?: boolean, still?: boolean, late?: boolean } }} [options]
 */
function reports(t, volume, { seconds, rate = 48_000, until = 20, every = () => 0.1, state = () => ({}) } = {}) {
  let frames = 0, heard = 0, closed = false, tick = () => {}, clock = 0;
  const track = { muted: false, enabled: true };
  class AudioContext {
    sampleRate = rate;
    get currentTime() { return frames / rate; }
    createAnalyser() {
      return { fftSize: 2048, /** @param {Float32Array} samples */ getFloatTimeDomainData(samples) {
        assert.equal(samples.length, this.fftSize);
        assert(this.fftSize <= 32_768, 'browsers allow no more');
        for (let index = 0; index < samples.length; index++) {
          const frame = frames - samples.length + index;
          samples[index] = frame < 0 || track.muted || !track.enabled ? 0 : volume(frame / rate) * Math.SQRT2 * Math.sin(frame * 2 * Math.PI * 430 / rate + 1);
        }
      } };
    }
    createMediaStreamSource() { return { connect() {} }; }
    async resume() {}
    async close() { closed = true; }
  }
  const { AudioContext: context, setInterval: repeat, clearInterval: end } = globalThis;
  Object.assign(globalThis, { AudioContext, setInterval: (/** @type {() => void} */ run) => { tick = run; return 1; }, clearInterval: () => { tick = () => {}; } });
  t.after(() => Object.assign(globalThis, { AudioContext: context, setInterval: repeat, clearInterval: end }));
  /** @type {number[]} */
  const found = [];
  const stop = watchSilence(/** @type {any} */ ({ getAudioTracks: () => [track] }), () => found.push(+clock.toFixed(2)), seconds);
  while (clock < until) {
    const passed = every(clock);
    clock += passed;
    const { muted = false, enabled = true, still = false, late = false } = state(clock);
    Object.assign(track, { muted, enabled });
    if (!still) heard += passed;
    if (!late) frames = Math.round(heard * rate);
    tick();
  }
  stop();
  assert(closed, 'the watch closes what it opened');
  return found;
}
/** One report, between two and two and a half seconds after the last word. @param {number[]} found @param {number} last */
const once = (found, last, seconds = 2) => {
  assert.equal(found.length, 1, `reports at ${found.join(', ') || 'no time'}`);
  assert(found[0] >= last + seconds && found[0] < last + seconds + 0.6, `${found[0]} is not ${seconds} seconds after ${last}`);
};

test('it waits for the first word, and reports the silence after the last one', t => {
  for (const rate of RATES) {
    once(reports(t, sound([ROOM, 5], [VOICE, 0.4], [ROOM, 1.5], [VOICE, 0.4], [ROOM]), { rate }), 7.3);
    // A word as short as this counts at every rate, also with a headset.
    once(reports(t, sound([ROOM, 1], [VOICE, 0.2], [ROOM]), { rate }), 1.2);
    assert.deepEqual(reports(t, sound([ROOM]), { rate }), []);
  }
});

test('voices may be quiet, loud, or turned down by the browser', t => {
  once(reports(t, sound([ROOM, 1], [0.02, 0.7], [ROOM])), 1.7);
  once(reports(t, sound([ROOM, 1], [0.7, 0.7], [ROOM])), 1.7);
  once(reports(t, sound([ROOM, 1], [0.5, 2], [ROOM, 0.5], [VOICE, 4], [ROOM])), 7.5);
});

test('a click, a noise that fades, a noise that stays and a faint sound are no words', t => {
  for (const rate of RATES) for (const parts of [
    [[ROOM, 1], [0.5, 0.02], [ROOM, 1], [0.5, 0.02], [ROOM]], [[0.05, 1.5], [0.02, 0.3], [ROOM]], [[0.05]], [[ROOM, 1], [0.006, 2], [ROOM]],
    // Some microphones need a moment before they deliver everything.
    [[0, 0.095], [0.005, 0.005], [0.05, 3], [ROOM]],
  ]) assert.deepEqual(reports(t, sound(.../** @type {[number, number?][]} */ (parts)), { rate, until: 8 }), []);
});

test('a door that slams first is soon forgotten', t => {
  once(reports(t, sound([ROOM, 1], [0.9, 0.05], [ROOM, 1], [0.04, 3], [ROOM])), 5.05);
});

test('a long silence ends too, also in a room that is not quiet', t => {
  for (const seconds of [1, 3, 5, 8]) once(reports(t, sound([0.01, 1], [VOICE, 1], [0.01]), { seconds }), 2, seconds);
});

test('it reports again after the next word', t => {
  const found = reports(t, sound([ROOM, 1], [VOICE, 1], [ROOM, 4], [VOICE, 1], [ROOM]));
  assert.equal(found.length, 2);
  once(found.slice(0, 1), 2); once(found.slice(1), 7);
});

test('what it could not hear is no silence', t => {
  const word = sound([ROOM, 1], [VOICE, 1], [ROOM]);
  const between = (/** @type {number} */ second) => second > 2.5 && second < 9.05;
  // The system mutes the microphone, the application switches it off, or a phone call stops all sound.
  for (const off of [{ muted: true }, { enabled: false }, { muted: true, still: true }]) once(reports(t, word, { state: second => between(second) ? off : {} }), 9);
  // After a stop of all sound, it goes on as if no time had passed.
  const room = sound([0.01, 1], [VOICE, 1], [0.01]);
  const [without = 0] = reports(t, room);
  once(reports(t, room, { state: second => ({ still: between(second) }) }), without + 6.4, 0);
  // A hidden tab may run the timer once a second. Somebody speaks half of that time, always between two looks.
  assert.deepEqual(reports(t, second => second > 1 && second % 1 < 0.55 ? VOICE : ROOM, { every: second => second < 3 ? 0.1 : 1 }), []);
  once(reports(t, word, { every: second => between(second) ? 1 : 0.1 }), 9);
  // One click before and one after it make no word.
  assert.deepEqual(reports(t, sound([ROOM, 1], [VOICE, 0.02], [ROOM, 1.98], [VOICE, 0.02], [ROOM]), { state: second => ({ muted: second > 1.35 && second < 3.05 }) }), []);
});

test('a clock that moves in steps changes nothing', t => {
  // Some sound cards deliver an eighth of a second at once, so that the clock stands still for a look.
  once(reports(t, sound([ROOM, 1], [VOICE, 1], [ROOM]), { state: second => ({ late: Math.round(second * 10) % 2 === 1 }) }), 2);
});
