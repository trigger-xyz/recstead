// A program without a browser, compiled with the types of Node.js 18, which have a global Blob, and File only in a module.
import { File } from 'node:buffer';
import { readFile, writeFile } from 'node:fs/promises';
import { fixWebmDuration } from 'recstead/webm';

export async function repair(path: string): Promise<void> {
  const fixed: Blob = await fixWebmDuration(new Blob([await readFile(path)], { type: 'audio/webm' }));
  await writeFile(path, Buffer.from(await fixed.arrayBuffer()));
}

export async function rename(path: string): Promise<string> {
  const fixed: File = await fixWebmDuration(new File([await readFile(path)], 'note.webm', { type: 'audio/webm' }));
  return fixed.name;
}
