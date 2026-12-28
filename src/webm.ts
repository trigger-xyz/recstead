import { toFile } from './core/output.js';
import { completeWebm } from './core/webm.js';

/**
 * Adds what the browser leaves out of a WebM recording when it delivers it in chunks: the length and an
 * index. With them, a player shows the length, seeks at once and can play the recording again. The frames
 * stay as they are.
 *
 * Resolves to the same object if nothing is missing, or if the file is not built the way browsers build one.
 * Rejects only if the recording cannot be read. Also works in Node.js.
 */
export function fixWebmDuration(recording: File): Promise<File>;
/** The same for a recording without a file name. */
export function fixWebmDuration(recording: Blob): Promise<Blob>;
export async function fixWebmDuration(recording: Blob): Promise<Blob> {
  let complete: Blob | null;
  try { complete = await completeWebm(recording); }
  catch (error) {
    // Raised for a layout that no browser writes, and for data that ends too early to be one.
    if (error instanceof RangeError) return recording;
    throw error;
  }
  if (!complete) return recording;
  return 'name' in recording ? toFile([complete], recording.type, String(recording.name)) : complete;
}
