/**
 * Runs in a page. Builds what a browser records in chunks, with any size: a real recording of less than five seconds, and
 * behind it clusters of five seconds with 150 frames of random bytes. The clusters share their bytes, so several gigabytes
 * need only seven megabytes.
 * @param {{ start: string; megabytes: number }} options `start` is the real recording, in Base64.
 */
export function longRecording({ start, megabytes }) {
  const noise = crypto.getRandomValues(new Uint8Array(65_536));
  const frames = Array.from({ length: 150 }, (_, index) => {
    const frame = new Uint8Array(48_900);
    const view = new DataView(frame.buffer);
    view.setUint8(0, 0xa3);
    view.setUint32(1, 0x1000_0000 + frame.length - 5);
    view.setUint8(5, 0x81);
    view.setInt16(6, Math.round(index * 1000 / 30));
    view.setUint8(8, index === 0 ? 0x80 : 0);
    frame.set(noise.subarray(0, frame.length - 9), 9);
    return frame;
  });
  const media = new Blob(frames);
  const clusters = Math.ceil(megabytes * 2 ** 20 / media.size);
  const parts = Array.from({ length: clusters }, (_, index) => {
    const head = new DataView(new ArrayBuffer(18));
    head.setUint32(0, 0x1f43b675);
    head.setBigUint64(4, 0x01ff_ffff_ffff_ffffn);
    head.setUint16(12, 0xe784);
    head.setUint32(14, (index + 1) * 5000);
    return [head, media];
  });
  const recording = new Blob([Uint8Array.from(atob(start), letter => letter.charCodeAt(0)), ...parts.flat()], { type: 'video/webm' });
  // Up to the start of its last frame.
  return { recording, milliseconds: (clusters + 1) * 5000 - Math.round(1000 / 30) };
}
