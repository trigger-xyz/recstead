// A MediaRecorder that streams WebM cannot go back to write the length of the recording into the
// header. Chromium leaves the field out and Firefox leaves it at zero, so an audio player reports an
// infinite duration. This reads the length from the encoded audio and completes that one field.
import { toFile } from './output.js';

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const INFO = 0x1549a966;
const TIMESTAMP_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const CODEC_ID = 0x86;
const CLUSTER = 0x1f43b675;
const TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;

const READ_BYTES = 256 * 1024;
const HEAD_BYTES = 18; // A four-byte identifier, an eight-byte size and the first six bytes of the body.
const MAX_SECTION_BYTES = 64 * 1024; // Info and Tracks hold about a hundred bytes.
const DURATION_BYTES = 11;

interface Element { id: number; body: number; end: number | null; sizeAt: number; sizeWidth: number }

/** Raised for any layout other than the one below. The caller keeps the native recording. */
const unsupported = (): never => { throw new Error('Unsupported WebM layout'); };

/** Duration of one Opus packet, from its first two bytes (RFC 6716, section 3.1). */
function opusPacketMs(toc: number, count: number): number {
  const config = toc >> 3;
  const frame = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const frames = (toc & 3) === 0 ? 1 : (toc & 3) === 3 ? count & 63 : 2;
  const total = (frame ?? 0) * frames;
  return total > 0 && total <= 120 ? total : unsupported();
}

/**
 * Return the recording with its duration in the header. Rejects, or resolves to null, when the
 * recording is not exactly the layout that needs it: one streamed Opus track, no index to
 * invalidate, no duration but zero, and nothing unread or unrecognized up to its last byte.
 */
export async function withWebmDuration(recording: File, maxBytes: number, wanted: () => boolean): Promise<File | null> {
  let view = new DataView(new ArrayBuffer(0));
  let base = 0;
  // Asked before every await: a long recording has thousands of packets in each block read.
  const loaded = (position: number, length: number): boolean =>
    position >= base && Math.min(position + length, recording.size) <= base + view.byteLength;
  const load = async (position: number, length: number): Promise<void> => {
    view = new DataView(await recording.slice(position, position + Math.max(length, READ_BYTES)).arrayBuffer());
    base = position;
  };
  // Reading past the last byte throws, so a truncated element is never mistaken for a whole one.
  const byte = (position: number): number => view.getUint8(position - base);
  const unsigned = (from: number, to: number): number => {
    let value = 0;
    for (let position = from; position < to; position++) value = value * 256 + byte(position);
    return value;
  };
  /** Parse an element header that load() has already made available. */
  const parse = (position: number): Element => {
    const idWidth = Math.clz32(byte(position)) - 23;
    if (idWidth > 4) return unsupported();
    const sizeAt = position + idWidth;
    const first = byte(sizeAt);
    const sizeWidth = Math.clz32(first) - 23;
    if (sizeWidth > 8) return unsupported();
    const body = sizeAt + sizeWidth;
    let size = first & (0xff >> sizeWidth);
    let unknown = size === 0xff >> sizeWidth;
    for (let at = sizeAt + 1; at < body; at++) { size = size * 256 + byte(at); unknown &&= byte(at) === 0xff; }
    const end = unknown ? null : body + size;
    if (end !== null && end > recording.size) return unsupported();
    return { id: unsigned(position, sizeAt), body, end, sizeAt, sizeWidth };
  };
  /** The children of a small element whose size is known. */
  const children = async (parent: Element): Promise<{ id: number; body: number; end: number }[]> => {
    if (parent.end === null || parent.end - parent.body > MAX_SECTION_BYTES) return unsupported();
    if (!loaded(parent.body, parent.end - parent.body)) await load(parent.body, parent.end - parent.body);
    const found = [];
    for (let position = parent.body; position < parent.end;) {
      const child = parse(position);
      if (child.end === null || child.end > parent.end) return unsupported();
      found.push({ id: child.id, body: child.body, end: child.end });
      position = child.end;
    }
    return found;
  };

  let position = 0;
  await load(position, HEAD_BYTES);
  const header = parse(position);
  if (header.id !== EBML || header.end === null) return null;
  position = header.end;
  if (!loaded(position, HEAD_BYTES)) await load(position, HEAD_BYTES);
  const segment = parse(position);
  if (segment.id !== SEGMENT || segment.end !== null) return null;
  position = segment.body;

  let info: Element | null = null;
  let zero: number | null = null; // Where a duration of zero is stored, as the eight bytes of a number.
  let scale = 1_000_000; // Nanoseconds in one timestamp unit; this is the format's default.
  let opus = false;
  let cluster: number | null = null;
  let inCluster = false;
  let durationMs = 0;
  while (position < recording.size) {
    if (!loaded(position, HEAD_BYTES)) {
      await load(position, HEAD_BYTES);
      if (!wanted()) return null;
    }
    const element = parse(position);
    if (element.id === CLUSTER && element.end === null && info && opus) {
      inCluster = true;
      cluster = null;
      position = element.body;
      continue;
    }
    if (element.end === null) return null;
    if (element.id === SIMPLE_BLOCK && cluster !== null) {
      // Track number, a signed 16-bit timestamp relative to the cluster, flags, then the packet.
      const packet = element.body + 4;
      if (element.end <= packet) return null;
      if (byte(element.body) < 0x80 || (byte(packet - 1) & 0x06) !== 0) return null; // A long track number, or lacing.
      const units = cluster + view.getInt16(element.body + 1 - base);
      durationMs = Math.max(durationMs, units * scale / 1_000_000 + opusPacketMs(byte(packet), element.end > packet + 1 ? byte(packet + 1) : 0));
    } else if (element.id === TIMESTAMP && inCluster && cluster === null && element.end - element.body <= 6) {
      cluster = unsigned(element.body, element.end);
    } else if (element.id === SEEK_HEAD && element.end === element.body && !info) {
      // An empty index points at nothing that could move.
    } else if (element.id === INFO && !info && !inCluster) {
      info = element;
      for (const child of await children(element)) {
        if (child.id === DURATION) {
          // Any other duration is right, or is not ours to correct.
          if (zero !== null || child.end - child.body !== 8 || view.getFloat64(child.body - base) !== 0) return null;
          zero = child.body;
        }
        if (child.id === TIMESTAMP_SCALE) scale = unsigned(child.body, child.end);
      }
    } else if (element.id === TRACKS && !opus && !inCluster) {
      const tracks = await children(element);
      const track = tracks[0];
      if (tracks.length !== 1 || !track || track.id !== TRACK_ENTRY) return null;
      const codec = (await children({ ...track, sizeAt: 0, sizeWidth: 0 })).find(child => child.id === CODEC_ID);
      if (!codec || String.fromCharCode(...new Uint8Array(view.buffer, codec.body - base, codec.end - codec.body)) !== 'A_OPUS') return null;
      opus = true;
    } else return null;
    position = element.end;
  }
  if (!info || info.end === null || durationMs <= 0 || !(scale > 0)) return null;

  const duration = new DataView(new ArrayBuffer(DURATION_BYTES));
  duration.setUint16(0, DURATION);
  duration.setUint8(2, 0x88); // Eight bytes follow.
  duration.setFloat64(3, durationMs * 1_000_000 / scale);
  if (zero !== null) {
    return toFile([recording.slice(0, zero), duration.buffer.slice(3), recording.slice(zero + 8)], recording.type);
  }
  const size = info.end - info.body + DURATION_BYTES;
  // All bits set means "unknown size", so a width holds one value less than it seems to.
  const width = size < 2 ** (7 * info.sizeWidth) - 1 ? info.sizeWidth : info.sizeWidth + 1;
  if (width > 6 || recording.size + DURATION_BYTES + width - info.sizeWidth > maxBytes) return null;
  const sizeField = new Uint8Array(width);
  for (let index = width - 1, rest = size + 2 ** (7 * width); index >= 0; index--, rest = Math.floor(rest / 256)) sizeField[index] = rest % 256;
  return toFile([recording.slice(0, info.sizeAt), sizeField, recording.slice(info.body, info.end), duration,
    recording.slice(info.end)], recording.type);
}
