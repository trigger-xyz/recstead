import { toFile } from './core/output.js';
import { completeWebm } from './core/webm.js';

/** A `File`. The types of Node.js 18 have it in `node:buffer` only, and what they have in common is the name. */
type NamedFile = typeof globalThis extends { File: { prototype: infer Named } } ? Named
  : Blob & { readonly name: string; readonly lastModified: number };
/** A `Blob` or `File` whose types are not those of the browser, such as one from `node:buffer` in a project that has both. */
interface OtherBlob {
  readonly size: number;
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  stream(): unknown;
  slice(start?: number, end?: number, type?: string): OtherBlob;
}

/** The recording as a `Blob` from which another one can be made. That would take one of another implementation for text. */
async function own(recording: Blob): Promise<Blob> {
  try { Blob.prototype.slice.call(recording, 0, 0); return recording; }
  catch { return new Blob([await recording.arrayBuffer()], { type: recording.type }); }
}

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
 * Rejects if the recording cannot be read, or if it has a file name and nothing here can make a `File`.
 * Also works in Node.js.
 */
export function fixWebmDuration(recording: NamedFile, milliseconds?: number): Promise<NamedFile>;
/** The same for a recording without a file name. */
export function fixWebmDuration(recording: Blob, milliseconds?: number): Promise<Blob>;
/** The same for a `Blob` or `File` from `node:buffer`, in a project that also has the types of a browser. */
export function fixWebmDuration<Recording extends OtherBlob>(recording: Recording, milliseconds?: number):
  Promise<ReturnType<Recording['slice']> & Pick<Recording, Extract<keyof Recording, 'name' | 'lastModified' | 'webkitRelativePath'>>>;
/** Again without a file name. TypeScript goes by the last declaration where the function is passed on, as in `loading.then(fixWebmDuration)`. */
export function fixWebmDuration(recording: Blob, milliseconds?: number): Promise<Blob>;
export async function fixWebmDuration(recording: Blob, milliseconds?: number): Promise<Blob> {
  const readable = await own(recording);
  let complete: Blob | null;
  try { complete = await completeWebm(readable, Infinity, () => true, milliseconds); }
  catch (error) {
    // Raised for a layout that no browser writes, and for data that ends too early to be one.
    if (error instanceof RangeError) return recording;
    throw error;
  }
  if (!complete) return recording;
  return 'name' in recording ? toFile([complete], recording.type, String(recording.name)) : complete;
}
