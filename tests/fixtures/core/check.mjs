// Runs in a project that has only Recstead installed: no React, no browser, any supported Node.js.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

for (const key of ['window', 'document', 'navigator', 'MediaRecorder']) {
  Object.defineProperty(globalThis, key, { configurable: true, get() { throw new Error(`Unexpected browser read: ${key}`); } });
}
const core = await import('recstead');
const alias = await import('recstead/core');
assert.equal(core.createRecorder, alias.createRecorder);
// CommonJS consumers load the same ES module instance through require().
assert.equal(createRequire(import.meta.url)('recstead').createRecorder, core.createRecorder);
const recorder = core.createRecorder();
assert.equal(recorder.getSnapshot().status, 'idle');
assert.equal(recorder.getSnapshot(), recorder.getSnapshot());
let absent = false;
try { import.meta.resolve('react'); } catch { absent = true; }
assert(absent, 'React must be absent in this core-only consumer');
await recorder.dispose();
console.log(`Core consumer passed on Node.js ${process.version}.`);
