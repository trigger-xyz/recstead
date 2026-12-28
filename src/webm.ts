import { toFile } from './core/output.js';
import { completeWebm } from './core/webm.js';

/** A `File`, where the platform declares one. The types of Node.js 18 do not. */
type NamedFile = typeof globalThis extends { File: { prototype: infer Named } } ? Named : never;

/**
 * Adds what the browser leaves out of a WebM recording when it delivers it in chunks: the length and an
 * index. With them, a player shows the length, seeks at once and can play the recording again. The frames
 * stay as they are.
 *
 * Browsers store no picture while nothing moves, so a video without sound does not say how long its last
 * picture was there. Pass how many milliseconds you recorded if you know it. The number counts if it is at
 * least a second longer than the pictures, and if the last one comes after five seconds or is the only one:
 * in a shorter video, Firefox would start 15 seconds late. With sound it has no effect, because sound says it
 * more precisely.
 *
 * Resolves to the same object if nothing is missing, or if the file is not built the way browsers build one.
 * Rejects only if the recording cannot be read. Also works in Node.js.
 */
export function fixWebmDuration(recording: NamedFile, milliseconds?: number): Promise<NamedFile>;
/** The same for a recording without a file name. */
export function fixWebmDuration(recording: Blob, milliseconds?: number): Promise<Blob>;
export async function fixWebmDuration(recording: Blob, milliseconds?: number): Promise<Blob> {
  let complete: Blob | null;
  try { complete = await completeWebm(recording, Infinity, () => true, milliseconds); }
  catch (error) {
    // Raised for a layout that no browser writes, and for data that ends too early to be one.
    if (error instanceof RangeError) return recording;
    throw error;
  }
  if (!complete) return recording;
  return 'name' in recording ? toFile([complete], recording.type, String(recording.name)) : complete;
}
