import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { codeBlocks } from './lib/docs.mjs';
import { runNpm } from './lib/npm.mjs';

// Install the packed tarball into independent consumers:
//   1. a type-only project compiled by the oldest and newest supported TypeScript;
//   2. a Next.js application: production build, server render, hydration,
//      a recording through the hooks, and cleanup when the route changes.
//      It also builds the README's React example and the site's transcription recipe
//      as written, records with both, and answers the recipe in place of the API.
const TYPESCRIPT = { floor: '5.0.4', latest: '7.0.2' };
const NEXT = { next: '16.4.6', react: '19.3.1', 'react-dom': '19.3.1', typescript: '7.0.2',
  '@types/react': '19.3.0', '@types/react-dom': '19.3.0', '@types/node': '26.6.6' };
const install = ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/'];

/** @type {{ version: string }} */
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
// A failed run must not leave an earlier passing record behind.
await rm('.artifacts/consumer-check.json', { force: true });
const temp = await realpath(await mkdtemp(join(tmpdir(), 'recstead-consumers-')));
/** @type {import('node:child_process').ChildProcess | undefined} */
let server;
/** @type {import('node:http').Server | undefined} */
let api;
/** @type {import('@playwright/test').Browser | undefined} */
let browser;
/** @type {Record<string, unknown> | undefined} */
let record;
try {
  // Both consumers install one private copy, so the recorded hash is the hash of the installed bytes.
  const tarball = join(temp, `recstead-${manifest.version}.tgz`);
  await cp(resolve('.artifacts', `recstead-${manifest.version}.tgz`), tarball);
  const tarballSha256 = createHash('sha256').update(await readFile(tarball)).digest('hex');
  // 1. Declarations under the supported TypeScript range and both common resolution modes.
  const types = join(temp, 'types');
  await cp('tests/fixtures/types', types, { recursive: true });
  await writeFile(join(types, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  runNpm([...install, tarball, ...Object.entries(TYPESCRIPT).map(([name, version]) => `ts-${name}@npm:typescript@${version}`)], { cwd: types, stdio: 'pipe' });
  /** @type {{ typescript: string; moduleResolution: string }[]} */
  const typeChecks = [];
  for (const [name, version] of Object.entries(TYPESCRIPT)) {
    /** @type {{ version: string; bin: Record<string, string> }} */
    const compiler = JSON.parse(await readFile(join(types, `node_modules/ts-${name}/package.json`), 'utf8'));
    assert.equal(compiler.version, version);
    for (const [module, moduleResolution] of [['ESNext', 'Bundler'], ['NodeNext', 'NodeNext']]) {
      const project = join(types, `tsconfig.${name}.${moduleResolution}.json`);
      await writeFile(project, JSON.stringify({ compilerOptions: { target: 'ES2022', module, moduleResolution, jsx: 'react-jsx',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [], strict: true, exactOptionalPropertyTypes: true, noEmit: true, skipLibCheck: false }, files: ['consumer.ts'] }));
      execFileSync(process.execPath, [join(types, `node_modules/ts-${name}`, compiler.bin.tsc), '-p', project], { cwd: types, stdio: 'inherit' });
      typeChecks.push({ typescript: version, moduleResolution });
    }
  }
  console.log(`Types: consumer compiled with TypeScript ${Object.values(TYPESCRIPT).join(' and ')}.`);

  // 2. Next.js production application.
  const app = join(temp, 'next');
  await cp('tests/fixtures/next', app, { recursive: true });
  const example = codeBlocks((await readFile('README.md', 'utf8')).replaceAll('\r\n', '\n')).find(({ code }) => code.includes('export function VoiceRecorder()'));
  assert(example, 'The README has no React example.');
  await writeFile(join(app, 'app/readme/voice-recorder.tsx'), example.code);
  // The recipe's blocks start with the path of the file they are.
  const recipe = codeBlocks((await readFile('site/recipes/transcribe.md', 'utf8')).replaceAll('\r\n', '\n'))
    .flatMap(({ code }) => { const path = /^\/\/ (app\/\S+)$/m.exec(code.split('\n')[0] ?? '')?.[1]; return path ? [{ path, code }] : []; });
  assert.deepEqual(recipe.map(({ path }) => path), ['app/api/transcribe/route.ts', 'app/transcriber.tsx'], 'The recipe must hold its route and its component.');
  for (const { path, code } of recipe) {
    await mkdir(dirname(join(app, path)), { recursive: true });
    await writeFile(join(app, path), code);
  }
  // A stand-in for the transcription API. It keeps each request, and fails when told to.
  /** @type {{ url: string | undefined; authorization: string | undefined; form: FormData }[]} */
  const transcriptions = [];
  let apiFails = false;
  const transcriptionApi = createHttpServer((request, response) => {
    void (async () => {
      /** @type {Buffer[]} */
      const parts = [];
      for await (const part of request) parts.push(part);
      const form = await new Response(Buffer.concat(parts), { headers: { 'Content-Type': request.headers['content-type'] ?? '' } }).formData();
      transcriptions.push({ url: request.url, authorization: request.headers.authorization, form });
      response.writeHead(apiFails ? 500 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(apiFails ? { error: { message: 'Stand-in failure' } } : { text: 'Words from the recording' }));
    })();
  });
  api = transcriptionApi;
  const apiPort = await freePort();
  await new Promise(done => { transcriptionApi.listen(apiPort, '127.0.0.1', () => done(undefined)); });
  runNpm([...install, tarball, ...Object.entries(NEXT).map(([name, version]) => `${name}@${version}`)], { cwd: app, stdio: 'pipe' });
  const next = join(app, 'node_modules/next/dist/bin/next');
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production',
    OPENAI_BASE_URL: `http://127.0.0.1:${apiPort}/v1`, OPENAI_API_KEY: 'stand-in-key' };
  execFileSync(process.execPath, [next, 'build'], { cwd: app, stdio: 'inherit', env });
  // Another process can take a free port between the probe and the server binding it, so a
  // server that exits before answering is started again on another port.
  let origin = '';
  for (let attempt = 0; attempt < 3 && !origin; attempt++) {
    const candidate = `http://127.0.0.1:${await freePort()}`;
    const serving = spawn(process.execPath, [next, 'start', '-H', '127.0.0.1', '-p', new URL(candidate).port], { cwd: app, stdio: 'inherit', env });
    server = serving;
    const answered = await waitFor(async () => serving.exitCode !== null || (await fetch(candidate).catch(() => null))?.ok === true, 'The Next.js server did not start.')
      .then(() => serving.exitCode === null);
    if (answered) origin = candidate;
  }
  assert(origin, 'The Next.js server exited before answering, three times.');

  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  // What the server sent, read as a browser without JavaScript shows it. Nothing can hydrate here.
  const served = await browser.newContext({ javaScriptEnabled: false });
  const markup = await served.newPage();
  await markup.goto(origin);
  assert.equal(await markup.getByText('Rendered on:').textContent(), 'Rendered on: server', 'The server component must render with the core on the server.');
  assert.equal(await markup.getByRole('status').textContent(), 'Status: idle', 'The recorder hook must render its idle snapshot on the server.');
  await served.close();

  const page = await browser.newPage();
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  await page.addInitScript(() => {
    const acquire = MediaDevices.prototype.getUserMedia;
    // The tracks themselves are kept: one removed from its stream without being stopped is still live.
    /** @type {MediaStreamTrack[]} */
    const tracks = [];
    Object.assign(window, { capturedTracks: tracks });
    MediaDevices.prototype.getUserMedia = async function (/** @type {MediaStreamConstraints | undefined} */ constraints) {
      const stream = await acquire.call(this, constraints); tracks.push(...stream.getTracks()); return stream;
    };
  });
  const status = page.getByRole('status');
  const captured = () => page.evaluate(() => /** @type {{ capturedTracks: MediaStreamTrack[] }} */ (/** @type {unknown} */ (window))
    .capturedTracks.map(track => track.readyState));
  const liveTracks = async () => (await captured()).filter(state => state !== 'ended').length;
  /** Record long enough for the encoder to have produced audio, then stop. */
  const recordAndStop = async () => {
    await page.getByRole('button', { name: 'Record' }).click();
    await status.filter({ hasText: 'Status: recording' }).waitFor();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Stop' }).click();
    await status.filter({ hasText: 'Status: ready' }).waitFor();
    await assertPlayable(page.getByLabel('Recording'));
  };
  /** The URL must still be usable: a revoked one keeps its text but can no longer be read or decoded. */
  const assertPlayable = async (/** @type {import('@playwright/test').Locator} */ player) => {
    const seconds = await player.evaluate(async element => {
      const context = new AudioContext();
      try { return (await context.decodeAudioData(await (await fetch(/** @type {HTMLAudioElement} */ (element).src)).arrayBuffer())).duration; }
      finally { await context.close(); }
    });
    assert(seconds > 0.1, 'A completed recording must be playable through the URL hook.');
  };
  await page.goto(origin);
  await recordAndStop();
  assert.equal(await liveTracks(), 0, 'Stop must release the microphone.');
  // Leave the route while recording: unmounting the hook must release capture.
  await page.getByRole('button', { name: 'Record' }).click();
  await status.filter({ hasText: 'Status: recording' }).waitFor();
  assert.equal(await liveTracks(), 1);
  await page.getByRole('link', { name: 'Other page' }).click();
  await page.getByRole('heading', { name: 'Other page' }).waitFor();
  await waitFor(async () => await liveTracks() === 0, 'Leaving the route must release the microphone.');
  // The same document is still loaded, so this was a client-side transition, and a new mount records again.
  await page.getByRole('link', { name: 'Recorder page' }).click();
  await status.filter({ hasText: 'Status: idle' }).waitFor();
  await recordAndStop();
  assert.deepEqual(await captured(), ['ended', 'ended', 'ended'], 'Three recordings in one document, each with its microphone released.');
  // The README's example, which is what most people copy: the one button records, then stops.
  await page.goto(`${origin}/readme`);
  await page.getByRole('button', { name: 'Record' }).click();
  await page.getByRole('button', { name: 'Stop' }).waitFor();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Record' }).waitFor();
  await assertPlayable(page.locator('audio'));
  assert.deepEqual(await captured(), ['ended'], 'The README example must release the microphone.');
  assert.deepEqual(problems, [], 'Hydration and runtime must not report errors.');

  // The recipe: a failed transcription keeps the recording, and trying again sends the same audio.
  apiFails = true;
  await page.goto(`${origin}/transcribe`);
  await page.getByRole('button', { name: 'Record' }).click();
  await page.getByRole('button', { name: 'Stop' }).waitFor();
  // Chromium's test device beeps once a second and is silent in between.
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  apiFails = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('Words from the recording').waitFor();
  assert.deepEqual(await captured(), ['ended'], 'The recipe must ask for the microphone once and release it.');
  assert.equal(transcriptions.length, 2);
  /** @type {Buffer[]} */
  const uploads = [];
  for (const { url, authorization, form } of transcriptions) {
    assert.equal(url, '/v1/audio/transcriptions');
    assert.equal(authorization, 'Bearer stand-in-key');
    assert.equal(form.get('model'), 'gpt-transcribe');
    const file = form.get('file');
    assert(file instanceof File, 'The recipe must send a file.');
    assert.equal(file.name, 'recording.webm');
    assert.equal(file.type, 'audio/webm');
    uploads.push(Buffer.from(await file.arrayBuffer()));
  }
  assert(uploads[0] && uploads[0].length > 500 && uploads[1]?.equals(uploads[0]), `Both attempts must send the same recording: ${uploads.map(upload => upload.length).join(' and ')} bytes.`);
  // The route refuses what it cannot transcribe, without calling the API.
  /** @param {string} type @param {number} bytes */
  const send = async (type, bytes) => (await fetch(`${origin}/api/transcribe`, { method: 'POST', headers: { 'Content-Type': type }, body: Buffer.alloc(bytes) })).status;
  assert.equal(await send('text/plain', 10), 415);
  assert.equal(await send('audio/webm', 0), 413);
  assert.equal(await send('audio/webm', 4 * 1024 * 1024 + 1), 413);
  assert.equal(transcriptions.length, 2);
  for (const [type, name] of /** @type {const} */ ([['audio/ogg; codecs=opus', 'recording.ogg'], ['audio/mp4; codecs=mp4a.40.2', 'recording.m4a']])) {
    assert.equal(await send(type, 10), 200);
    const file = transcriptions.at(-1)?.form.get('file');
    assert(file instanceof File && file.name === name, `${type} must be sent as ${name}.`);
  }

  record = { checkedAt: new Date().toISOString(), version: manifest.version,
    tarballSha256, node: process.version, platform: process.platform, typeChecks,
    next: { versions: NEXT, browser: `chromium ${browser.version()}`, productionBuild: true, serverRendered: true, hydrationErrors: 0,
      recordedThroughHooks: true, routeChangeReleasedCapture: true, readmeExampleRecorded: true, recipeTranscribed: true } };
} finally {
  // Every step runs even if an earlier one fails, and the server has exited before its files are removed.
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) {
    const exited = new Promise(done => server?.once('exit', done));
    server.kill();
    await Promise.race([exited, new Promise(done => setTimeout(done, 5000))]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  api?.closeAllConnections();
  api?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
// The record is written last: a run that fails anywhere, including in its cleanup, leaves none.
assert(record);
await writeFile('.artifacts/consumer-check.json', JSON.stringify(record, null, 2) + '\n');
console.log(`Next.js ${NEXT.next}: production build, server render, hydration, recording, route cleanup, the README example and the transcription recipe passed.`);

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((done, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === 'object' ? done(address.port) : reject(new Error('No port'))));
    });
  });
}

/** @param {() => Promise<boolean>} condition @param {string} message */
async function waitFor(condition, message) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await condition()) return;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(message);
}
