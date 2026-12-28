import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transform } from 'esbuild';
import { isRecorderFailure } from '../dist/index.js';
import { fixWebmDuration } from '../dist/webm.js';
import { codeBlocks } from '../scripts/lib/docs.mjs';
import { environment, flush } from './helpers/media.mjs';
import { elements, inside } from './helpers/webm.mjs';

// Chromium 159, MediaRecorder.start(1000), stopped after 0.3 s: five 60 ms Opus packets, the last at 240 ms.
const CHROMIUM = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwH/////////FUmpZpkq17GDD0JATYCGQ2hyb21lV0GGQ2hyb21lFlSua7+uvdeBAXPF' +
  'h4Kf4ZdEFz6DgQKGhkFfT1BVU2Oik09wdXNIZWFkAQEAAIC7AAAAAADhjbWERzuAAJ+BAWJkgSAfQ7Z1Af/////////ngQCjjIEAAID7A//+//7//qOMgQA8' +
  'gPsD//7//v/+o4yBAHeA+wP//v/+//6jjIEAs4D7A//+//7//qOMgQDwgPsD//7//v/+', 'base64');
/** What completing that recording adds: a length and an index with two entries. */
const ADDED = 11 + 5 + 2 * 27;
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
/** @param {number} timestamp @param {Buffer} packet @param {number} flags @param {number} number */
const frame = (timestamp, packet, flags, number) => {
  const head = Buffer.from([0x80 | number, 0, 0, flags]); head.writeInt16BE(timestamp, 1);
  return Buffer.concat([head, packet]);
};
/** @param {number} timestamp @param {Buffer} [packet] @param {number} [flags] */
const block = (timestamp, packet = PACKET_20_MS, flags = 0x80, number = 1) => element('a3', frame(timestamp, packet, flags, number));
const PICTURE = Buffer.alloc(9, 0x55);
/** A frame of a video with sound, whose picture is track 1. @param {number} timestamp */
const picture = (timestamp, key = false) => block(timestamp, PICTURE, key ? 0x80 : 0);
/** @param {number} timestamp */
const sound = (timestamp, flags = 0x80) => block(timestamp, PACKET_20_MS, flags, 2);
/** A frame with transparency, as Chromium stores the pictures of a canvas. @param {number} timestamp */
const transparent = (timestamp, key = false) => element('a0', element('a1', frame(timestamp, PICTURE, 0, 1)),
  element('75a1', element('a6', element('ee', Buffer.from([1])), element('a5', PICTURE))), ...(key ? [] : [element('fb', Buffer.from([0xce]))]));
const EBML = element('1a45dfa3', element('4282', 'webm'));
const SCALE = element('2ad7b1', Buffer.from('0f4240', 'hex'));
const track = (codec = 'A_OPUS', number = 1) => element('ae', element('d7', Buffer.from([number])), element('83', Buffer.from([codec.startsWith('V') ? 1 : 2])), element('86', codec));
const INFO = element('1549a966', SCALE, element('4d80', 'test'));
const TRACKS = element('1654ae6b', track());
const PICTURE_AND_SOUND = element('1654ae6b', track('V_VP8', 1), track('A_OPUS', 2));
/** @param {number} timestamp @param {...Buffer} blocks */
const cluster = (timestamp, ...blocks) => Buffer.concat([open('1f43b675'), element('e7', uint(timestamp)), ...blocks]);
/** A streamed recording like Chromium's, with any part replaced. */
const recording = ({ segment = open('18538067'), before = Buffer.alloc(0), info = INFO, tracks = TRACKS, clusters = [cluster(0, block(0), block(20))], after = Buffer.alloc(0) } = {}) =>
  Buffer.concat([EBML, segment, before, info, tracks, ...clusters, after]);

/**
 * What a completed recording gained: its length, and the entries of its index with the time and the tracks.
 * Fails unless every entry leads to its frame, and unless the rest is the native recording.
 * @param {Buffer} bytes @param {Buffer} native
 */
function gained(bytes, native) {
  const found = [...elements(bytes)];
  const before = [...elements(native)];
  const only = (/** @type {typeof found} */ list, /** @type {string} */ id) => {
    const matches = list.filter(element => element.id === id);
    assert(matches.length <= 1, `${id} occurs ${matches.length} times`);
    return matches[0];
  };
  const [segment, info, tracks, index] = ['18538067', '1549a966', '1654ae6b', '1c53bb6b'].map(id => only(found, id));
  const at = inside(bytes, info).find(child => child.id === '4489');
  assert(at && at.bytes.length === 8, 'no duration');
  const points = !index ? [] : inside(bytes, index).map(point => {
    const [time, ...positions] = inside(bytes, { body: index.body + point.body, end: index.body + point.end });
    assert.equal(time.id, 'b3');
    return { time: Number(time.bytes.readBigUInt64BE()), positions: positions.map(position => {
      const [number, cluster] = [...elements(position.bytes)].map(child => position.bytes.subarray(child.body, child.end));
      return { number: number[0], cluster: Number(cluster.readBigUInt64BE()) };
    }) };
  });
  assert(!index || points.length > 0, 'an index has entries');
  const field = (/** @type {{ id: string, bytes: Buffer }[]} */ fields, /** @type {string} */ id) => fields.find(child => child.id === id)?.bytes[0];
  const videos = inside(bytes, tracks).map(entry => inside(bytes, { body: tracks.body + entry.body, end: tracks.body + entry.end })).filter(fields => field(fields, '83') === 1).map(fields => field(fields, 'd7'));
  for (const [entry, { time, positions }] of points.entries()) {
    for (const { number, cluster } of positions) {
      const start = found.findIndex(element => element.at === segment.body + cluster);
      assert.equal(found[start]?.id, '1f43b675', `the entry at ${time} leads to a cluster`);
      const length = found.slice(start + 1).findIndex(element => element.id === '1f43b675');
      const [timestamp, ...blocks] = found.slice(start + 1, length < 0 ? undefined : start + 1 + length);
      const base = [...bytes.subarray(timestamp.body, timestamp.end)].reduce((value, byte) => value * 256 + byte, 0);
      // The frames where a decoder can start. A frame in a group needs an earlier one if a reference follows it.
      const starts = blocks.flatMap(({ id, body }, at) => {
        const track = bytes[body] & 0x7f;
        const key = id === 'a3' ? !videos.includes(track) || (bytes[body + 3] & 0x80) !== 0
          : id === 'a1' && !blocks.slice(at + 1, at + 3).some((next, step, few) => next.id === 'fb' && few.slice(0, step).every(({ id }) => id === '75a1'));
        return key ? [[track, base + bytes.readInt16BE(body + 1)]] : [];
      });
      // Every track can be read from where the recording starts, so all of them share the first entry.
      assert(starts.some(([track, start]) => start === time && (entry === 0 || track === number)), `track ${number} can start at ${time}`);
    }
  }
  // Take out what was added, and give Info its former size: the native recording remains, without its own index, which can be cut off.
  const rested = before.at(-1)?.end ?? 0;
  const own = only(before, '1c53bb6b')?.at ?? (native.toString('hex', rested, rested + 4) === '1c53bb6b' ? rested : undefined);
  const added = { at: info.body + at.at, body: info.body + at.body, end: info.body + at.end };
  const former = only(before, '1549a966');
  const zero = inside(native, former).some(child => child.id === '4489');
  const rest = [bytes.subarray(added.end, index?.at ?? bytes.length), ...(index ? [bytes.subarray(index.end)] : [])];
  assert(Buffer.concat(zero ? [bytes.subarray(0, added.body), Buffer.alloc(8), ...rest]
    : [bytes.subarray(0, info.at), native.subarray(former.at, former.body), bytes.subarray(info.body, added.at), ...rest])
    .equals(native.subarray(0, own)), 'the encoded data and everything else stay as they were');
  if (index) assert.equal(found[found.indexOf(index) + 1].id, '1f43b675', 'the index is where a player finds it before the first cluster');
  return { duration: at.bytes.readDoubleBE(), points: points.map(({ time, positions }) => [time, ...positions.map(({ number }) => number)]) };
}

/** Complete a recording. Null if it comes back as it is. @param {Buffer} native */
async function complete(native) {
  const blob = new Blob([native], { type: TYPE });
  const fixed = await fixWebmDuration(blob);
  if (fixed === blob) return null;
  assert.equal(fixed.type, TYPE);
  return gained(Buffer.from(await fixed.arrayBuffer()), native);
}
const lengthOf = async (/** @type {Buffer} */ native) => (await complete(native))?.duration ?? null;
const fixture = (/** @type {string} */ name) => readFile(new URL(`./fixtures/recordings/${name}`, import.meta.url));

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
/** What the recorder's result gained, or null if it holds the native bytes. */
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
  return bytes.equals(native) ? null : gained(bytes, native);
}

test('a recording streamed by Chromium gains its length and an index, and changes in no other way', async t => {
  assert.deepEqual(await outcome(environment(t), CHROMIUM), { duration: 300, points: [[0, 1], [60, 1]] });
});

// Recorded for 4.3 s with start(1000) in Chromium 159, Firefox 159 and WebKit 27.2: a tone of 1,000 Hz, and a canvas at ten frames a second.
for (const [name, duration, points] of /** @type {const} */ ([
  ['chromium-sound', 4257, [[0, 1], [60, 1], [2037, 1], [4080, 1]]],
  ['chromium-video', 4299, [[0, 1, 2], [42, 2]]],
  ['chromium-canvas', 4200, [[0, 1]]],
  ['firefox-sound', 4326, [[6, 2], [26, 2], [2006, 2], [4006, 2]]],
  ['firefox-video', 4326, [[0, 1, 2], [6, 2]]],
  ['firefox-canvas', 4216, [[0, 1]]],
  ['webkit-sound', 4299.5, [[0, 1], [2, 1]]],
  ['webkit-video', 4299.5, [[0, 1, 2], [2, 1], [2057, 2], [4137, 2]]],
  ['webkit-canvas', 4249, [[0, 1], [2065, 1], [4144, 1]]],
])) test(`a recording from a browser gains its length and an index: ${name}`, async () => {
  assert.deepEqual(await complete(await fixture(`${name}.webm`)), { duration, points });
});

test('so does a recording with H.264 from Chrome, which is Matroska', async () => {
  assert.deepEqual(await complete(await fixture('chrome-matroska.mkv')), { duration: 4327, points: [[0, 1, 2], [69, 2], [3679, 1]] });
});

// Files that fix-webm-duration 1.0.6 and @fix-webm-duration/fix 1.0.1 have made of these recordings in Chrome 158. They give the
// first cluster a size that reaches to the end of the file, so that the others lie inside it. WebKit does not play that.
/** The same file with the sizes of the segment and the first cluster "unknown", as the browser had written them. @param {Buffer} broken */
function streamedAgain(broken) {
  const streamed = Buffer.from(broken);
  const [segment, first] = ['18538067', '1f43b675'].map(id => [...elements(broken)].find(element => element.id === id) ?? assert.fail(id));
  for (const { at, body } of [segment, first]) {
    streamed.fill(0xff, at + 4, body);
    streamed[at + 4] = 0x1ff >> body - at - 4;
  }
  const { body, end } = [...elements(streamed)].find(({ id }) => id === '1549a966') ?? assert.fail('no Info');
  const length = body + (inside(streamed, { body, end }).find(({ id }) => id === '4489') ?? assert.fail('no duration')).body;
  return streamed.fill(0, length, length + 8);
}
for (const [name, by] of /** @type {const} */ ([
  ['chromium-video', 'fix-webm-duration'], ['firefox-video', 'fix-webm-duration'], ['webkit-video', 'fix-webm-duration'], ['chromium-sound', 'fix-webm-duration-scoped'],
])) test(`a recording that another package has broken is repaired: ${name}.${by}`, async () => {
  const [native, broken] = [await fixture(`${name}.webm`), await fixture(`${name}.${by}.webm`)];
  const [first, second] = [...elements(broken)].filter(({ id }) => id === '1f43b675');
  const width = first.body - first.at - 4;
  assert(broken.readUIntBE(first.at + 4, width) - 2 ** (7 * width) === broken.length - first.body && second, 'the fixture is broken in the way this is about');
  const blob = new Blob([broken], { type: TYPE });
  const repaired = await fixWebmDuration(blob);
  assert.notEqual(repaired, blob);
  assert.equal(repaired.type, TYPE);
  const bytes = Buffer.from(await repaired.arrayBuffer());
  assert.deepEqual(gained(bytes, streamedAgain(broken)), await complete(native));
  const frames = (/** @type {Buffer} */ file) => [...elements(file)].filter(({ id }) => ['a3', 'a1', 'e7'].includes(id)).map(({ body, end }) => file.toString('hex', body, end));
  assert.deepEqual(frames(bytes), frames(native));
  assert.equal(await fixWebmDuration(repaired), repaired, 'it is complete now');
  // An upload that broke off is repaired as far as it goes.
  for (const lost of [1, 1000]) {
    const cut = broken.subarray(0, -lost);
    const saved = Buffer.from(await (await fixWebmDuration(new Blob([cut]))).arrayBuffer());
    assert.deepEqual(gained(saved, streamedAgain(cut)), await complete(native.subarray(0, -lost)));
  }
});

test('so are the other files that these packages can leave', async () => {
  const stated = Buffer.alloc(8);
  stated.writeDoubleBE(4000);
  const [info, zero] = [stated, Buffer.alloc(8)].map(length => element('1549a966', SCALE, element('4489', length)));
  const repaired = async (/** @type {Buffer} */ broken) => gained(Buffer.from(await (await fixWebmDuration(new Blob([broken]))).arrayBuffer()), streamedAgain(broken));
  // Above 256 MB, @fix-webm-duration/parser 1.0.1 writes the lowest three bytes of a size twice: 0x10000007 becomes this.
  const beyond = Buffer.concat([Buffer.from('1f43b675', 'hex'), Buffer.from('0100000710000007', 'hex'), element('e7', uint(0)), block(0), cluster(2000, block(0)), cluster(4000, block(0))]);
  assert.deepEqual(await repaired(recording({ info, clusters: [beyond] })), { duration: 4020, points: [[0, 1], [2000, 1], [4000, 1]] });
  // Given a length of zero, the older one writes that zero. This recording has only one cluster.
  const inside = Buffer.concat([zero, TRACKS, element('1f43b675', element('e7', uint(0)), block(0), block(20))]);
  assert.deepEqual(await repaired(Buffer.concat([EBML, element('18538067', inside)])), { duration: 40, points: [[0, 1], [20, 1]] });
});

test('a finished recording stays as it is, and only its start is read', async t => {
  const second = Buffer.concat(Array.from({ length: 50 }, (_, index) => block(index * 20, Buffer.concat([PACKET_20_MS, Buffer.alloc(396, 0x1f)]))));
  /** @param {number} count */
  const clusters = count => Array.from({ length: count }, (_, index) => element('1f43b675', element('e7', uint(index * 1000)), second));
  const length = Buffer.alloc(8);
  length.writeDoubleBE(100_000);
  const stated = element('1549a966', SCALE, element('4489', length));
  const finished = (/** @type {Buffer} */ info, /** @type {Buffer[]} */ media) => Buffer.concat([EBML, element('18538067', info, TRACKS, ...media)]);
  /** @type {number[]} */
  const reads = [];
  const read = Blob.prototype.arrayBuffer;
  t.after(() => { Blob.prototype.arrayBuffer = read; });
  Blob.prototype.arrayBuffer = function () { reads.push(this.size); return read.call(this); };
  // Every way to say that a file is finished. The last one has clusters of unknown size behind its duration, as webm-duration-fix writes it.
  for (const [what, bytes] of Object.entries({
    'its size and its duration are there': finished(stated, clusters(100)),
    'only its size is there': finished(INFO, clusters(100)),
    'only its duration is there': recording({ info: stated, clusters: clusters(100) }),
    'more bytes follow than its size says': Buffer.concat([finished(stated, clusters(100)), Buffer.alloc(4)]),
    'its clusters are open': recording({ info: stated, clusters: Array.from({ length: 100 }, (_, index) => cluster(index * 1000, second)) }),
  })) {
    reads.length = 0;
    const blob = new Blob([bytes]);
    assert.equal(await fixWebmDuration(blob), blob, what);
    assert.equal(reads.length, 1, what);
  }
  // The only cluster also reaches to the end, but nothing lies inside it. This takes a look at the whole file.
  const only = element('1f43b675', element('e7', uint(0)), ...Array.from({ length: 20 }, () => second));
  for (const info of [stated, INFO]) {
    const blob = new Blob([finished(info, [only])]);
    assert.equal(await fixWebmDuration(blob), blob);
  }
});

test('damaged recordings gain what they can, and nothing else changes', async () => {
  // Simple random numbers that are the same in every run.
  let seed = 1;
  const random = (/** @type {number} */ limit) => { seed = seed * 48_271 % 0x7fffffff; return seed % limit; };
  let completed = 0;
  for (const name of ['chromium-canvas', 'chromium-video', 'firefox-video', 'webkit-canvas']) {
    const native = await fixture(`${name}.webm`);
    const size = [...elements(native)].find(({ id }) => id === '1f43b675') ?? assert.fail('no cluster');
    for (let round = 0; round < 500; round++) {
      // Most of what the library reads is in the first bytes and around the borders of clusters.
      const damaged = Buffer.from(native.subarray(0, random(4) ? native.length : random(native.length)));
      for (let count = random(3); count > 0; count--) damaged[random(random(2) ? 400 : damaged.length)] = random(256);
      // Damage to this size looks like what the packages above do, and is repaired.
      native.copy(damaged, size.at, size.at, size.body);
      if (await complete(damaged)) completed++;
    }
  }
  assert(completed > 1000, `${completed} were completed`);
});

test('a recording streamed by Firefox has its zero duration filled in, in place, and its sound indexed', async t => {
  const env = environment(t);
  // Firefox marks no packet as a key frame. Without an index, Chromium then fails on every seek, also on a second play,
  // and it ignores an index with a single entry. So the second packet has one too.
  const packets = (/** @type {number[]} */ ...times) => times.map(time => sound(time, 0));
  const native = Buffer.concat([FIREFOX_HEAD, ...packets(0, 20), cluster(1006, ...packets(0)), cluster(2006, ...packets(0, 480))]);
  assert.deepEqual(await outcome(env, native), { duration: 2506, points: [[6, 2], [26, 2], [2006, 2]] });
  // The length needs no room, so a recording that fills maxBytes gains it too.
  assert.deepEqual(await outcome(env, native, { maxBytes: native.length }), { duration: 2506, points: [] });
  // A duration in fewer bytes, or given twice, is a layout no engine writes.
  const zero = element('4489', Buffer.alloc(8));
  for (const fields of [[element('4489', Buffer.alloc(4))], [element('4489')], [zero, zero]]) {
    assert.equal(await complete(recording({ info: element('1549a966', SCALE, ...fields) })), null);
  }
  assert.equal(await lengthOf(recording({ info: element('1549a966', SCALE, zero) })), 40);
});

test('the index that WebKit writes behind the recording moves to the front', async () => {
  const entry = (/** @type {number} */ time, /** @type {number} */ position) => element('bb', element('b3', uint(time)), element('b7', element('f7', Buffer.from([1])), element('f1', uint(position))));
  const clusters = [cluster(0, block(0), block(9980)), cluster(10_000, block(0))];
  const native = recording({ clusters, after: element('1c53bb6b', entry(0, 60), entry(10_000, 90)) });
  assert.deepEqual(await complete(native), { duration: 10_020, points: [[0, 1], [9980, 1], [10_000, 1]] });
  assert.equal(await complete(Buffer.concat([native, element('ec', Buffer.alloc(3))])), null, 'an index with something behind it is unknown');
  assert.deepEqual(await complete(native.subarray(0, -1)), await complete(native), 'one that breaks off goes away');
});

test('the length and the index span clusters, chunk boundaries and reads of a long recording', async t => {
  const audio = Buffer.concat([PACKET_20_MS, Buffer.alloc(177, 0x1f)]);
  const clusters = Array.from({ length: 600 }, (_, second) => cluster(second * 1000, ...Array.from({ length: 50 }, (_, index) => block(index * 20, audio))));
  const native = recording({ clusters });
  assert(native.length > 5_000_000);
  // Chunks need not end where an element does.
  const chunks = [];
  for (let at = 0; at < native.length; at += 999_983) chunks.push(native.subarray(at, at + 999_983));
  /** @type {number[]} */
  const reads = [];
  const read = Blob.prototype.arrayBuffer;
  t.after(() => { Blob.prototype.arrayBuffer = read; });
  Blob.prototype.arrayBuffer = function () { reads.push(this.size); return read.call(this); };
  const { stopping } = await finish(environment(t), chunks);
  const result = await stopping;
  assert(reads.length > 20 && Math.max(...reads) <= 256 * 1024, 'the recording is never held in memory as a whole');
  const bytes = Buffer.from(await result.blob.arrayBuffer());
  // One entry for every two seconds of sound keeps the index small.
  const [first, second, ...others] = gained(bytes, native).points;
  assert.deepEqual([first, second, others], [[0, 1], [20, 1], Array.from({ length: 299 }, (_, index) => [(index + 1) * 2000, 1])]);
  assert.equal(gained(bytes, native).duration, 600_000);
});

test('the index has room for two days, and what comes after that still counts for the length', async () => {
  // Anybody can send a file made of nothing but places to start to a server that repairs recordings. An index of any length would use up its memory.
  const native = new Blob([recording({ clusters: Array.from({ length: 100_010 }, (_, index) => cluster(index * 2000, block(0))) })]);
  const completed = await fixWebmDuration(native);
  assert.equal(completed.size, native.size + 11 + 8 + 100_000 * 27);
  const head = Buffer.from(await completed.slice(0, 200).arrayBuffer());
  assert.equal(head.readDoubleBE(head.indexOf(Buffer.from('448988', 'hex')) + 3), 100_009 * 2000 + 20);
});

test('a frame is read whole wherever a read ends', async () => {
  const start = recording({ clusters: [cluster(0)] }).length;
  for (let before = 1; before <= 20; before++) {
    // The first frame ends this many bytes before the first read does, and the head of a cluster follows.
    const first = block(0, Buffer.concat([PACKET_20_MS, Buffer.alloc(256 * 1024 - before - start - 12)]));
    assert.equal(start + first.length, 256 * 1024 - before, 'the sample is what the test needs');
    assert.deepEqual(await complete(recording({ clusters: [cluster(0, first), cluster(20, block(0), block(20))] })),
      { duration: 60, points: [[0, 1], [20, 1]] }, `${before} bytes before the end of a read`);
  }
});

test('a video is indexed at its key frames, and its first entry serves every track', async () => {
  const clusters = [
    cluster(0, picture(0, true), sound(6), picture(33)),
    cluster(1000, sound(0), picture(10)),
    cluster(2100, sound(0), picture(4, true), picture(40, true)),
    cluster(2500, picture(0, true)),
    cluster(4100, picture(0, true), sound(60)),
  ];
  // Two seconds apart, like the sound of a recording without pictures.
  assert.deepEqual(await complete(recording({ tracks: PICTURE_AND_SOUND, clusters })), { duration: 4180, points: [[0, 1, 2], [6, 2], [2104, 1], [4100, 1]] });
  // A picture has no length of its own, so the recording ends with the later of the two.
  assert.equal(await lengthOf(recording({ tracks: PICTURE_AND_SOUND, clusters: [cluster(0, picture(0, true), sound(0), picture(70))] })), 70);
  assert.equal(await lengthOf(recording({ tracks: PICTURE_AND_SOUND, clusters: [cluster(0, picture(0, true), sound(60), picture(70))] })), 80);
  assert.equal(await lengthOf(recording({ tracks: element('1654ae6b', track('V_VP9')), clusters: [cluster(0, picture(0, true), picture(50))] })), 50);
  // The sound can begin before the first picture, or be alone in Firefox's layout without marks.
  const late = [cluster(0, sound(3, 0), sound(23, 0)), cluster(2500, picture(0, true), sound(9, 0))];
  assert.deepEqual(await complete(recording({ tracks: PICTURE_AND_SOUND, clusters: late })), { duration: 2529, points: [[3, 1, 2], [23, 2], [2500, 1]] });
});

test('pictures with transparency are indexed where a frame needs no earlier one', async () => {
  const tracks = element('1654ae6b', track('V_VP9'));
  const clusters = [cluster(0, transparent(0, true), transparent(40)), cluster(1000, transparent(0)), cluster(2000, transparent(0), transparent(30, true), transparent(60)), cluster(4000, transparent(0, true))];
  assert.deepEqual(await complete(recording({ tracks, clusters })), { duration: 4000, points: [[0, 1], [2030, 1], [4000, 1]] });
  // A recording that begins in the middle is indexed from its first key frame, and without one it only gains its length.
  for (const make of [transparent, picture]) {
    const middle = [cluster(0, make(0), make(40)), cluster(1000, make(0, true))];
    assert.deepEqual(await complete(recording({ tracks, clusters: middle })), { duration: 1000, points: [[1000, 1]] });
    assert.deepEqual(await complete(recording({ tracks, clusters: middle.slice(0, 1) })), { duration: 40, points: [] });
  }
});

test('packet durations follow the Opus table and the timestamp scale', async () => {
  const last = (/** @type {number[]} */ packet) => lengthOf(recording({ clusters: [cluster(0, block(0), block(100, Buffer.from(packet)))] }));
  // Configuration, frames per packet, expected milliseconds.
  for (const [config, code, count, expected] of [[0, 0, 0, 10], [3, 0, 0, 60], [11, 1, 0, 120], [12, 0, 0, 10], [15, 2, 0, 40],
    [16, 0, 0, 2.5], [31, 0, 0, 20], [31, 3, 3, 60], [31, 3, 0x83, 60], [28, 3, 48, 120]]) {
    assert.equal(await last([config << 3 | code, count, 9]), 100 + expected, `configuration ${config}, code ${code}`);
  }
  assert.equal(await last([31 << 3]), 120, 'a packet can be a single byte');
  assert.equal(await last([]), 100, 'an empty one has no length');
  assert.equal(await last([31 << 3 | 3, 0, 9]), null, 'a packet without frames is malformed');
  assert.equal(await last([3 << 3 | 3, 3, 9]), null, 'a packet cannot exceed 120 ms');
  const scale = (/** @type {string} */ value) => element('1549a966', element('2ad7b1', Buffer.from(value, 'hex')));
  // 0.1 ms units: the last packet starts at 2,000 units and lasts 200. The field uses the same units.
  assert.equal(await lengthOf(recording({ info: scale('0186a0'), clusters: [cluster(1000, block(1000))] })), 2200);
  assert.deepEqual(await complete(recording({ info: scale('0186a0'), clusters: [0, 10_000, 20_000, 30_000, 40_000].map(at => cluster(at, block(0), block(200))) })),
    { duration: 40_400, points: [[0, 1], [200, 1], [20_000, 1], [40_000, 1]] }, 'two seconds are 20,000 units');
  // A frame can come before the time that its cluster states, and the time can fill eight bytes.
  const stated = Buffer.concat([open('1f43b675'), element('e7', Buffer.from([0, 0, 0, 0, 0, 0, 3, 0xe8])), block(-20), block(0)]);
  assert.deepEqual(await complete(recording({ clusters: [cluster(0, block(0)), stated] })), { duration: 1020, points: [[0, 1], [980, 1]] });
  assert.equal(await lengthOf(recording({ info: element('1549a966', element('4d80', 'default scale')) })), 40);
  assert.equal(await lengthOf(recording({ info: scale('000000') })), null);
});

test('the size of Info stays readable at every width', async () => {
  // Info holds 10 bytes besides the name. One size byte reaches 126, because 127 means unknown.
  for (const padding of [4, 105, 106, 116, 117, 16_300, 16_362, 16_363, 16_374]) {
    const native = recording({ info: element('1549a966', SCALE, element('4d80', Buffer.alloc(padding, 0x61))) });
    assert.equal(await lengthOf(native), 40, `a writer name of ${padding} bytes`);
  }
  // Some writers always use eight bytes.
  const wide = Buffer.concat([Buffer.from('1549a96601', 'hex'), Buffer.from([0, 0, 0, 0, 0, 0, SCALE.length]), SCALE]);
  assert.equal(await lengthOf(recording({ info: wide })), 40);
});

test('any other layout comes back as it is', async t => {
  const known = Buffer.concat([INFO, TRACKS, cluster(0, block(0))]);
  const layouts = {
    'an index in front': recording({ tracks: Buffer.concat([TRACKS, element('1c53bb6b', element('bb', element('b3', Buffer.from([0]))))]) }),
    'a seek head': recording({ before: element('114d9b74', Buffer.alloc(8)) }),
    'an existing duration': recording({ info: element('1549a966', SCALE, element('4489', Buffer.alloc(8, 0x40))) }),
    'a segment of known size': Buffer.concat([EBML, Buffer.from('18538067', 'hex'), size(known.length), known]),
    // As fix-webm-duration would leave it, but there is no room for a length of eight bytes.
    'clusters inside the first one, with a duration of four bytes': recording({ info: element('1549a966', SCALE, element('4489', Buffer.from('447a0000', 'hex'))),
      clusters: [element('1f43b675', element('e7', uint(0)), block(0), cluster(1000, block(0)))] }),
    'uncompressed sound': recording({ tracks: element('1654ae6b', track('A_PCM/FLOAT/IEEE')) }),
    'an empty track list': recording({ tracks: element('1654ae6b') }),
    'a track without a number': recording({ tracks: element('1654ae6b', element('ae', element('83', Buffer.from([2])), element('86', 'A_OPUS'))) }),
    'a track without a type': recording({ tracks: element('1654ae6b', element('ae', element('d7', Buffer.from([1])), element('86', 'A_OPUS'))) }),
    'a checksum of Info, which would no longer be right': recording({ info: element('1549a966', element('bf', Buffer.alloc(4)), SCALE) }),
    // No browser writes these, so nothing here says what they mean for the length or the index.
    'a reference before its frame': recording({ tracks: element('1654ae6b', track('V_VP9')), clusters: [cluster(0, transparent(0, true), element('a0', element('fb', Buffer.from([0xce])), element('a1', frame(40, PICTURE, 0, 1))))] }),
    'transparency before its frame': recording({ tracks: element('1654ae6b', track('V_VP9')), clusters: [cluster(0, transparent(0, true), element('a0', element('75a1', element('a6', element('ee', Buffer.from([1])), element('a5', PICTURE))), element('a1', frame(40, PICTURE, 0, 1))))] }),
    'a frame with a duration': recording({ clusters: [cluster(0, block(0), element('a0', element('a1', frame(20, PACKET_20_MS, 0, 1)), element('9b', Buffer.from([40]))))] }),
    'a frame of an unknown track': recording({ clusters: [cluster(0, block(0), block(20, PACKET_20_MS, 0x80, 2))] }),
    'laced packets': recording({ clusters: [cluster(0, block(0, PACKET_20_MS, 0x82))] }),
    'a block without a cluster timestamp': recording({ clusters: [Buffer.concat([open('1f43b675'), block(0)])] }),
    'a block without flags': recording({ tracks: element('1654ae6b', track('V_VP9')), clusters: [cluster(0, transparent(0, true), element('a3', Buffer.from([0x81, 0, 20])), transparent(40, true))] }),
    'a block with an impossible size': recording({ clusters: [cluster(0, block(0), Buffer.from('a300', 'hex'), Buffer.alloc(20, 1))] }),
    'a frame before the start': recording({ clusters: [cluster(0, block(-1), block(20))] }),
    'a cluster with two timestamps': recording({ clusters: [cluster(0, block(0), element('e7', uint(5)), block(20))] }),
    'a timestamp of nine bytes': recording({ clusters: [Buffer.concat([open('1f43b675'), element('e7', Buffer.alloc(9)), block(0)])] }),
    'a cluster before the tracks': recording({ before: cluster(0) }),
    'another first element': Buffer.concat([element('ec', Buffer.alloc(3)), recording().subarray(EBML.length)]),
    'another second element': recording({ segment: open('1f43b675') }),
    'two Infos': recording({ before: INFO }),
    'an Info of 70 KB': recording({ info: element('1549a966', SCALE, element('4d80', Buffer.alloc(70_000, 0x61))) }),
    'Info after Tracks': recording({ info: TRACKS, tracks: INFO }),
    'two track lists': recording({ tracks: Buffer.concat([TRACKS, TRACKS]) }),
    'no audio': recording({ clusters: [] }),
    'unknown trailing data': recording({ after: element('ec', Buffer.alloc(3)) }),
    'trailing garbage': recording({ after: Buffer.alloc(5) }),
    'Info after the audio': recording({ info: Buffer.alloc(0), after: INFO }),
    'a child larger than Info': recording({ info: Buffer.concat([Buffer.from('1549a966', 'hex'), size(4), Buffer.from('2ad7b1', 'hex'), size(60)]) }),
    'not WebM at all': Buffer.from('OggS and then some more bytes'),
    'one byte': Buffer.from([0x1a]),
    'nothing': Buffer.alloc(0),
  };
  for (const [name, native] of Object.entries(layouts)) assert.equal(await complete(native), null, name);
  // The recorder treats an unreadable layout like an unknown one.
  assert.equal(await outcome(environment(t), layouts['trailing garbage']), null);
});

test('a recording cut at any byte keeps every byte and gains the length of its whole packets', async () => {
  const ends = { 175: 60, 189: 120, 203: 179, 217: 239, 231: 300 };
  let expected = null;
  for (let length = 0; length <= CHROMIUM.length; length++) {
    expected = ends[length] ?? expected;
    assert.equal(await lengthOf(CHROMIUM.subarray(0, length)), expected, `${length} bytes`);
  }
  assert.equal(expected, 300);
  // The same around a cluster, whose head and time can break off too.
  const native = recording({ clusters: [cluster(0, block(0)), cluster(1000, block(0, Buffer.concat([PACKET_20_MS, Buffer.alloc(200)])))] });
  for (let length = recording({ clusters: [cluster(0, block(0))] }).length; length < native.length; length++) {
    assert.equal(await lengthOf(native.subarray(0, length)), 20, `${length} bytes`);
  }
  assert.equal(await lengthOf(native), 1020);
});

test('what is added counts against maxBytes, and the index is the first to go', async t => {
  const env = environment(t);
  for (const [room, expected] of [[0, null], [10, null], [11, { duration: 300, points: [] }], [ADDED - 1, { duration: 300, points: [] }], [ADDED, { duration: 300, points: [[0, 1], [60, 1]] }]]) {
    assert.deepEqual(await outcome(env, CHROMIUM, { maxBytes: CHROMIUM.length + room }), expected, `${room} bytes left`);
  }
});

test('fixWebmDuration keeps the name and the type, and returns the same object when nothing is missing', async () => {
  const file = new File([CHROMIUM], 'Voice note 12.webm', { type: 'video/webm;codecs=opus' });
  const fixed = await fixWebmDuration(file);
  assert(fixed instanceof File);
  assert.deepEqual([fixed.name, fixed.type, fixed.size], ['Voice note 12.webm', 'video/webm;codecs=opus', CHROMIUM.length + ADDED]);
  assert.equal(await fixWebmDuration(fixed), fixed, 'a second pass finds nothing to do');
  // A recording read from a server or a database often has no type.
  const blob = await fixWebmDuration(new Blob([CHROMIUM]));
  assert(!(blob instanceof File));
  assert.deepEqual([blob.type, blob.size], ['', CHROMIUM.length + ADDED]);
  const unreadable = new Blob([CHROMIUM]);
  unreadable.slice = () => Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(new DOMException('The file is gone', 'NotReadableError')) });
  await assert.rejects(fixWebmDuration(unreadable), { name: 'NotReadableError' });
});

test('a stored file is completed from disk to disk, and is then complete', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'recstead-webm-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  const [source, target] = [fileURLToPath(new URL('./fixtures/recordings/firefox-video.webm', import.meta.url)), join(folder, 'fixed.webm')];
  const recording = await openAsBlob(source);
  const fixed = await fixWebmDuration(recording);
  assert.notEqual(fixed, recording);
  await writeFile(target, fixed.stream());
  assert.deepEqual(gained(await readFile(target), await readFile(source)), { duration: 4326, points: [[0, 1, 2], [6, 2]] });
  const again = await openAsBlob(target);
  assert.equal(await fixWebmDuration(again), again);
});

test('the function on the page about fix-webm-duration repairs a stored file, and leaves a good one alone', async t => {
  const page = (await readFile(new URL('../site/compare/fix-webm-duration.md', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const block = codeBlocks(page).find(({ code }) => code.includes('function repairFile')) ?? assert.fail('the page has no such function');
  const { code } = await transform(block.code.replace("'recstead/webm'", JSON.stringify(new URL('../dist/webm.js', import.meta.url).href)), { loader: 'ts' });
  const folder = await mkdtemp(join(tmpdir(), 'recstead-page-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'repair.mjs'), code);
  /** @type {{ repairFile: (path: string, target: string) => Promise<boolean> }} */
  const { repairFile } = await import(pathToFileURL(join(folder, 'repair.mjs')).href);
  const broken = await fixture('chromium-video.fix-webm-duration.webm');
  const [path, target] = ['stored.webm', 'repaired.webm'].map(name => join(folder, name));
  await writeFile(path, broken, { mode: 0o600 });
  assert.equal(await repairFile(path, target), true);
  const repaired = await readFile(target);
  assert(repaired.equals(Buffer.from(await (await fixWebmDuration(new Blob([broken]))).arrayBuffer())) && repaired.length > broken.length);
  assert((await readFile(path)).equals(broken), 'the old file stays');
  // Windows has no such modes.
  if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o600, 'a private recording stays private');
  await assert.rejects(repairFile(path, target), { code: 'EEXIST' }, 'nothing is overwritten');
  assert((await readFile(target)).equals(repaired));
  assert.equal(await repairFile(target, join(folder, 'again.webm')), false);
  assert.deepEqual((await readdir(folder)).sort(), ['repair.mjs', 'repaired.webm', 'stored.webm']);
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
  assert.equal(result.bytes, CHROMIUM.length + ADDED);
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
  // Long enough for two reads. The second one must not follow.
  const { recorder, stopping } = await finish(env, [CHROMIUM, block(300, Buffer.concat([PACKET_20_MS, Buffer.alloc(300_000)])), block(320)]);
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
  assert.equal(env.reads.length, 1);
});
