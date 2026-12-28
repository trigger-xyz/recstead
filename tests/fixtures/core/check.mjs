// Runs in a project that has only Recstead installed: no React, no browser, any supported Node.js.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

for (const key of ['window', 'document', 'navigator', 'MediaRecorder']) {
  Object.defineProperty(globalThis, key, { configurable: true, get() { throw new Error(`Unexpected browser read: ${key}`); } });
}
const core = await import('recstead');
const alias = await import('recstead/core');
const { fixWebmDuration } = await import('recstead/webm');
const { toSamples, toWav } = await import('recstead/wav');
assert.equal(core.createRecorder, alias.createRecorder);
// CommonJS consumers load the same ES module instance through require().
assert.equal(createRequire(import.meta.url)('recstead').createRecorder, core.createRecorder);
const recorder = core.createRecorder();
assert.equal(recorder.getSnapshot().status, 'idle');
assert.equal(recorder.getSnapshot(), recorder.getSnapshot());
// Completing a recording needs no browser. Converting one does, but only when it is called.
const other = new Blob(['not a recording']);
assert.equal(await fixWebmDuration(other), other);
for (const convert of [toSamples, toWav]) await assert.rejects(convert(other, 16_000), ReferenceError);
let absent = false;
try { import.meta.resolve('react'); } catch { absent = true; }
assert(absent, 'React must be absent in this core-only consumer');
await recorder.dispose();
console.log(`Core consumer passed on Node.js ${process.version}.`);
