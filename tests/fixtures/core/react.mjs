// Runs in a project that has Recstead and the oldest supported React, on any supported Node.js, without a browser.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createElement, version } from 'react';
import { renderToString } from 'react-dom/server';

const require = createRequire(import.meta.url);
for (const { useRecorder } of [await import('recstead/react'), require('recstead/react')]) {
  const Status = () => createElement('p', null, useRecorder().status);
  assert.equal(renderToString(createElement(Status)), '<p>idle</p>');
}
console.log(`The hooks rendered with React ${version} on Node.js ${process.version}.`);
