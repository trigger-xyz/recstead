import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';
import { firefoxHome } from './lib/firefox.mjs';
import { runNpm } from './lib/npm.mjs';

// What recorder packages do with the microphone and with the recording. The results are on the site, in
// compare/react-audio-recorders.md. This needs npm's registry, so no check depends on it: run it by hand
// when one of the packages has a new version.
// Usage: npm run compare [-- chrome|chromium|firefox|webkit [package...]]
const [engine = 'chrome', ...only] = process.argv.slice(2);

/**
 * Each package as its own documentation uses it, behind one interface: `useIt` gets a function for the finished
 * recording and one for a problem, and returns the two commands and what the package draws.
 * @type {{ name: string; version?: string; title?: string; code: string }[]}
 */
const PACKAGES = [
  { name: 'recstead', code: `
    import { useRecorder } from 'recstead/react';
    export function useIt(done, problem) {
      const recorder = useRecorder(undefined, { onEvent: event => {
        if (event.type === 'result') done(event.result.blob);
        if (event.type === 'error') problem(event.error.code);
      } });
      return { start: () => recorder.start().catch(() => {}), stop: () => recorder.stop() };
    }` },
  { name: 'react-media-recorder', version: '1.7.2', code: `
    import { useEffect } from 'react';
    import { useReactMediaRecorder } from 'react-media-recorder';
    export function useIt(done, problem) {
      const { error, startRecording, stopRecording } = useReactMediaRecorder({ audio: true, onStop: (_, blob) => done(blob) });
      useEffect(() => { if (error) problem(error); }, [error]);
      return { start: startRecording, stop: stopRecording };
    }` },
  { name: 'react-media-recorder', version: '1.7.2', title: 'asked for a WAV', code: `
    import { useEffect } from 'react';
    import { useReactMediaRecorder } from 'react-media-recorder';
    const mediaRecorderOptions = { mimeType: 'audio/wav' };
    export function useIt(done, problem) {
      const { error, startRecording, stopRecording } = useReactMediaRecorder({ audio: true, mediaRecorderOptions, onStop: (_, blob) => done(blob) });
      useEffect(() => { if (error) problem(error); }, [error]);
      return { start: startRecording, stop: stopRecording };
    }` },
  { name: 'react-voice-visualizer', version: '2.1.0', code: `
    import { useEffect } from 'react';
    import { useVoiceVisualizer, VoiceVisualizer } from 'react-voice-visualizer';
    export function useIt(done, problem) {
      const controls = useVoiceVisualizer();
      useEffect(() => { if (controls.error) problem(controls.error.name); }, [controls.error]);
      useEffect(() => { if (controls.recordedBlob) done(controls.recordedBlob); }, [controls.recordedBlob]);
      return { start: controls.startRecording, stop: controls.stopRecording, view: <VoiceVisualizer controls={controls} /> };
    }` },
  { name: 'react-audio-voice-recorder', version: '2.2.0', code: `
    import { useEffect } from 'react';
    import { useAudioRecorder } from 'react-audio-voice-recorder';
    export function useIt(done, problem) {
      const { recordingBlob, startRecording, stopRecording } = useAudioRecorder(undefined, error => problem(error.name));
      useEffect(() => { if (recordingBlob) done(recordingBlob); }, [recordingBlob]);
      return { start: startRecording, stop: stopRecording };
    }` },
  { name: 'wavesurfer.js', version: '8.1.6', code: `
    import { useEffect, useRef } from 'react';
    import WaveSurfer from 'wavesurfer.js';
    import RecordPlugin from 'wavesurfer.js/dist/plugins/record.esm.js';
    export function useIt(done, problem) {
      const plugin = useRef(null);
      useEffect(() => {
        const wave = WaveSurfer.create({ container: document.body.appendChild(document.createElement('div')) });
        plugin.current = wave.registerPlugin(RecordPlugin.create());
        plugin.current.on('record-end', done);
        return () => wave.destroy();
      }, []);
      return { start: () => plugin.current.startRecording().catch(error => problem(error.name)), stop: () => plugin.current.stopRecording() };
    }` },
  // These two know nothing about React. What happens when a component leaves is up to the application.
  { name: 'recordrtc', version: '5.6.2', code: `
    import RecordRTC from 'recordrtc';
    let recorder, stream;
    export function useIt(done, problem) {
      return {
        async start() {
          try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (error) { problem(error.name); return; }
          recorder = new RecordRTC(stream, { type: 'audio' }); recorder.startRecording();
        },
        stop: () => recorder.stopRecording(() => { for (const track of stream.getTracks()) track.stop(); done(recorder.getBlob()); }),
      };
    }` },
  { name: 'mic-recorder-to-mp3', version: '2.2.2', code: `
    import { useState } from 'react';
    import MicRecorder from 'mic-recorder-to-mp3';
    export function useIt(done, problem) {
      const [recorder] = useState(() => new MicRecorder());
      return { start: () => recorder.start().catch(error => problem(error.name)), stop: () => recorder.stop().getMp3().then(([, blob]) => done(blob)) };
    }` },
];

/** What an application adds: a page with the recorder, which the user can leave. */
const APP = `
  import { useState as useShown } from 'react';
  export const app = { recordings: [], problems: [], stop() {}, leave() {} };
  export function Recorder() {
    const { start, stop, view } = useIt(blob => { app.recordings.push(blob); }, problem => { app.problems.push(problem); });
    app.stop = stop;
    return <><button onClick={() => { start(); }}>Record</button>{view}</>;
  }
  export function Page() { const [shown, show] = useShown(true); app.leave = () => show(false); return shown && <Recorder />; }`;

/** Runs in each page before everything else, and keeps every microphone and every copy of one. */
const WATCH = `
  const tracks = [];
  window.microphone = { answer: 'yes', asked: false, given: false, grant() {}, state: () => tracks.some(track => track.readyState === 'live') ? 'ON' : 'off' };
  const { clone } = MediaStreamTrack.prototype;
  MediaStreamTrack.prototype.clone = function () { const copy = clone.call(this); tracks.push(copy); return copy; };
  const { getUserMedia } = MediaDevices.prototype;
  // Playwright's WebKit has no microphone, so there a tone stands in.
  const tone = async () => {
    const context = new AudioContext(), stream = context.createMediaStreamDestination(), source = context.createOscillator();
    source.connect(stream); source.start(); await context.resume(); return stream.stream;
  };
  MediaDevices.prototype.getUserMedia = async function (constraints) {
    microphone.asked = true;
    if (microphone.answer === 'no') throw new DOMException('Permission denied', 'NotAllowedError');
    if (microphone.answer === 'later') await new Promise(done => { microphone.grant = done; });
    const stream = await (TONE ? tone() : getUserMedia.call(this, constraints));
    tracks.push(...stream.getTracks());
    microphone.given = true;
    return stream;
  };`;

/** Runs in the page: what the last recording is, and whether this browser plays it twice. */
const READ = `(async () => {
  const recording = app.recordings.at(-1), bytes = new Uint8Array(await recording.slice(0, 12).arrayBuffer()), text = String.fromCharCode(...bytes);
  const contains = bytes[0] === 0x1a ? 'WebM' : text.startsWith('OggS') ? 'Ogg' : text.startsWith('RIFF') ? 'WAV' : text.slice(4, 8) === 'ftyp' ? 'MP4' : bytes[0] === 0xff ? 'MP3' : 'something else';
  const player = new Audio(URL.createObjectURL(recording)); player.muted = true;
  const event = (name, patience) => new Promise(done => { player.addEventListener(name, () => done(true), { once: true }); setTimeout(done, patience, false); });
  await event('loadedmetadata', 3000);
  const { duration } = player, play = async () => { const ended = event('ended', 5000); player.play().catch(() => {}); return ended; };
  const length = Number.isFinite(duration) ? 'is ' + duration.toFixed(1) + ' s long' : 'does not know its length';
  return 'contains ' + contains + ', says ' + (recording.type || 'nothing') + ', is called ' + (recording.name ?? 'nothing') + ', ' + length + ', plays ' + ((await play()) + (await play())) + ' times';
})()`;

const CHROMIUM = { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] };
/** @type {Record<string, () => Promise<import('@playwright/test').Browser>>} */
const BROWSERS = {
  chrome: () => chromium.launch({ ...CHROMIUM, channel: 'chrome' }),
  chromium: () => chromium.launch(CHROMIUM),
  firefox: () => firefox.launch({ ...firefoxHome(), firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.autoplay.default': 0 } }),
  webkit: () => webkit.launch(),
};
const launch = BROWSERS[engine];
if (!launch) throw new Error(`Usage: npm run compare [-- ${Object.keys(BROWSERS).join('|')} [package...]]`);

/** @type {{ version: string }} */
const own = JSON.parse(await readFile('package.json', 'utf8'));
const packages = PACKAGES.filter(({ name }) => !only.length || only.includes(name)).map((entry, index) => ({ ...entry, id: `package-${index}` }));
const folder = await realpath(await mkdtemp(join(tmpdir(), 'recstead-compare-')));
/** @type {Map<string, string>} */
const scripts = new Map();
const server = createServer((request, response) => {
  const script = scripts.get(request.url ?? '');
  response.writeHead(200, { 'Content-Type': `${script ? 'text/javascript' : 'text/html'}; charset=utf-8` });
  response.end(script ?? '<!doctype html><html lang="en"><title>Recorder</title><div id="root"></div></html>');
});
await new Promise(done => { server.listen(0, '127.0.0.1', () => done(undefined)); });
const address = server.address();
const origin = `http://localhost:${typeof address === 'object' && address?.port}`;
const browser = await launch();
try {
  runNpm(['pack', '--silent', '--pack-destination', folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  const wanted = new Set(packages.map(({ name, version }) => (version ? `${name}@${version}` : join(folder, `${name}-${own.version}.tgz`))));
  for (const react of ['19', '18']) {
    await mkdir(join(folder, react));
    await writeFile(join(folder, react, 'package.json'), '{ "private": true }');
    runNpm(['install', '--silent', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps', `react@${react}`, `react-dom@${react}`, ...wanted], { cwd: join(folder, react) });
  }
  console.log(`${engine} ${browser.version()}, ${new Date().toISOString().slice(0, 10)}`);
  for (const { id, name, version = own.version, title, code } of packages) {
    // One of them does not start with React 19, and is then measured with React 18.
    const failure = await failsIn('19', id, code);
    const react = failure ? '18' : '19';
    if (failure) await failsIn('18', id, code);
    const onServer = await bundle(react, `${code}${APP} import { renderToString } from 'react-dom/server'; renderToString(<Page />);`, { platform: 'node', packages: 'external' });
    await writeFile(join(folder, react, `${id}.mjs`), onServer);
    const { status, stderr } = spawnSync(process.execPath, [join(folder, react, `${id}.mjs`)], { encoding: 'utf8' });
    const alone = await bundle(react, code, { external: ['react', 'react-dom', 'react/*', 'react-dom/*'] });
    const [saved, left, late, refused] = await Promise.all([
      visit(react, id, 'yes', async page => {
        await record(page);
        await page.evaluate('void app.stop()');
        const arrives = await page.waitForFunction('app.recordings.length > 0', undefined, { timeout: 10_000 }).then(() => true, () => false);
        return { microphone: await microphone(page), recording: arrives ? await page.evaluate(READ) : 'does not arrive within ten seconds' };
      }),
      visit(react, id, 'yes', async page => { await record(page); await page.evaluate('app.leave()'); return microphone(page); }),
      visit(react, id, 'later', async page => {
        const button = page.getByRole('button', { name: 'Record', exact: true });
        await button.click();
        await page.waitForFunction('microphone.asked');
        await page.evaluate('app.leave()');
        await button.waitFor({ state: 'detached' });
        await page.evaluate('microphone.grant()');
        await page.waitForFunction('microphone.given');
        return microphone(page);
      }),
      visit(react, id, 'no', async page => {
        await page.getByRole('button', { name: 'Record', exact: true }).click();
        await page.waitForTimeout(500);
        return page.evaluate('app.problems.join() || "nothing"');
      }),
    ]);
    console.log(`\n${name} ${version}${title ? `, ${title}` : ''}`);
    for (const [title, result] of Object.entries({
      'React 19': failure || 'yes', 'On a server': status === 0 ? 'yes' : /^\w*Error: .*/m.exec(stderr)?.[0] ?? stderr, 'Compressed': `${(gzipSync(alone).length / 1000).toFixed(1)} KB`,
      'Recording': saved.recording, 'Microphone after stop': saved.microphone, 'After leaving': left, 'Allowed after leaving': late, 'Refusal': refused,
    })) console.log(`  ${title.padEnd(22)}`, result);
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Bundle code with one of the two versions of React. @param {string} react @param {string} contents @param {import('esbuild').BuildOptions} [options] */
async function bundle(react, contents, options) {
  const { outputFiles = [] } = await build({ stdin: { contents, loader: 'jsx', resolveDir: join(folder, react) }, bundle: true, write: false, minify: true, format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error', ...options });
  return outputFiles[0]?.text ?? '';
}

/** Prepare the page for a package. Returns why it does not start, or nothing. @param {string} react @param {string} id @param {string} code */
async function failsIn(react, id, code) {
  scripts.set(`/${react}/${id}.js`, await bundle(react, `${code}${APP} import { createRoot } from 'react-dom/client';
    window.app = app; createRoot(document.getElementById('root')).render(<Page />);`, { format: 'iife', define: { 'process.env.NODE_ENV': '"production"', global: 'window' } }));
  return visit(react, id, 'yes', async (page, errors) => {
    await page.waitForTimeout(300);
    return await page.getByRole('button', { name: 'Record', exact: true }).count() ? '' : errors.join();
  });
}

/**
 * @template Result
 * @param {string} react
 * @param {string} id
 * @param {'yes' | 'no' | 'later'} answer What the user says when the browser asks for the microphone.
 * @param {(page: import('@playwright/test').Page, errors: string[]) => Promise<Result>} work
 */
async function visit(react, id, answer, work) {
  const page = await browser.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', error => { errors.push(String(error)); });
  try {
    await page.addInitScript({ content: WATCH.replace('TONE', String(engine === 'webkit')) });
    await page.goto(origin);
    await page.evaluate(`microphone.answer = '${answer}'`);
    await page.addScriptTag({ url: `/${react}/${id}.js` });
    return await work(page, errors);
  } finally { await page.close(); }
}

/** @param {import('@playwright/test').Page} page */
async function record(page) {
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await page.waitForFunction('microphone.state() === "ON"');
  await page.waitForTimeout(1_500);
}

/** Whether the microphone goes off, for which two seconds are plenty. @param {import('@playwright/test').Page} page */
async function microphone(page) {
  return page.waitForFunction('microphone.state() === "off"', undefined, { timeout: 2_000 }).then(() => 'off', () => 'ON');
}
