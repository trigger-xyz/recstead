import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { transform } from 'esbuild';

// The public contract: runtime exports and shipped declarations. Any change to it
// must be deliberate. Update the snapshot with RECSTEAD_UPDATE_API=1 npm test, and
// record the change in the changelog.
const SNAPSHOT = new URL('./snapshots/api.txt', import.meta.url);
const read = async (/** @type {string} */ path) => (await readFile(new URL(`../dist/${path}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n').trim();
/** Every overload of a function, in declaration order. */
const signature = async (/** @type {string} */ path, /** @type {string} */ name) => {
  const lines = (await read(path)).split('\n').filter(text => text.startsWith(`export declare function ${name}(`));
  assert(lines.length, `${name} is missing from ${path}`);
  return lines.join('\n');
};
/** What a consumer's resolver and package manager read; condition order inside exports is significant. */
const MANIFEST_CONTRACT = ['type', 'main', 'module', 'jsdelivr', 'unpkg', 'types', 'exports', 'sideEffects', 'engines', 'peerDependencies', 'peerDependenciesMeta'];

test('public exports and declarations match the recorded contract', async () => {
  const core = Object.keys(await import('../dist/index.js')).sort();
  const hooks = Object.keys(await import('../dist/react.js')).sort();
  const webm = Object.keys(await import('../dist/webm.js')).sort();
  const wav = Object.keys(await import('../dist/wav.js')).sort();
  /** @type {Record<string, unknown>} */
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const current = [
    `recstead, recstead/core: ${core.join(', ')}`,
    `recstead/react: ${hooks.join(', ')}`,
    `recstead/webm: ${webm.join(', ')}`,
    `recstead/wav: ${wav.join(', ')}`,
    '', await signature('core/controller.d.ts', 'createRecorder'), await signature('core/platform.d.ts', 'getCapabilities'),
    await signature('core/errors.d.ts', 'isRecorderFailure'),
    '', '// index.d.ts', await read('index.d.ts'),
    '', '// core/index.d.ts', await read('core/index.d.ts'),
    '', '// core/types.d.ts', await read('core/types.d.ts'),
    '', '// react.d.ts', await read('react.d.ts'),
    '', '// webm.d.ts', await read('webm.d.ts'),
    '', '// wav.d.ts', await read('wav.d.ts'),
    '', '// package.json', JSON.stringify(Object.fromEntries(MANIFEST_CONTRACT.map(key => [key, manifest[key]])), null, 2), '',
  ].join('\n');
  // Only the documented value rewrites the snapshot, and never in CI, where a pass must mean a comparison.
  const update = process.env.RECSTEAD_UPDATE_API || undefined;
  assert(update === undefined || (update === '1' && !process.env.CI), 'RECSTEAD_UPDATE_API accepts only 1, and only outside CI.');
  if (update) await writeFile(SNAPSHOT, current);
  const recorded = (await readFile(SNAPSHOT, 'utf8')).replaceAll('\r\n', '\n');
  assert.equal(current, recorded, 'The public API changed. If this is deliberate, update tests/snapshots/api.txt and the changelog.');
});

test('CommonJS has the same functions, and the core exports every type it declares', async () => {
  const require = createRequire(import.meta.url);
  for (const entry of ['index', 'react', 'webm', 'wav']) {
    assert.deepEqual(Object.keys(require(`../dist/cjs/${entry}.js`)).sort(), Object.keys(await import(`../dist/${entry}.js`)).sort(), entry);
    assert.equal(await read(`cjs/${entry}.d.ts`), await read(`${entry}.d.ts`));
  }
  const declared = [...(await read('core/types.d.ts')).matchAll(/^export (?:type|interface) (\w+)/gm)].map(match => match[1]);
  const listed = /export type \{([^}]+)\} from '\.\/types\.js'/.exec(await read('core/index.d.ts'))?.[1]?.match(/\w+/g);
  assert.deepEqual(listed?.sort(), declared.sort());
});

test('the files have no syntax that webpack 4 and other older tools cannot read', async () => {
  for (const entry of ['index', 'react', 'webm', 'wav']) {
    for (const path of [`${entry}.js`, `cjs/${entry}.js`]) {
      const code = await read(path);
      // Nothing is left to translate.
      assert.equal((await transform(code, { target: 'es2019' })).code, (await transform(code, { target: 'esnext' })).code, path);
    }
  }
});
