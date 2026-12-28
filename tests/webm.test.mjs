import assert from 'node:assert/strict';
import test from 'node:test';
import { isRecorderFailure } from '../dist/index.js';
import { environment, flush } from './helpers/media.mjs';

// Chromium 159, MediaRecorder.start(1000), stopped after 0.3 s: five 60 ms Opus packets, the last at 240 ms.
const CHROMIUM = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwH/////////FUmpZpkq17GDD0JATYCGQ2hyb21lV0GGQ2hyb21lFlSua7+uvdeBAXPF' +
  'h4Kf4ZdEFz6DgQKGhkFfT1BVU2Oik09wdXNIZWFkAQEAAIC7AAAAAADhjbWERzuAAJ+BAWJkgSAfQ7Z1Af/////////ngQCjjIEAAID7A//+//7//qOMgQA8' +
  'gPsD//7//v/+o4yBAHeA+wP//v/+//6jjIEAs4D7A//+//7//qOMgQDwgPsD//7//v/+', 'base64');
// Firefox 159, the same call with audio/webm requested: everything before the first packet. The first cluster starts at 6 ms.
const FIREFOX_HEAD = Buffer.from(
  'GkXfowEAAAAAAAAfQoaBAUL3gQFC8oEEQvOBCEKChHdlYm1Ch4ECQoWBAhhTgGcB/////////xFNm3QBAAAAAAAAABVJqWYBAAAAAAAASSrXsYMPQkBEiYgA' +
  'AAAAAAAAAE2AmFFUbXV4aW5nQXBwTGliV2ViTS0wLjAuMVdBmVFUd3JpdGluZ0FwcExpYldlYk0tMC4wLjEWVK5rAQAAAAAAAGCuAQAAAAAAAFfXgQJzxYSw' +
  'c9wzg4ECVqqEAGMuoFa7hATEtACGhkFfT1BVU2Oik09wdXNIZWFkAQE4AUSsAAAAAAAlhoiET1BVU+EBAAAAAAAADbWIQOWIgAAAAACfgQEfQ7Z1Af//////' +
  '///ngQY=', 'base64');
const TYPE = 'audio/webm;codecs=opus';

/** @param {number} value @param {number} [width] */
function size(value, width = 1) {
  while (value >= 2 ** (7 * width) - 1) width++;
  const bytes = Buffer.alloc(width);
  for (let index = width - 1, rest = value + 2 ** (7 * width); index >= 0; index--, rest = Math.floor(rest / 256)) bytes[index] = rest % 256;
  return bytes;
}
const UNKNOWN = Buffer.from('01ffffffffffffff', 'hex');
/** @param {string} id @param {...(Buffer | string)} parts */
const element = (id, ...parts) => { const body = Buffer.concat(parts.map(part => Buffer.from(part))); return Buffer.concat([Buffer.from(id, 'hex'), size(body.length), body]); };
/** @param {string} id */
const open = id => Buffer.concat([Buffer.from(id, 'hex'), UNKNOWN]);
/** @param {number} value */
const uint = value => { const bytes = Buffer.alloc(6); bytes.writeUIntBE(value, 0, 6); return bytes; };
const PACKET_20_MS = Buffer.from([31 << 3, 1, 2, 3]);
/** @param {number} timestamp @param {Buffer} [packet] @param {number} [flags] */
const block = (timestamp, packet = PACKET_20_MS, flags = 0x80) => {
  const head = Buffer.from([0x81, 0, 0, flags]); head.writeInt16BE(timestamp, 1);
  return element('a3', head, packet);
};
const EBML = element('1a45dfa3', element('4282', 'webm'));
const SCALE = element('2ad7b1', Buffer.from('0f4240', 'hex'));
const track = (codec = 'A_OPUS') => element('ae', element('d7', Buffer.from([1])), element('86', codec));
const INFO = element('1549a966', SCALE, element('4d80', 'test'));
const TRACKS = element('1654ae6b', track());
/** @param {number} timestamp @param {...Buffer} blocks */
const cluster = (timestamp, ...blocks) => Buffer.concat([open('1f43b675'), element('e7', uint(timestamp)), ...blocks]);
/** A streamed recording like Chromium's, with any part replaced. */
const recording = ({ segment = open('18538067'), before = Buffer.alloc(0), info = INFO, tracks = TRACKS, clusters = [cluster(0, block(0), block(20))], after = Buffer.alloc(0) } = {}) =>
  Buffer.concat([EBML, segment, before, info, tracks, ...clusters, after]);

/** Record these chunks through the fake native recorder and stop. */
async function finish(env, chunks, options = {}, type = TYPE) {
  const recorder = env.create(options);
  const { native } = await env.begin(recorder);
  for (const bytes of chunks) await env.event(native, 'dataavailable', { data: new Blob([bytes], { type }) });
  const stopping = recorder.stop();
  stopping.catch(() => {});
  await env.event(native, 'stop');
  return { recorder, native, stopping };
}
/** The stored bytes and the duration they declare in milliseconds, or null when they are the native bytes. */
async function outcome(env, native, options, type) {
  const { stopping } = await finish(env, [native], options, type);
  const result = await stopping;
  const bytes = Buffer.from(await result.blob.arrayBuffer());
  assert.equal(result.bytes, bytes.length);
  assert.equal(result.receivedBytes, native.length, 'receivedBytes counts what the recorder delivered');
  assert.equal(result.completion, 'complete');
  assert.equal(result.mimeType, type ?? TYPE);
  assert.equal(result.blob.type, type ?? TYPE);
  assert.equal(result.blob.name, `recording.${result.extension}`, 'a completed header keeps the name');
  if (bytes.equals(native)) return { bytes, duration: null };
  const at = bytes.indexOf(Buffer.from('448988', 'hex'));
  assert(at > 0, 'changed bytes must contain a Duration element');
  return { bytes, duration: bytes.readDoubleBE(at + 3), at };
}

test('a recording streamed by Chromium gains its encoded duration and changes in no other way', async t => {
  const { bytes, duration, at } = await outcome(environment(t), CHROMIUM);
  assert.equal(duration, 300);
  assert.equal(bytes.length, CHROMIUM.length + 11);
  // Take the field out again and restore the Info size: what remains is the native recording.
  const info = bytes.indexOf(Buffer.from('1549a966', 'hex'));
  const restored = Buffer.concat([bytes.subarray(0, at), bytes.subarray(at + 11)]);
  restored[info + 4] -= 11;
  assert(restored.equals(CHROMIUM));
  assert.equal(at + 11, info + 5 + (bytes[info + 4] & 0x7f), 'the field is the last child of Info');
});

test('a recording streamed by Firefox has its zero duration filled in, in place', async t => {
  const env = environment(t);
  const native = Buffer.concat([FIREFOX_HEAD, block(0), block(20), cluster(1006, block(0), block(480))]);
  const { bytes, duration, at } = await outcome(env, native);
  assert.equal(duration, 1506);
  assert.equal(bytes.length, native.length);
  const restored = Buffer.from(bytes);
  restored.fill(0, at + 3, at + 11);
  assert(restored.equals(native), 'only the eight bytes of the number differ');
  // Nothing is added, so a recording that fills maxBytes is completed too.
  assert.equal((await outcome(env, native, { maxBytes: native.length })).duration, 1506);
  // A duration in fewer bytes, or given twice, is a layout no engine writes.
  const zero = element('4489', Buffer.alloc(8));
  for (const fields of [[element('4489', Buffer.alloc(4))], [element('4489')], [zero, zero]]) {
    assert.equal((await outcome(env, recording({ info: element('1549a966', SCALE, ...fields) }))).duration, null);
  }
  assert.equal((await outcome(env, recording({ info: element('1549a966', SCALE, zero) }))).duration, 40);
});

test('the duration spans clusters, chunk boundaries and reads of a long recording', async t => {
  const env = environment(t);
  const audio = Buffer.concat([PACKET_20_MS, Buffer.alloc(177, 0x1f)]);
  const clusters = Array.from({ length: 600 }, (_, second) => cluster(second * 1000, ...Array.from({ length: 50 }, (_, index) => block(index * 20, audio))));
  const native = recording({ clusters });
  assert(native.length > 5_000_000);
  // Chunks need not end where an element does.
  const chunks = [];
  for (let at = 0; at < native.length; at += 999_983) chunks.push(native.subarray(at, at + 999_983));
  const { stopping } = await finish(env, chunks);
  const bytes = Buffer.from(await (await stopping).blob.arrayBuffer());
  assert.equal(bytes.readDoubleBE(bytes.indexOf(Buffer.from('448988', 'hex')) + 3), 600_000);
  assert(bytes.subarray(-1_000_000).equals(native.subarray(-1_000_000)));
});

test('packet durations follow the Opus table and the timestamp scale', async t => {
  const env = environment(t);
  const last = async (/** @type {number[]} */ packet) => (await outcome(env, recording({ clusters: [cluster(0, block(0), block(100, Buffer.from(packet)))] }))).duration;
  // Configuration, frames per packet, expected milliseconds.
  for (const [config, code, count, expected] of [[0, 0, 0, 10], [3, 0, 0, 60], [11, 1, 0, 120], [12, 0, 0, 10], [15, 2, 0, 40],
    [16, 0, 0, 2.5], [31, 0, 0, 20], [31, 3, 3, 60], [31, 3, 0x83, 60], [28, 3, 48, 120]]) {
    assert.equal(await last([config << 3 | code, count, 9]), 100 + expected, `configuration ${config}, code ${code}`);
  }
  assert.equal(await last([31 << 3]), 120, 'a packet can be a single byte');
  assert.equal(await last([31 << 3 | 3, 0, 9]), null, 'a packet without frames is malformed');
  assert.equal(await last([3 << 3 | 3, 3, 9]), null, 'a packet cannot exceed 120 ms');
  const scale = (/** @type {string} */ value) => element('1549a966', element('2ad7b1', Buffer.from(value, 'hex')));
  // 0.1 ms units: the last packet starts at 2,000 units and lasts 200. The field uses the same units.
  assert.equal((await outcome(env, recording({ info: scale('0186a0'), clusters: [cluster(1000, block(1000))] }))).duration, 2200);
  assert.equal((await outcome(env, recording({ info: element('1549a966', element('4d80', 'default scale')) }))).duration, 40);
  assert.equal((await outcome(env, recording({ info: scale('000000') }))).duration, null);
});

test('the Info size field widens exactly when one byte is no longer enough', async t => {
  const env = environment(t);
  // Info holds 10 bytes besides the name. One size byte reaches 126, because 127 means unknown.
  for (const [padding, growth] of [[105, 11], [106, 12], [116, 12], [117, 11]]) {
    const native = recording({ info: element('1549a966', SCALE, element('4d80', Buffer.alloc(padding, 0x61))) });
    const { bytes, duration } = await outcome(env, native);
    assert.equal(duration, 40);
    assert.equal(bytes.length, native.length + growth, `a writer name of ${padding} bytes`);
    // Tracks must start exactly where the new Info size says it does.
    const info = bytes.indexOf(Buffer.from('1549a966', 'hex')) + 4;
    const wide = bytes[info] < 0x80;
    const length = wide ? bytes.readUInt16BE(info) & 0x3fff : bytes[info] & 0x7f;
    assert.equal(bytes.subarray(info + (wide ? 2 : 1) + length).indexOf(TRACKS), 0);
  }
});

test('any other layout keeps the native bytes', async t => {
  const env = environment(t);
  const known = Buffer.concat([INFO, TRACKS, cluster(0, block(0))]);
  const layouts = {
    'an index at the end': recording({ after: element('1c53bb6b', element('bb', element('b3', Buffer.from([0])))) }),
    'a seek head': recording({ before: element('114d9b74', Buffer.alloc(8)) }),
    'an existing duration': recording({ info: element('1549a966', SCALE, element('4489', Buffer.alloc(8, 0x40))) }),
    'a segment of known size': Buffer.concat([EBML, Buffer.from('18538067', 'hex'), size(known.length), known]),
    'another codec': recording({ tracks: element('1654ae6b', track('A_PCM/FLOAT/IEEE')) }),
    'two tracks': recording({ tracks: element('1654ae6b', track(), track()) }),
    'an empty track list': recording({ tracks: element('1654ae6b') }),
    'laced packets': recording({ clusters: [cluster(0, block(0, PACKET_20_MS, 0x82))] }),
    'a block without a cluster timestamp': recording({ clusters: [Buffer.concat([open('1f43b675'), block(0)])] }),
    'a block without a packet': recording({ clusters: [cluster(0, block(0, Buffer.alloc(0)))] }),
    'no audio': recording({ clusters: [] }),
    'unknown trailing data': recording({ after: element('ec', Buffer.alloc(3)) }),
    'trailing garbage': recording({ after: Buffer.alloc(5) }),
    'Info after the audio': recording({ info: Buffer.alloc(0), after: INFO }),
    'a child larger than Info': recording({ info: Buffer.concat([Buffer.from('1549a966', 'hex'), size(4), Buffer.from('2ad7b1', 'hex'), size(60)]) }),
    'not WebM at all': Buffer.from('OggS and then some more bytes'),
    'one byte': Buffer.from([0x1a]),
  };
  for (const [name, native] of Object.entries(layouts)) assert.equal((await outcome(env, native)).duration, null, name);
});

test('a recording cut at any byte is either kept as it is or given the duration of its whole packets', async t => {
  const env = environment(t);
  const ends = { 175: 60, 189: 120, 203: 179, 217: 239, 231: 300 };
  for (let length = 1; length <= CHROMIUM.length; length++) {
    assert.equal((await outcome(env, CHROMIUM.subarray(0, length))).duration, ends[length] ?? null, `${length} bytes`);
  }
});

test('the header field counts against maxBytes', async t => {
  const env = environment(t);
  assert.equal((await outcome(env, CHROMIUM, { maxBytes: CHROMIUM.length })).duration, null);
  assert.equal((await outcome(env, CHROMIUM, { maxBytes: CHROMIUM.length + 10 })).duration, null);
  assert.equal((await outcome(env, CHROMIUM, { maxBytes: CHROMIUM.length + 11 })).duration, 300);
});

test('other formats and partial recordings are never read back', async t => {
  const env = environment(t, { holdReads: true });
  for (const type of ['audio/ogg;codecs=opus', 'audio/mp4', '']) {
    const { recorder, stopping } = await finish(env, [CHROMIUM], {}, type);
    // A chunk without a type falls back to the recorder's, which is WebM here.
    if (type) { assert.equal((await stopping).blob.size, CHROMIUM.length); assert.equal(env.reads.length, 0); }
    else { assert.equal(recorder.getSnapshot().status, 'finalizing'); assert.equal(env.reads.length, 1); env.reads.length = 0; }
  }
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  await env.event(native, 'dataavailable', { data: new Blob([CHROMIUM], { type: TYPE }) });
  await env.event(native, 'error');
  await env.event(native, 'stop');
  assert.equal(recorder.getSnapshot().status, 'failed');
  assert.equal(recorder.getSnapshot().result.blob.size, CHROMIUM.length);
  assert.equal(env.reads.length, 0);
});

test('the microphone is released before the recording is read, and the result waits for the read', async t => {
  const env = environment(t, { holdReads: true });
  const recorder = env.create();
  const { native, input } = await env.begin(recorder);
  await env.event(native, 'dataavailable', { data: new Blob([CHROMIUM], { type: TYPE }) });
  const seen = [];
  recorder.onEvent(event => seen.push(event.type === 'state' ? `${event.snapshot.status} ${input.getTracks()[0].readyState}` : event.type));
  const stopping = recorder.stop();
  await env.event(native, 'stop');
  assert.deepEqual(seen, ['stopping live', 'finalizing ended']);
  assert.equal(native.listenerCount + input.getTracks()[0].listenerCount + env.document.listenerCount, 0);
  for (const command of [recorder.start(), recorder.reset(), recorder.pause()]) await assert.rejects(command, { code: 'BUSY' });
  assert.equal(recorder.stop(), stopping);
  await env.reads[0].complete();
  const result = await stopping;
  assert.equal(result.bytes, CHROMIUM.length + 11);
  assert.deepEqual(seen.slice(2), ['ready ended', 'result']);
  assert.equal(env.timers.size, 0);
});

test('a read that fails or never finishes still delivers the native recording in time', async t => {
  const env = environment(t, { holdReads: true });
  const failed = await finish(env, [CHROMIUM]);
  env.reads[0].reject(new Error('unreadable'));
  assert.equal((await failed.stopping).bytes, CHROMIUM.length);
  // The deadline runs from stop(), so the time the native recorder took is part of it.
  const recorder = env.create({ finalizationTimeoutMs: 1000 });
  const { native } = await env.begin(recorder);
  await env.event(native, 'dataavailable', { data: new Blob([CHROMIUM], { type: TYPE }) });
  const stopping = recorder.stop();
  env.advance(600);
  await env.event(native, 'stop');
  env.advance(399);
  assert.equal(recorder.getSnapshot().status, 'finalizing');
  env.advance(1);
  const result = await stopping;
  assert.equal(result.completion, 'complete');
  assert.equal(result.bytes, CHROMIUM.length);
  await env.reads[1].complete();
  assert.equal(recorder.getSnapshot().result, result, 'the late read replaced the published result');
});

for (const command of ['cancel', 'dispose']) test(`${command} during the read discards the recording, and the late read changes nothing`, async t => {
  const env = environment(t, { holdReads: true });
  const { recorder, stopping } = await finish(env, [CHROMIUM]);
  const events = [];
  recorder.onEvent(event => events.push(event.type));
  await recorder[command]();
  await assert.rejects(stopping, error => isRecorderFailure(error) && error.code === 'CANCELLED');
  assert.equal(env.timers.size, 0);
  if (command === 'cancel') {
    const next = await env.begin(recorder);
    await env.reads[0].complete(); await flush();
    assert.equal(recorder.getSnapshot().status, 'recording');
    assert.equal(recorder.getSnapshot().sessionId, next.info.sessionId);
  } else {
    await env.reads[0].complete(); await flush();
    assert.equal(recorder.getSnapshot().status, 'disposed');
  }
  assert(!events.includes('result'));
});
