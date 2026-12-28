import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transform } from 'esbuild';
import { toSamples, toWav } from '../dist/wav.js';
import { codeBlocks } from '../scripts/lib/docs.mjs';

/** Answer every decoding with these channels, and remember how the library asked. @param {number[][] | Error} channels */
function decoder(t, channels) {
  /** @type {{ rate: number, text: string }[]} */
  const asked = [];
  globalThis.OfflineAudioContext = /** @type {typeof OfflineAudioContext} */ (/** @type {unknown} */ (class {
    /** @param {number} _channels @param {number} _length @param {number} rate */
    constructor(_channels, _length, rate) { this.rate = rate; }
    /** @param {ArrayBuffer} data */
    async decodeAudioData(data) {
      asked.push({ rate: this.rate, text: Buffer.from(data).toString() });
      if (channels instanceof Error) throw channels;
      return { numberOfChannels: channels.length, length: channels[0]?.length ?? 0, getChannelData: (/** @type {number} */ index) => Float32Array.from(channels[index] ?? []) };
    }
  }));
  t.after(() => { Reflect.deleteProperty(globalThis, 'OfflineAudioContext'); });
  return asked;
}

test('a WAV file has the header that readers expect and holds 16-bit samples', async t => {
  const asked = decoder(t, [[0, 0.5, -0.5, 1, -1, 1.7, -1.7]]);
  const wav = await toWav(new Blob(['encoded'], { type: 'audio/webm' }), 16_000);
  assert.deepEqual(asked, [{ rate: 16_000, text: 'encoded' }]);
  assert(wav instanceof File);
  assert.deepEqual([wav.name, wav.type, wav.size], ['recording.wav', 'audio/wav', 44 + 14]);
  const bytes = Buffer.from(await wav.arrayBuffer());
  assert.deepEqual({ riff: bytes.toString('latin1', 0, 4), rest: bytes.readUInt32LE(4), wave: bytes.toString('latin1', 8, 16), format: bytes.readUInt32LE(16),
    uncompressed: bytes.readUInt16LE(20), channels: bytes.readUInt16LE(22), rate: bytes.readUInt32LE(24), bytesPerSecond: bytes.readUInt32LE(28),
    bytesPerSample: bytes.readUInt16LE(32), bits: bytes.readUInt16LE(34), data: bytes.toString('latin1', 36, 40), length: bytes.readUInt32LE(40) },
  { riff: 'RIFF', rest: 50, wave: 'WAVEfmt ', format: 16, uncompressed: 1, channels: 1, rate: 16_000, bytesPerSecond: 32_000, bytesPerSample: 2, bits: 16, data: 'data', length: 14 });
  // A decoder can overshoot. Without the limits, a loud sample would turn into its opposite.
  assert.deepEqual([...Array(7).keys()].map(index => bytes.readInt16LE(44 + index * 2)), [0, 16_384, -16_383, 32_767, -32_767, 32_767, -32_767]);
});

test('several channels are mixed into one, and samples stay within their limits', async t => {
  decoder(t, [[0.5, 1, 0], [0.5, 0, -0.5]]);
  assert.deepEqual([...await toSamples(new Blob(['encoded']), 8_000)], [0.5, 0.5, -0.25]);
  decoder(t, [[1.5, 1.5, -2], [0.5, -0.5, -2]]);
  assert.deepEqual([...await toSamples(new Blob(['encoded']), 8_000)], [1, 0.5, -1]);
});

test('a sample that is no number becomes silence, because it would spoil every sum it is part of', async t => {
  // Every browser hands on what a file with floating-point samples says.
  decoder(t, [[0.5, Number.NaN, -0.5]]);
  assert.deepEqual([...await toSamples(new Blob(['encoded']), 8_000)], [0.5, 0, -0.5]);
});

test('the WAV file is named after the recording', async t => {
  decoder(t, [[0]]);
  for (const [name, expected] of [['recording.webm', 'recording.wav'], ['Voice note 1.2.m4a', 'Voice note 1.2.wav'], ['memo', 'memo.wav']]) {
    assert.equal((await toWav(new File(['encoded'], name), 16_000)).name, expected);
  }
});

test('a rate that the header cannot state is refused before anything is decoded', async t => {
  const asked = decoder(t, [[0]]);
  for (const rate of [16_000.75, Number.NaN, Infinity]) await assert.rejects(toWav(new Blob(['encoded']), rate), RangeError);
  assert.equal(asked.length, 0);
});

test('a recording that the browser cannot decode rejects with its reason', async t => {
  const reason = new DOMException('Unable to decode audio data', 'EncodingError');
  decoder(t, reason);
  await assert.rejects(toWav(new Blob(['nothing']), 16_000), reason);
  await assert.rejects(toSamples(new Blob(['nothing']), 16_000), reason);
  // WebKit answers with no samples instead.
  decoder(t, [[]]);
  for (const convert of [toWav, toSamples]) await assert.rejects(convert(new Blob(['nothing']), 16_000), { name: 'EncodingError', constructor: DOMException });
});

test('the function that the page about WAV offers in place of the library refuses a recording without sound too', async t => {
  const own = codeBlocks((await readFile('site/recipes/wav.md', 'utf8')).replaceAll('\r\n', '\n')).find(({ code }) => code.startsWith('async function toWav'));
  assert(own, 'The page has no toWav function.');
  const { code } = await transform(own.code, { loader: 'ts' });
  /** @type {(recording: Blob, sampleRate: number) => Promise<Blob>} */
  const convert = new Function(`${code}; return toWav;`)();
  decoder(t, [[]]);
  await assert.rejects(convert(new Blob(['nothing']), 16_000), { message: 'The recording holds no sound.' });
  decoder(t, [[0.5, -0.5]]);
  assert.equal((await convert(new Blob(['encoded']), 16_000)).size, 44 + 4);
});
