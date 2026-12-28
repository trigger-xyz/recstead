import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { EXISTING, TYPESCRIPT } from './lib/consumers.mjs';
import { codeBlocks } from './lib/docs.mjs';
import { runNpm } from './lib/npm.mjs';

// Install the packed tarball into independent consumers:
//   1. a type-only project compiled by the oldest and newest supported TypeScript;
//   2. existing projects that test components in Jest 27, which does not read "exports", the newest Jest, and Vitest;
//   3. the components that shadcn copies into a project, in one with React 18;
//   4. a Next.js application: production build, server render, hydration,
//      a recording through the hooks, and cleanup when the route changes.
//      It also builds the README's React example and the site's transcription recipe
//      as written, records with both, and answers the recipe in place of the API.
const BABEL = { '@babel/core': '7.29.7', '@babel/preset-env': '7.29.7', '@babel/preset-react': '7.29.7', '@babel/preset-typescript': '7.29.7' };
const COMPONENTS = { react: '18.2.0', 'react-dom': '18.2.0', '@types/react': '18.3.33', '@types/react-dom': '18.3.7', '@types/node': '26.6.6', typescript: '7.0.2',
  'ts-4.5.5': 'npm:typescript@4.5.5', 'ts-4.9.5': 'npm:typescript@4.9.5', '@babel/core': '7.29.7', '@babel/preset-typescript': '7.29.7', 'babel-plugin-react-compiler': '1.0.0' };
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
  // Every consumer installs one private copy, so the recorded hash is the hash of the installed bytes.
  const tarball = join(temp, `recstead-${manifest.version}.tgz`);
  await cp(resolve('.artifacts', `recstead-${manifest.version}.tgz`), tarball);
  const tarballSha256 = createHash('sha256').update(await readFile(tarball)).digest('hex');
  // 1. Declarations under the supported TypeScript range and every way to resolve them.
  const compilers = [...new Set(TYPESCRIPT.map(({ typescript }) => typescript))];
  const types = join(temp, 'types');
  await cp('tests/fixtures/types', types, { recursive: true });
  await writeFile(join(types, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  await mkdir(join(types, 'commonjs'));
  await cp('tests/fixtures/types', join(types, 'commonjs'), { recursive: true });
  await writeFile(join(types, 'commonjs/package.json'), JSON.stringify({ private: true, type: 'commonjs' }));
  runNpm([...install, tarball, '@types/node@18.19.130', ...compilers.map(version => `ts-${version}@npm:typescript@${version}`)], { cwd: types, stdio: 'pipe' });
  /** @type {object[]} */
  const typeChecks = [];
  for (const version of compilers) {
    /** @type {{ version: string; bin: Record<string, string> }} */
    const compiler = JSON.parse(await readFile(join(types, `node_modules/ts-${version}/package.json`), 'utf8'));
    assert.equal(compiler.version, version);
    for (const check of TYPESCRIPT.filter(({ typescript }) => typescript === version)) {
      const { module, moduleResolution } = check;
      const project = join(types, `tsconfig.${version}.${moduleResolution}.json`);
      await writeFile(project, JSON.stringify({ compilerOptions: { target: 'ES2020', module, moduleResolution, jsx: 'react-jsx',
        lib: ['ES2020', 'DOM', 'DOM.Iterable'], types: [], strict: true, exactOptionalPropertyTypes: true, noEmit: true, skipLibCheck: false }, files: ['consumer.ts', ...(module === 'NodeNext' ? ['commonjs/consumer.ts'] : [])] }));
      execFileSync(process.execPath, [join(types, `node_modules/ts-${version}`, compiler.bin.tsc), '-p', project], { cwd: types, stdio: 'inherit' });
      typeChecks.push(check);
    }
  }
  // The WebM entry also works in Node.js. A project there may have no types of a browser, and those of Node.js 18 have no global File.
  // One that has both, such as a Next.js application, has two kinds of Blob.
  for (const [program, lib] of /** @type {const} */ ([['server', ['ES2020']], ['mixed', ['ES2020', 'DOM', 'DOM.Iterable']]])) {
    const project = join(types, `tsconfig.${program}.json`);
    await writeFile(project, JSON.stringify({ compilerOptions: { target: 'ES2020', module: 'NodeNext', lib, types: ['node'], strict: true, noEmit: true, skipLibCheck: program === 'mixed' }, files: [`${program}.ts`] }));
    execFileSync(process.execPath, [join(types, 'node_modules/ts-7.0.2/bin/tsc'), '-p', project], { cwd: types, stdio: 'inherit' });
  }
  console.log(`Types: consumer compiled with TypeScript ${compilers.join(', ')}, and programs for Node.js 18 with and without the types of a browser.`);

  // The examples that people copy. The recipe's blocks start with the path of the file they are.
  const blocksOf = async (/** @type {string} */ page) => codeBlocks((await readFile(page, 'utf8')).replaceAll('\r\n', '\n'));
  const block = async (/** @type {string} */ page, /** @type {string} */ part) => (await blocksOf(page)).find(({ code }) => code.includes(part))?.code ?? assert.fail(`${page} has no example with ${part}`);
  const example = await block('README.md', 'export function VoiceRecorder()');
  const recipe = (await blocksOf('site/recipes/transcribe.md'))
    .flatMap(({ code }) => { const path = /^\/\/ (app\/\S+)$/m.exec(code.split('\n')[0] ?? '')?.[1]; return path ? [{ path, code }] : []; });
  assert.deepEqual(recipe.map(({ path }) => path), ['app/api/transcribe/route.ts', 'app/transcriber.tsx', 'app/transcribe/page.tsx'], 'The recipe must hold its route, its component and its page.');
  const transcriber = recipe[1]?.code ?? '';

  // 2. Existing projects. npm refuses the package if React 18.2.0 is outside the peer range, and Jest loads CommonJS only.
  // They also run the component, its test and the stand-ins from the site's page about testing, next to its tests for
  // Playwright, which neither runner may pick up.
  const tested = (await blocksOf('site/recipes/testing.md'))
    .flatMap(({ code }) => { const path = /^\/\/ ((?:src|e2e)\/\S+|vitest\.config\.ts)$/m.exec(code.split('\n')[0] ?? '')?.[1]; return path ? [{ path, code }] : []; });
  assert.deepEqual(tested.map(({ path }) => path), ['e2e/microphone.ts', 'e2e/recorder.spec.ts', 'src/test/microphone.ts', 'src/voice-recorder.test.tsx', 'vitest.config.ts', 'src/voice-recorder.tsx'],
    'The page about testing must hold its tests for Playwright, its stand-ins, its test, its settings and its component.');
  const existing = await Promise.all(EXISTING.map(async ({ runner, version, react }) => {
    const project = join(temp, `${runner}-${version}`);
    // Jest has had its browser environment in a package of its own since version 28.
    const versions = { react, 'react-dom': react, '@testing-library/react': '16.3.3', '@testing-library/dom': '10.4.2', [runner]: version,
      ...(runner === 'vitest' ? { jsdom: '31.3.0' } : { ...BABEL, ...(version.startsWith('27.') ? {} : { 'jest-environment-jsdom': version }) }) };
    await cp('tests/fixtures/existing', join(project, 'src'), { recursive: true });
    for (const { path, code } of [...tested, { path: 'src/transcriber.tsx', code: transcriber }]) {
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), code);
    }
    await writeFile(join(project, 'package.json'), JSON.stringify({ private: true, jest: { roots: ['<rootDir>/src'], testEnvironment: 'jsdom' },
      babel: { presets: [['@babel/preset-env', { targets: { node: 'current' } }], ['@babel/preset-react', { runtime: 'automatic' }], '@babel/preset-typescript'] } }));
    const run = (/** @type {string[]} */ args) => promisify(execFile)(process.execPath, args, { cwd: project, env: { ...process.env, NO_COLOR: '1' } });
    await run([/** @type {string} */ (process.env.npm_execpath), ...install, tarball, ...Object.entries(versions).map(([name, wanted]) => `${name}@${wanted}`)]);
    const { stdout, stderr } = await run(runner === 'vitest' ? ['node_modules/vitest/vitest.mjs', 'run'] : ['node_modules/jest/bin/jest.js']);
    assert.match(stdout + stderr, /Tests:? +5 passed/);
    return { runner, version, react, recorded: true };
  }));
  console.log(`Existing projects: components recorded in ${EXISTING.map(({ runner, version, react }) => `${runner} ${version} with React ${react}`).join(', ')}.`);

  // 3. The components in a project with React 18, whose types see a ref differently. The preview on the site has React 19.
  const copied = join(temp, 'components');
  await cp('registry', join(copied, 'registry'), { recursive: true });
  await cp('site/preview/shadcn/button.tsx', join(copied, 'shadcn/button.tsx'));
  await cp('tests/fixtures/components', copied, { recursive: true });
  await writeFile(join(copied, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  runNpm([...install, tarball, ...Object.entries(COMPONENTS).map(([name, version]) => `${name}@${version}`)], { cwd: copied, stdio: 'pipe' });
  const options = { target: 'ES2022', module: 'ESNext', jsx: 'react-jsx', lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: true,
    paths: { '@/components/ui/*': ['./shadcn/*'], '@/components/*': ['./registry/*'], '@/hooks/*': ['./registry/*'], '@/lib/*': ['./*'] } };
  await writeFile(join(copied, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...options, moduleResolution: 'Bundler', types: ['node'] }, files: ['server.tsx'] }));
  execFileSync(process.execPath, [join(copied, 'node_modules/typescript/bin/tsc'), '-p', copied], { stdio: 'inherit' });
  // This is the oldest one whose types of a browser have everything that the components use without asking whether it is there.
  await writeFile(join(copied, 'tsconfig.old.json'), JSON.stringify({ compilerOptions: { ...options, moduleResolution: 'Node', types: [] }, files: ['server.tsx'] }));
  execFileSync(process.execPath, [join(copied, 'node_modules/ts-4.9.5/bin/tsc'), '-p', join(copied, 'tsconfig.old.json')], { stdio: 'inherit' });
  // The examples of the pages go into any project, so the oldest supported TypeScript has to take them.
  const pasted = join(copied, 'pasted');
  await mkdir(pasted);
  for (const [name, code] of Object.entries({ readme: example, transcriber, tested: tested.find(({ path }) => path === 'src/voice-recorder.tsx')?.code ?? '',
    wav: await block('site/recipes/wav.md', 'export function WavRecorder'), meter: await block('docs/integration.md', 'aria-label="Microphone level"') })) await writeFile(join(pasted, `${name}.tsx`), code);
  await writeFile(join(pasted, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2020', module: 'ESNext', moduleResolution: 'Node', jsx: 'react-jsx', lib: ['ES2021', 'DOM', 'DOM.Iterable'],
    types: [], strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: true }, include: ['*.tsx'] }));
  execFileSync(process.execPath, [join(copied, 'node_modules/ts-4.5.5/bin/tsc'), '-p', pasted], { stdio: 'inherit' });
  // By default the React Compiler leaves out what it does not understand. A project can ask it to fail instead.
  const { transformSync } = /** @type {{ transformSync: (code: string, options: object) => unknown }} */ (createRequire(join(copied, 'package.json'))('@babel/core'));
  const written = await Promise.all(['registry/voice-input.tsx', 'registry/voice-recorder.tsx', 'registry/live-waveform.tsx', 'registry/use-silence.ts', 'templates/voice-notes/components/notes.tsx'].map(async path => ({ path, code: await readFile(path, 'utf8') })));
  for (const { path, code } of [...written, ...recipe, { path: 'readme.tsx', code: example }]) {
    transformSync(code, { cwd: copied, filename: join(copied, path), babelrc: false, configFile: false, presets: [['@babel/preset-typescript', { isTSX: true, allExtensions: true }]], parserOpts: { plugins: ['jsx'] },
      plugins: [['babel-plugin-react-compiler', { target: '18', panicThreshold: 'all_errors' }]] });
  }
  // On a server React 18 warns about effects that cannot run there.
  await build({ entryPoints: [join(copied, 'server.tsx')], outfile: join(copied, 'server.mjs'), bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', tsconfig: join(copied, 'tsconfig.json'), logLevel: 'error' });
  const rendering = spawnSync(process.execPath, [join(copied, 'server.mjs')], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'development' } });
  assert.equal(rendering.stderr, '', 'React 18 must have nothing to say about the components on a server.');
  assert.equal(rendering.status, 0, `Rendering on a server must end well: ${rendering.error?.message ?? rendering.signal ?? rendering.status}.`);
  for (const label of ['Voice input', 'Voice recorder']) assert(rendering.stdout.includes(`aria-label="${label}"`), `A server must render the component "${label}".`);
  console.log(`Components: compiled with the types of React ${COMPONENTS['@types/react']}, with TypeScript ${COMPONENTS.typescript} and 4.9.5 and with a strict React Compiler, and rendered on a server by React ${COMPONENTS.react} without a warning. The examples of the pages compile with TypeScript 4.5.5.`);

  // 4. Next.js production application.
  const app = join(temp, 'next');
  await cp('tests/fixtures/next', app, { recursive: true });
  await writeFile(join(app, 'app/readme/voice-recorder.tsx'), example);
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
  // Until the answer is there, nobody can make another recording, whose text a late one would replace.
  let answer = () => {};
  /** @type {Promise<void>} */
  const waiting = new Promise(done => { answer = done; });
  await page.route('**/api/transcribe', async route => { await waiting; await route.continue(); });
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('status').filter({ hasText: 'Writing it down' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Record' }).isDisabled(), true, 'The recipe must take one recording at a time.');
  answer();
  await page.getByText('Words from the recording').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Record' }).isEnabled(), true);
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
  // A recording that breaks off keeps its sound too. After a failed transcription of an earlier one, "Try again" must not send that.
  apiFails = true;
  const start = page.getByRole('button', { name: 'Record' }), stop = page.getByRole('button', { name: 'Stop' }), again = page.getByRole('button', { name: 'Try again' });
  await start.click();
  await stop.waitFor();
  await page.waitForTimeout(300);
  await stop.click();
  await again.waitFor();
  await start.click();
  await stop.waitFor();
  await page.waitForTimeout(300);
  await page.evaluate(() => { /** @type {{ capturedTracks: MediaStreamTrack[] }} */ (/** @type {unknown} */ (window)).capturedTracks.forEach(track => track.stop()); });
  await page.getByRole('alert').filter({ hasText: 'The microphone track ended' }).waitFor();
  assert.equal(await again.count(), 0, 'The recipe must offer to send a complete recording only.');

  record = { checkedAt: new Date().toISOString(), version: manifest.version,
    tarballSha256, node: process.version, platform: process.platform, typeChecks, existing,
    components: { versions: COMPONENTS, typesOfReact18: true, strictReactCompiler: true, renderedOnServer: true, examplesInOldTypeScript: true },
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
