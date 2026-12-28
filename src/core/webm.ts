// A MediaRecorder that streams WebM cannot go back to write the length of the recording and an index
// into its header. A player then reports an infinite duration. To seek, Chromium has to read everything
// on the way, and Firefox stays within the part that it has downloaded. This finds both in the encoded
// data and adds them.

const EBML = 0x1a45dfa3;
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
interface Track { number: number; video: boolean; opus: boolean }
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
async function scan(recording: Blob, wanted: () => boolean) {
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
  let stored: number | null = null; // Where the duration is, as the eight bytes of a number.
  let stated = false; // The duration is not zero.
  let scale = 1_000_000; // Nanoseconds in one timestamp unit; this is the format's default.
  const tracks = new Map<number, Track>();
  let lead: Track | undefined; // The track that players seek by.
  let firstCluster: Element | null = null;
  let nested = false;
  let cluster = 0;
  let clusterTime: number | null = null;
  let group = Infinity;
  let block = 0;
  const points: Point[] = [];
  let duration = 0; // In timestamp units, as it is stored.
  let mediaEnd = recording.size;
  for (let position = segment.body; position < recording.size;) {
    if (!loaded(position, HEAD_BYTES)) await load(position, HEAD_BYTES);
    const element = parse(position);
    // Every chunk from Chromium ends with the first byte of the next element.
    if (!element) break;
    const { id, start, body, end } = element;
    if (id === CLUSTER && info && lead) {
      // The package fix-webm-duration writes the duration, and a size for the first cluster that reaches to the end of
      // the file, or far beyond if the file is large. The others then lie inside it, and WebKit does not play that.
      // Any other file that says where it ends, or how long it lasts, is finished.
      if (!firstCluster) {
        if ((stated || segment.end !== null) && (end === null || end < recording.size)) return null;
        firstCluster = element;
      } else nested ||= firstCluster.end !== null && firstCluster.end >= recording.size;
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
      if (end > recording.size) break;
      // Track number, a signed 16-bit timestamp relative to the cluster, flags, then the packet.
      const packet = body + 4;
      const track = tracks.get(byte(body) - 0x80);
      const flags = byte(packet - 1);
      const time = clusterTime + view.getInt16(body + 1 - base);
      if (!track || (flags & 0x06) !== 0 || time < 0 || end < packet) return null; // A long track number, or lacing.
      const packetMs = track.opus && end > packet ? opusPacketMs(byte(packet), end > packet + 1 ? byte(packet + 1) : 0) : 0;
      duration = Math.max(duration, time + packetMs * 1_000_000 / scale);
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
      if (end > recording.size) break;
      clusterTime = unsigned(body, end);
    } else if (id === SEEK_HEAD && end === body && !info) {
      // An empty index points at nothing that could move.
    } else if (id === CUES && end >= recording.size) {
      // WebKit adds its index here, where no player looks for it. It can be cut off.
      mediaEnd = start;
    } else if (id === INFO && !info && !lead) {
      info = { ...element, end };
      for (const child of await children(info)) {
        if (child.id === DURATION) {
          if (stored !== null || child.end - child.body !== 8) return null;
          stored = child.body;
          stated = view.getFloat64(stored - base) !== 0;
        }
        if (child.id === TIMESTAMP_SCALE) scale = unsigned(child.body, child.end);
        // A checksum would no longer be right.
        if (child.id === CRC_32) return null;
      }
    } else if (id === TRACKS && !lead) {
      for (const entry of await children({ ...element, end })) {
        const fields = await children(entry);
        const number = fields.find(field => field.id === TRACK_NUMBER);
        const type = fields.find(field => field.id === TRACK_TYPE);
        const codec = fields.find(field => field.id === CODEC_ID);
        if (entry.id !== TRACK_ENTRY || !number || !type || !codec) return null;
        const name = String.fromCharCode(...new Uint8Array(view.buffer, codec.body - base, codec.end - codec.body));
        // Players find the exact length of uncompressed sound without help.
        if (name.startsWith('A_PCM')) return null;
        const track = { number: unsigned(number.body, number.end), video: unsigned(type.body, type.end) === 1, opus: name === 'A_OPUS' };
        tracks.set(track.number, track);
        if (!lead || track.video) lead = track;
      }
    } else return null;
    position = end;
  }
  if (!info || !firstCluster || duration === 0 || scale === 0) return null;
  // That package writes a zero if it was given one. Without any duration, the file is from other software.
  if (!nested && (stated || (segment.end !== null && stored === null))) return null;
  // Back to what the browser had written, with every byte in its place.
  const streamed = !nested && segment.end === null ? recording : new Blob([recording.slice(0, segment.sizeAt), unknownSize(segment),
    recording.slice(segment.body, firstCluster.sizeAt), unknownSize(firstCluster), recording.slice(firstCluster.body)]);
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
 * Return the recording with its duration in the header and an index behind it. The duration is the end
 * of the last Opus packet or the start of the last frame of any other track, whichever is later. Rejects
 * with a RangeError, or resolves to null, unless the recording is one that a browser has streamed, with
 * everything in it known here. Leaves out the index if only that exceeds `maxBytes`.
 */
export async function completeWebm(recording: Blob, maxBytes = Infinity, wanted = (): boolean => true): Promise<Blob | null> {
  const found = await scan(recording, wanted);
  if (!found) return null;
  const { streamed, origin, info, stored, tracks, points, firstCluster, mediaEnd } = found;
  const length = new DataView(new ArrayBuffer(8));
  length.setFloat64(0, found.duration);
  const duration = encode(DURATION, [...new Uint8Array(length.buffer)]);
  const size = sizeField(info.end - info.body + duration.length);
  const head = new Blob(stored === null
    ? [streamed.slice(0, info.sizeAt), new Uint8Array(size), streamed.slice(info.body, info.end), new Uint8Array(duration), streamed.slice(info.end, firstCluster)]
    : [streamed.slice(0, stored), length, streamed.slice(stored + 8, firstCluster)]);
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
