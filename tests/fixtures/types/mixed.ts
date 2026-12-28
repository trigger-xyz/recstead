// A program with the types of a browser and of Node.js, such as a Next.js application. The two have a Blob each, and neither fits the other.
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { fixWebmDuration } from 'recstead/webm';

export async function onServer(file: NodeFile, blob: NodeBlob): Promise<[NodeFile, NodeBlob]> {
  return [await fixWebmDuration(file), await fixWebmDuration(blob, 1000)];
}

export async function inBrowser(file: File, blob: Blob): Promise<[File, Blob]> {
  return [await fixWebmDuration(file), await fixWebmDuration(blob)];
}

// Passed on without being called.
export const loaded = (loading: Promise<Blob>): Promise<Blob> => loading.then(fixWebmDuration);
export type Repaired = Awaited<ReturnType<typeof fixWebmDuration>>;
export const size = (repaired: Repaired, take: (recording: Blob) => number): number => take(repaired);
export const repair = (...parameters: Parameters<typeof fixWebmDuration>): Promise<Blob> => fixWebmDuration(...parameters);

class Marked extends NodeFile { mark = 1; }
export async function rebuilt(recording: Marked): Promise<string> {
  const fixed = await fixWebmDuration(recording);
  // @ts-expect-error A repaired file is a new one, without what a class of the application adds.
  void fixed.mark;
  return fixed.name;
}

// @ts-expect-error A path is not a recording.
void fixWebmDuration('note.webm');
// @ts-expect-error Something that only has a size and pieces cannot be read.
void fixWebmDuration({ size: 1, type: '', slice: () => ({ size: 1, arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) }) });
