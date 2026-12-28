// Runs in a project that has only Recstead installed: no React, no browser, any supported Node.js.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

for (const key of ['window', 'document', 'navigator', 'MediaRecorder']) {
  Object.defineProperty(globalThis, key, { configurable: true, get() { throw new Error(`Unexpected browser read: ${key}`); } });
}
const require = createRequire(import.meta.url);
assert.throws(() => require.resolve('react'), { code: 'MODULE_NOT_FOUND' }, 'React must be absent in this core-only consumer');
const paths = ['recstead', 'recstead/core', 'recstead/webm', 'recstead/wav'];
const modules = Object.assign({}, ...await Promise.all(paths.map(path => import(path))));
assert.equal(modules.createRecorder, (await import('recstead')).createRecorder);
// CommonJS has files of its own, with the same functions.
const commonJs = Object.assign({}, ...paths.map(path => require(path)));
assert.deepEqual(Object.keys(commonJs).sort(), Object.keys(modules).sort());
for (const { createRecorder, fixWebmDuration, toSamples, toWav } of [modules, commonJs]) {
  const recorder = createRecorder();
  assert.equal(recorder.getSnapshot().status, 'idle');
  assert.equal(recorder.getSnapshot(), recorder.getSnapshot());
  // Completing a recording needs no browser. Converting one does, but only when it is called.
  const other = new Blob(['not a recording']);
  assert.equal(await fixWebmDuration(other), other);
  for (const convert of [toSamples, toWav]) await assert.rejects(convert(other, 16_000), ReferenceError);
  await recorder.dispose();
}
console.log(`Core consumer passed on Node.js ${process.version}.`);
