// A MediaRecorder that streams WebM cannot go back to write the length of the recording and an index
// into its header. A player then reports an infinite duration, or the 1 ms that Chromium writes to keep
// the place if the application calls requestData(). To seek, Chromium has to read everything on the way,
// and Firefox stays within the part that it has downloaded. This finds both in the encoded data and adds them.

const EBML = 0x1a45dfa3;
const VOID = 0xec;
const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const INFO = 0x1549a966;
const CRC_32 = 0xbf;
const TIMESTAMP_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_NUMBER = 0xd7;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;
const AUDIO = 0xe1;
const SAMPLING_FREQUENCY = 0xb5;
const CHANNELS = 0x9f;
const BIT_DEPTH = 0x6264;
const CLUSTER = 0x1f43b675;
const TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const BLOCK_ADDITIONS = 0x75a1;
const REFERENCE_BLOCK = 0xfb;
const CUES = 0x1c53bb6b;
const CUE_POINT = 0xbb;
const CUE_TIME = 0xb3;
const CUE_TRACK_POSITIONS = 0xb7;
const CUE_TRACK = 0xf7;
const CUE_CLUSTER_POSITION = 0xf1;

const READ_BYTES = 256 * 1024;
const HEAD_BYTES = 18; // The most that is read at once: a name of four bytes, a size of eight and the first six bytes of a frame.
const MAX_SECTION_BYTES = 64 * 1024; // Info and Tracks hold about a hundred bytes.
const SPACING_NS = 2_000_000_000; // Between two entries of the index.
const MAX_POINTS = 100_000; // Enough for two days. A file made to use up the memory gets no more either.

/** The `end` is null when the size is not known. It lies behind the last byte when the recording breaks off. */
interface Element { id: number; start: number; sizeAt: number; body: number; end: number | null }
interface Section extends Element { end: number }
/** `pcm` is how many bytes of uncompressed sound make a millisecond, and zero for any other codec. */
interface Track { number: number; video: boolean; pcm: number }
/** A frame where playback can start. Times are in timestamp units, and positions in bytes. */
interface Point { track: Track; time: number; block: number; cluster: number; clusterTime: number }

/** For any layout that no browser writes. Reading outside the recording raises the same. */
const unsupported = (): never => { throw new RangeError('Unsupported WebM layout'); };

/** Duration of one Opus packet, from its first two bytes (RFC 6716, section 3.1). */
function opusPacketMs(toc: number, count: number): number {
  const config = toc >> 3;
  const frame = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const frames = (toc & 3) === 0 ? 1 : (toc & 3) === 3 ? count & 63 : 2;
  const total = (frame ?? 0) * frames;
  return total > 0 && total <= 120 ? total : unsupported();
}

/** The size field of an element with all bits set, which means "unknown". It takes the same room. */
const unknownSize = ({ sizeAt, body }: Element): Uint8Array<ArrayBuffer> => {
  const field = new Uint8Array(body - sizeAt).fill(0xff);
  field[0] = 0x1ff >> field.length;
  return field;
};

/** Find the duration and the places where playback can start. Null for a layout that is not known here. */
async function scan(recording: Blob, wanted: () => boolean, measuredMs: number) {
  let view = new DataView(new ArrayBuffer(0));
  let base = 0;
  // Asked before every await: a long recording has thousands of packets in each block read.
  const loaded = (position: number, length: number): boolean =>
    position >= base && Math.min(position + length, recording.size) <= base + view.byteLength;
  const load = async (position: number, length: number): Promise<void> => {
    view = new DataView(await recording.slice(position, position + Math.max(length, READ_BYTES)).arrayBuffer());
    base = position;
    if (!wanted()) unsupported();
  };
  const byte = (position: number): number => view.getUint8(position - base);
  const unsigned = (from: number, to: number): number => {
    let value = 0;
    for (let position = from; position < to; position++) value = value * 256 + byte(position);
    return value;
  };
  /** Parse an element header that load() has already made available. Null if the recording ends within it. */
  const parse = (start: number): Element | null => {
    const idWidth = Math.clz32(byte(start)) - 23;
    if (idWidth > 4) return unsupported();
    const sizeAt = start + idWidth;
    if (sizeAt >= recording.size) return null;
    const first = byte(sizeAt);
    const sizeWidth = Math.clz32(first) - 23;
    if (sizeWidth > 8) return unsupported();
    const body = sizeAt + sizeWidth;
    if (body > recording.size) return null;
    let size = first & (0xff >> sizeWidth);
    let unknown = size === 0xff >> sizeWidth;
    for (let at = sizeAt + 1; at < body; at++) { size = size * 256 + byte(at); unknown &&= byte(at) === 0xff; }
    return { id: unsigned(start, sizeAt), start, sizeAt, body, end: unknown ? null : body + size };
  };
  const float = ({ body, end }: Section): number =>
    end - body === 4 ? view.getFloat32(body - base) : end - body === 8 ? view.getFloat64(body - base) : unsupported();
  const children = async (parent: Section): Promise<Section[]> => {
    if (parent.end - parent.body > MAX_SECTION_BYTES) return unsupported();
    if (!loaded(parent.body, parent.end - parent.body)) await load(parent.body, parent.end - parent.body);
    const found = [];
    for (let position = parent.body; position < parent.end;) {
      const child = parse(position);
      if (!child || child.end === null || child.end > parent.end) return unsupported();
      found.push({ ...child, end: child.end });
      position = child.end;
    }
    return found;
  };

  await load(0, HEAD_BYTES);
  const header = parse(0);
  if (header?.id !== EBML || header.end === null) return null;
  if (!loaded(header.end, HEAD_BYTES)) await load(header.end, HEAD_BYTES);
  const segment = parse(header.end);
  if (segment?.id !== SEGMENT) return null;

  let info: Section | null = null;
  let stored: Section | null = null; // The duration, if it has a place.
  let stated = 0; // What it says.
  let scale = 1_000_000; // Nanoseconds in one timestamp unit; this is the format's default.
  const tracks = new Map<number, Track>();
  let lead: Track | undefined; // The track that players seek by.
  let firstCluster: Element | null = null;
  let broken = (segment.end ?? 0) > recording.size; // The recording ends in the middle of something.
  let cluster = 0;
  let clusterTime: number | null = null;
  let group = Infinity;
  let block = 0;
  const points: Point[] = [];
  let duration = 0; // In timestamp units, as it is stored.
  let first = Infinity; // The times of the first and the last frame, and how long the last one comes after the one before.
  let latest = -Infinity;
  let gap = 0;
  let mediaEnd = recording.size;
  for (let position = segment.body; position < recording.size;) {
    if (!loaded(position, HEAD_BYTES)) await load(position, HEAD_BYTES);
    const element = parse(position);
    // Every chunk from Chromium ends with the first byte of the next element.
    if (!element) { broken = true; break; }
    const { id, start, body, end } = element;
    if (id === CLUSTER && info && lead) {
      firstCluster ??= element;
      cluster = start;
      clusterTime = null;
      position = body;
      continue;
    }
    if (id === BLOCK_GROUP) {
      group = start;
      position = body;
      continue;
    }
    if (end === null) return null;
    if ((id === SIMPLE_BLOCK || id === BLOCK) && clusterTime !== null) {
      if (end > recording.size) { broken = true; break; }
      // Track number, a signed 16-bit timestamp relative to the cluster, flags, then the packet.
      const packet = body + 4;
      const track = tracks.get(byte(body) - 0x80);
      const flags = byte(packet - 1);
      const time = clusterTime + view.getInt16(body + 1 - base);
      if (!track || (flags & 0x06) !== 0 || time < 0 || end < packet) return null; // A long track number, or lacing.
      const packetMs = track.pcm ? (end - packet) / track.pcm : track.video || end === packet ? 0 : opusPacketMs(byte(packet), end > packet + 1 ? byte(packet + 1) : 0);
      duration = Math.max(duration, time + packetMs * 1_000_000 / scale);
      first = Math.min(first, time);
      if (time >= latest) {
        gap = time - latest;
        latest = time;
      }
      block = start;
      // Firefox does not mark its sound as key frames, yet a decoder can start at any packet.
      const key = !track.video || id === BLOCK || (flags & 0x80) !== 0;
      const last = points[points.length - 1];
      // Chromium ignores an index with a single entry, so the second frame gets one too.
      if (key && points.length < MAX_POINTS && (!last || points.length === 1 || (track === lead && (clusterTime - last.clusterTime) * scale >= SPACING_NS))) {
        points.push({ track, time, block, cluster, clusterTime });
      }
    } else if (id === REFERENCE_BLOCK && block > group) {
      // The frame in this group needs an earlier one.
      if (points[points.length - 1]?.block === block) points.pop();
    } else if (id === BLOCK_ADDITIONS && block > group) {
      // The transparency of the frame in this group.
    } else if (id === TIMESTAMP && cluster > 0 && clusterTime === null && end - body <= 8) {
      if (end > recording.size) { broken = true; break; }
      clusterTime = unsigned(body, end);
    } else if (!info && (id === VOID || (id === SEEK_HEAD && end === body))) {
      // Room for a list of what is where, which stayed empty. A list with entries means that the file is finished.
    } else if (id === CUES && end >= recording.size) {
      // WebKit adds its index here, and so does Chromium after requestData(). No player looks for it here. It can be cut off.
      mediaEnd = start;
    } else if (id === INFO && !info && !lead) {
      info = { ...element, end };
      for (const child of await children(info)) {
        if (child.id === DURATION) {
          if (stored) return null;
          stored = child;
          stated = float(child);
        }
        if (child.id === TIMESTAMP_SCALE) scale = unsigned(child.body, child.end);
        // A checksum would no longer be right.
        if (child.id === CRC_32) return null;
      }
    } else if (id === TRACKS && !lead) {
      for (const entry of await children({ ...element, end })) {
        const fields = await children(entry);
        const field = (id: number) => fields.find(field => field.id === id);
        const number = field(TRACK_NUMBER), type = field(TRACK_TYPE), codec = field(CODEC_ID), audio = field(AUDIO);
        if (entry.id !== TRACK_ENTRY || !number || !type || !codec) return null;
        const name = String.fromCharCode(...new Uint8Array(view.buffer, codec.body - base, codec.end - codec.body));
        const track = { number: unsigned(number.body, number.end), video: unsigned(type.body, type.end) === 1, pcm: 0 };
        if (name.startsWith('A_PCM') && audio) {
          const format = await children(audio);
          const [rate, channels, depth] = [SAMPLING_FREQUENCY, CHANNELS, BIT_DEPTH].map(id => format.find(part => part.id === id));
          if (rate && channels && depth) track.pcm = float(rate) * unsigned(channels.body, channels.end) * unsigned(depth.body, depth.end) / 8000;
        }
        // Browsers record no other sound, and no subtitles.
        if (!track.video && name !== 'A_OPUS' && !(track.pcm > 0)) return null;
        tracks.set(track.number, track);
        if (!lead || track.video) lead = track;
      }
    } else return null;
    position = end;
  }
  if (!info || !firstCluster || block === 0 || scale === 0) return null;
  // Firefox derives from these times up to where it has a recording. If the length says a millisecond more, a recording of
  // less than five seconds starts 15 seconds late from a blob: address. So the last packet counts only as far as that.
  duration = Math.min(duration, latest + Math.max(0, gap - first)) || duration;
  // Browsers store no picture while nothing moves. Without sound, only a clock knows how long the last one was there:
  // the one behind the length in the file, or else the application's. That one counts from a second more, because within
  // a second it only shows how long the recorder took to start and to stop. Pictures that end within five seconds would pay
  // for it with the 15 seconds above, unless there is only one.
  if (!broken && (duration === 0 || duration * scale >= 5_000_000_000) && [...tracks.values()].every(track => track.video)) {
    const known = stated > 1 && stated < Infinity;
    const clock = known ? stated : measuredMs * (1_000_000 / scale);
    // It has to fit into the four bytes that Chromium keeps for it.
    if ((clock - duration) * scale >= (known ? 0 : 1_000_000_000) && Math.fround(clock) < Infinity) duration = clock;
  }
  if (duration === 0 || duration === Infinity || (points.length === 0 && stated === duration)) return null;
  // Chromium ignores an index with a single entry. It finds a picture without one, but not Firefox's sound.
  const [only] = points;
  if (only && points.length === 1 && !only.track.video) points.push(only);
  // As a browser streams it, without the sizes of the segment and the first cluster. The segment grows. And the package
  // fix-webm-duration writes a size for that cluster which reaches to the end of the file, or far beyond if the file is
  // large. The others then lie inside it, and WebKit does not play that.
  const streamed = new Blob([recording.slice(0, segment.sizeAt), unknownSize(segment), recording.slice(segment.body, firstCluster.sizeAt),
    unknownSize(firstCluster), recording.slice(firstCluster.body)]);
  return { streamed, origin: segment.body, info, stored, duration, tracks, points, firstCluster: firstCluster.start, mediaEnd };
}

/** The lowest bytes of a whole number, the highest first. */
function numberField(value: number, width: number): number[] {
  const bytes: number[] = [];
  for (let rest = value; bytes.length < width; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return bytes;
}

/** The size of an element. The highest bit that is set tells a reader how many bytes the field has. */
function sizeField(size: number): number[] {
  let width = 1;
  // All bits set means "unknown size", so a width holds one value less than it seems to.
  while (size >= 2 ** (7 * width) - 1) width++;
  return numberField(size + 2 ** (7 * width), width);
}

const encode = (id: number, body: number[]): number[] =>
  [...numberField(id, id > 0xffff ? 4 : id > 0xff ? 2 : 1), ...sizeField(body.length), ...body];

/**
 * Return the recording with its duration in the header and an index behind it. The duration is where the
 * last packet of sound ends or the last picture starts, whichever is later, less up to the length of that
 * packet for Firefox's sake. Without sound, a longer time in the header counts too, and `measuredMs` if it is
 * at least a second longer, but not below five seconds. Rejects with a RangeError, or resolves to null, unless
 * the recording is one that a browser has streamed, with everything in it known here. Leaves out the index if
 * only that exceeds `maxBytes`.
 */
export async function completeWebm(recording: Blob, maxBytes: number, wanted: () => boolean, measuredMs = 0): Promise<Blob | null> {
  const found = await scan(recording, wanted, measuredMs);
  if (!found) return null;
  const { streamed, origin, info, stored, tracks, points, firstCluster, mediaEnd } = found;
  const length = new DataView(new ArrayBuffer(stored ? stored.end - stored.body : 8));
  length[length.byteLength === 4 ? 'setFloat32' : 'setFloat64'](0, found.duration);
  const duration = encode(DURATION, [...new Uint8Array(length.buffer)]);
  const size = sizeField(info.end - info.body + duration.length);
  const head = new Blob(stored
    ? [streamed.slice(0, stored.body), length, streamed.slice(stored.end, firstCluster)]
    : [streamed.slice(0, info.sizeAt), new Uint8Array(size), streamed.slice(info.body, info.end), new Uint8Array(duration), streamed.slice(info.end, firstCluster)]);
  const media = streamed.slice(firstCluster, mediaEnd);
  /** The index with every cluster moved by this many bytes, which does not change its size. */
  const index = (distance: number): Uint8Array<ArrayBuffer> => new Uint8Array(encode(CUES, points.flatMap(({ track, time, cluster }, at) => encode(CUE_POINT, [
    ...encode(CUE_TIME, numberField(time, 8)),
    // Every track can be read from where the recording starts. FFmpeg cannot seek back to there without this.
    ...(at === 0 ? [...tracks.values()] : [track]).flatMap(({ number }) => encode(CUE_TRACK_POSITIONS, [
      ...encode(CUE_TRACK, [number]),
      ...encode(CUE_CLUSTER_POSITION, numberField(cluster + distance - origin, 8)),
    ])),
  ]))));
  const indexBytes = index(0).length;
  const room = maxBytes - head.size - media.size;
  if (room < 0) return null;
  const parts = points.length > 0 && indexBytes <= room ? [head, index(head.size - firstCluster + indexBytes), media] : [head, media];
  return new Blob(parts, { type: recording.type });
}
