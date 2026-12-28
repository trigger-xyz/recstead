// A program without a browser, compiled with the types of Node.js 18, which have a global Blob and no File.
import { readFile, writeFile } from 'node:fs/promises';
import { fixWebmDuration } from 'recstead/webm';

export async function repair(path: string): Promise<void> {
  const fixed: Blob = await fixWebmDuration(new Blob([await readFile(path)], { type: 'audio/webm' }));
  await writeFile(path, Buffer.from(await fixed.arrayBuffer()));
}
