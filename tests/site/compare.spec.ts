import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { codeBlocks } from '../../scripts/lib/docs.mjs';
import { assertReleased, captureFor, lacksNativeRecorder, observeCapture, usesGeneratedSource, webAudioStarts } from '../browser/capture.js';
import { clickAgain } from './application.js';

// Code that pages offer to copy: above all what replaces other libraries, which has to behave like what it replaces.

declare global { interface Window { app: { log: unknown[]; blobs: Blob[]; shown: unknown[]; waiting: (() => void)[]; ready: boolean; show: (visible: boolean) => Promise<void> } } }

test.beforeEach(async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await observeCapture(page, usesGeneratedSource(browserName));
});

/** Put a page's code into an empty document, together with an application that uses it. */
async function open(page: Page, name: string, part: string, app: string): Promise<void> {
  const code = codeBlocks((await readFile(`${name.startsWith('docs/') ? '' : 'site/'}${name}.md`, 'utf8')).replaceAll('\r\n', '\n')).find(({ code }) => code.includes(part))?.code;
  if (!code) throw new Error(`${name} has no code with ${part}`);
  const { outputFiles: [script] } = await build({ bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `${code}
      import { StrictMode, useEffect as useWatch, useState as useShown } from 'react';
      import { createRoot } from 'react-dom/client';
      const app = window.app = { log: [], blobs: [], shown: [], ready: false };
      ${app}
      // React sets up all of an application at once, some time after it is in sight, and cleans up all of it at once after it has gone.
      let settled = () => {};
      function Watch() { useWatch(() => { app.ready = true; settled(); return () => { app.ready = false; settled(); }; }, []); return null; }
      function Root() {
        const [shown, show] = useShown(true);
        app.show = visible => new Promise(done => { settled = () => { if (app.ready === visible) done(); }; show(visible); });
        return shown && <><App /><Watch /></>;
      }
      createRoot(document.getElementById('root')).render(<StrictMode><Root /></StrictMode>);` } });
  await page.route('**/empty.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><title>Empty</title><div id="root"></div></html>' }));
  await page.goto('empty.html');
  await page.addScriptTag({ content: script?.text ?? '' });
  await page.waitForFunction(() => window.app.ready);
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const log = (page: Page) => page.evaluate(() => window.app.log);
/** The recordings that the application was given: their names, and how long they play. */
const recordings = (page: Page) => page.evaluate(() => Promise.all(window.app.blobs.map(async blob => {
  const { duration } = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await blob.arrayBuffer());
  return { name: blob instanceof File ? blob.name.replace(/\.\w+$/, '') : null, seconds: duration };
})));

test('AudioRecorder records, pauses, saves and discards like the one it replaces', async ({ page }) => {
  await open(page, 'compare/react-audio-voice-recorder', 'function AudioRecorder', `
    function App() {
      return <AudioRecorder onRecordingComplete={(blob, reason) => { app.blobs.push(blob); app.log.push(reason); }}
        onNotAllowedOrFound={error => app.log.push(error instanceof DOMException && error.name)} />;
    }`);
  const group = page.getByRole('group', { name: 'Audio recorder' });
  await expect(group).toHaveText('Record');
  await button(page, 'Record').click();
  await expect(group).toHaveText('SavePauseDiscard0:01', { timeout: 5_000 });
  // On a busy machine the sound is behind the clock.
  await captureFor(page, 500);
  await button(page, 'Pause').click();
  await expect(button(page, 'Resume')).toBeVisible();
  await button(page, 'Resume').click();
  await expect(button(page, 'Pause')).toBeVisible();
  await button(page, 'Save').click();
  await expect(group).toHaveText('Record');
  await assertReleased(page);
  // The next one is thrown away.
  await button(page, 'Record').click();
  await expect(group).toHaveText('SavePauseDiscard0:00');
  await button(page, 'Discard').click();
  await expect(group).toHaveText('Record');
  await assertReleased(page);
  const saved = await recordings(page);
  expect(saved).toEqual([{ name: 'recording', seconds: expect.any(Number) }]);
  expect(saved[0]?.seconds).toBeGreaterThan(0.9);
  // The microphone is unplugged, and what it recorded until then is kept.
  await button(page, 'Record').click();
  await expect(button(page, 'Save')).toBeVisible();
  await captureFor(page, 600);
  await page.evaluate(() => { window.captureTest.report('ended'); });
  await expect.poll(() => log(page)).toEqual(['user', 'source-ended']);
  await expect(group).toHaveText('Record');
  expect(await recordings(page)).toHaveLength(2);
  await page.evaluate(() => { window.captureTest.mode = 'deny'; });
  await button(page, 'Record').click();
  await expect.poll(() => log(page)).toEqual(['user', 'source-ended', 'NotAllowedError']);
  // There is no exception to pass on when the browser has no microphone interface at all.
  await page.evaluate(() => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined }); });
  await button(page, 'Record').click();
  await expect.poll(async () => (await log(page)).length).toBe(4);
  expect((await log(page)).at(-1)).toEqual(expect.any(String));
  await expect(group).toHaveText('Record');
});

test('useAudioRecorder works outside the component, and its microphone goes off with the page', async ({ page }) => {
  await open(page, 'compare/react-audio-voice-recorder', 'function AudioRecorder', `
    function App() {
      const controls = useAudioRecorder({ echoCancellation: true });
      const [open, setOpen] = useState(true);
      return <>{open && <AudioRecorder recorderControls={controls} onRecordingComplete={blob => app.blobs.push(blob)} />}
        <button onClick={controls.stopRecording}>Stop from outside</button><button onClick={() => setOpen(!open)}>Toggle</button></>;
    }`);
  await button(page, 'Record').click();
  await expect(button(page, 'Save')).toBeVisible();
  await captureFor(page, 600);
  await button(page, 'Stop from outside').click();
  const given = () => page.evaluate(() => window.app.blobs.length);
  await expect.poll(given).toBe(1);
  // The dialog with the buttons is closed and opened again. That is no new recording.
  await button(page, 'Toggle').click();
  await expect(button(page, 'Record')).toHaveCount(0);
  await button(page, 'Toggle').click();
  await expect(button(page, 'Record')).toBeVisible();
  expect(await given()).toBe(1);
  await button(page, 'Record').click();
  await expect(button(page, 'Save')).toBeVisible();
  await page.evaluate(() => window.app.show(false));
  await assertReleased(page);
  // The user leaves, and allows the microphone only after that.
  await page.evaluate(() => { window.captureTest.mode = 'defer'; return window.app.show(true); });
  await button(page, 'Record').click();
  await expect.poll(() => page.evaluate(() => window.captureTest.requests)).toBe(3);
  await page.evaluate(async () => { void window.app.show(false); await window.captureTest.grant(); });
  await assertReleased(page);
  expect(await given()).toBe(1);
});

test('useReactMediaRecorder reports the same states and errors, and keeps its addresses', async ({ page }) => {
  await open(page, 'compare/react-media-recorder', 'function ReactMediaRecorder', `
    function App() {
      return <ReactMediaRecorder audio onStart={() => app.log.push('onStart')} onStop={(url, blob, reason) => { app.log.push('onStop', reason, url); app.blobs.push(blob); }}
        render={({ status, error, mediaBlobUrl, ...recorder }) => {
          if (app.log.at(-1) !== status) app.log.push(status);
          if (status === 'stopped') app.shown.push(mediaBlobUrl);
          return <><p>{error || status}</p><button onClick={recorder.startRecording}>Start</button><button onClick={recorder.stopRecording}>Stop</button>
            <button onClick={recorder.pauseRecording}>Pause</button><button onClick={recorder.resumeRecording}>Resume</button>
            <button onClick={recorder.clearBlobUrl}>Clear</button><audio src={mediaBlobUrl} controls /></>;
        }} />;
    }`);
  const status = page.locator('p');
  const player = page.locator('audio');
  await button(page, 'Start').dblclick();
  await expect(status).toHaveText('recording');
  await captureFor(page, 500);
  await button(page, 'Pause').click();
  await expect(status).toHaveText('paused');
  await button(page, 'Resume').click();
  await expect(status).toHaveText('recording');
  await button(page, 'Stop').click();
  await expect(status).toHaveText('stopped');
  await assertReleased(page);
  const first = await player.getAttribute('src');
  const states = (await log(page)).filter((entry, index, all) => entry !== all[index - 1]);
  for (const [earlier, later] of [['idle', 'acquiring_media'], ['acquiring_media', 'recording'], ['onStart', 'paused'], ['paused', 'onStop'], ['onStop', 'stopped']]) {
    expect(states).toContain(earlier);
    expect(states.indexOf(earlier)).toBeLessThan(states.lastIndexOf(later));
  }
  expect(states).toContain(first);
  // Two clicks and a pause make one start.
  expect((await log(page)).filter(entry => entry === 'onStart')).toHaveLength(1);
  expect(states[states.indexOf('onStop') + 1]).toBe('user');
  // An application may have put the first address into a list.
  await button(page, 'Start').click();
  await expect(status).toHaveText('recording');
  await captureFor(page, 300);
  await button(page, 'Stop').click();
  await expect(player).not.toHaveAttribute('src', String(first));
  // It never said "stopped" while it still showed the recording before.
  expect([...new Set(await page.evaluate(() => window.app.shown))]).toEqual([first, await player.getAttribute('src')]);
  expect(await page.evaluate(async url => (await fetch(url)).ok, String(first))).toBe(true);
  expect((await recordings(page)).map(({ name }) => name)).toEqual(['recording', 'recording']);
  await button(page, 'Clear').click();
  await expect(player).not.toHaveAttribute('src');
  await expect(status).toHaveText('idle');
  await page.evaluate(() => { window.captureTest.mode = 'deny'; });
  await button(page, 'Start').click();
  await expect(status).toHaveText('permission_denied');
});

test('useReactMediaRecorder makes a real WAV if that is asked for', async ({ page }) => {
  await open(page, 'compare/react-media-recorder', 'function ReactMediaRecorder', `
    const options = { mimeType: 'audio/wav' };
    function App() {
      const { status, startRecording, stopRecording } = useReactMediaRecorder({ mediaRecorderOptions: options, onStop: (url, blob) => app.blobs.push(blob) });
      return <><p>{status}</p><button onClick={startRecording}>Start</button><button onClick={stopRecording}>Stop</button></>;
    }`);
  await button(page, 'Start').click();
  await expect(page.locator('p')).toHaveText('recording');
  await captureFor(page, 700);
  await button(page, 'Stop').click();
  await expect(page.locator('p')).toHaveText('stopped');
  expect(await page.evaluate(async () => {
    const file = window.app.blobs[0] as File;
    const header = new DataView(await file.slice(0, 44).arrayBuffer());
    return [file.name, file.type, String.fromCharCode(...new Uint8Array(header.buffer, 0, 4)), header.getUint32(24, true)];
  })).toEqual(['recording.wav', 'audio/wav', 'RIFF', 48_000]);
  expect((await recordings(page))[0]?.seconds).toBeGreaterThan(0.5);
});

test('a WAV that is ready late replaces neither a newer recording nor nothing', async ({ page }) => {
  await open(page, 'compare/react-media-recorder', 'function ReactMediaRecorder', `
    // Each conversion waits until the test lets it go on.
    const { decodeAudioData } = OfflineAudioContext.prototype;
    app.waiting = [];
    OfflineAudioContext.prototype.decodeAudioData = async function (data) { await new Promise(go => app.waiting.push(go)); return decodeAudioData.call(this, data); };
    const options = { mimeType: 'audio/wav' };
    function App() {
      const { status, mediaBlobUrl, startRecording, stopRecording, clearBlobUrl } = useReactMediaRecorder({ mediaRecorderOptions: options, onStop: url => app.log.push(url) });
      return <><p>{status}</p><audio src={mediaBlobUrl} controls /><button onClick={startRecording}>Start</button><button onClick={stopRecording}>Stop</button><button onClick={clearBlobUrl}>Clear</button></>;
    }`);
  const status = page.locator('p');
  const player = page.locator('audio');
  const recordOnce = async (conversions: number) => {
    await button(page, 'Start').click();
    await expect(status).toHaveText('recording');
    await captureFor(page, 300);
    await button(page, 'Stop').click();
    await expect.poll(() => page.evaluate(() => window.app.waiting.length)).toBe(conversions);
    await expect(status).toHaveText('stopping');
  };
  const convert = async (index: number, delivered: number) => {
    await page.evaluate(index => { window.app.waiting[index]?.(); }, index);
    await expect.poll(async () => (await log(page)).length).toBe(delivered);
  };
  await recordOnce(1);
  await recordOnce(2);
  await convert(1, 1);
  await expect(status).toHaveText('stopped');
  const newer = await player.getAttribute('src');
  // The first one still reaches the application. The player keeps the newer one.
  await convert(0, 2);
  expect(await log(page)).toEqual([newer, expect.stringMatching(/^blob:/)]);
  await expect(player).toHaveAttribute('src', String(newer));
  await expect(status).toHaveText('stopped');
  // This one is cleared before it is ready.
  await recordOnce(3);
  await button(page, 'Clear').click();
  await expect(status).toHaveText('idle');
  await convert(2, 3);
  await expect(player).not.toHaveAttribute('src');
  await expect(status).toHaveText('idle');
});

test('AudioVisualizer draws a recording, and marks what has been played', async ({ page }) => {
  await open(page, 'compare/react-audio-visualize', 'function AudioVisualizer', `
    // One second of silence, and one of sound.
    const sound = new DataView(new ArrayBuffer(44 + 32_000));
    [...'RIFF____WAVEfmt '].forEach((letter, at) => sound.setUint8(at, letter.charCodeAt(0)));
    [[16, 16, 4], [20, 1, 2], [22, 1, 2], [24, 8000, 4], [28, 16_000, 4], [32, 2, 2], [34, 16, 2], [40, 32_000, 4]].forEach(([at, value, size]) => size === 4 ? sound.setUint32(at, value, true) : sound.setUint16(at, value, true));
    [...'data'].forEach((letter, at) => sound.setUint8(36 + at, letter.charCodeAt(0)));
    for (let sample = 8000; sample < 16_000; sample++) sound.setInt16(44 + sample * 2, 8000 * Math.sin(sample / 4), true);
    const blob = new Blob([sound], { type: 'audio/wav' });
    function App() {
      const [time, setTime] = useState(0);
      const [shown, setShown] = useState(blob);
      return <><AudioVisualizer blob={shown} width={300} height={40} currentTime={time} />
        <button onClick={() => setTime(1.5)}>Play</button><button onClick={() => setShown(new Blob(['no sound']))}>Another</button></>;
    }`);
  const bars = page.locator('svg rect');
  await expect(bars).toHaveCount(100);
  const heights = await bars.evaluateAll(bars => bars.map(bar => Number(bar.getAttribute('height'))));
  expect(heights.slice(0, 49).every(height => height === 2)).toBe(true);
  expect(heights.slice(51).every(height => height > 35 && height <= 40)).toBe(true);
  const played = () => bars.evaluateAll(bars => bars.filter(bar => bar.getAttribute('fill') === 'rgb(160, 198, 255)').length);
  expect(await played()).toBe(0);
  await button(page, 'Play').click();
  expect(await played()).toBe(75);
  // The bars of one recording do not stay for the next, which this browser cannot read.
  await button(page, 'Another').click();
  await expect(bars).toHaveCount(0);
});

test('LiveAudioVisualizer draws the microphone of any MediaRecorder', async ({ page }) => {
  await open(page, 'compare/react-audio-visualize', 'function LiveAudioVisualizer', `
    const contexts = [];
    window.AudioContext = class extends AudioContext { constructor(options) { super(options); contexts.push(this); } };
    function App() {
      const [mediaRecorder, set] = useShown(null);
      return mediaRecorder ? <><LiveAudioVisualizer mediaRecorder={mediaRecorder} /><button onClick={() => mediaRecorder.stop()}>Stop</button><button onClick={() => mediaRecorder.start()}>Again</button>
        <button onClick={() => app.log.push(contexts.filter(({ state }) => state !== 'closed').length)}>Look</button></> : <button onClick={async () => {
        const recorder = new MediaRecorder(await navigator.mediaDevices.getUserMedia({ audio: true })); recorder.start(); contexts.length = 0; set(recorder);
      }}>Record</button>;
    }`);
  test.skip(!(await webAudioStarts(page)), 'This host has no sound output, so nothing can listen while it records.');
  /** Whether anything is drawn, in the whole picture or in the upper third, which only a sound reaches. */
  const drawn = (part: number) => page.evaluate(part => {
    const canvas = document.querySelector('canvas');
    return canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, Math.round(canvas.height * part)).data.some(value => value > 0);
  }, part);
  const listening = async () => { await button(page, 'Look').click(); return (await log(page)).at(-1); };
  await button(page, 'Record').click();
  for (const session of ['the first recording', 'the second one of the same recorder']) {
    // Chromium's test device beeps for a moment, so look often.
    await expect.poll(() => drawn(1 / 3), { message: session, timeout: 5_000, intervals: [20] }).toBe(true);
    expect(await listening(), session).toBe(1);
    // It listens no longer than the recorder does, and shows nothing old.
    await button(page, 'Stop').click();
    await expect.poll(listening, session).toBe(0);
    expect(await drawn(1), session).toBe(false);
    if (session === 'the first recording') await button(page, 'Again').click();
  }
  await page.evaluate(async () => { await window.app.show(false); for (const track of window.captureTest.tracks) track.stop(); });
});

test('the first example says why it waits after a cancel, and keeps no microphone that comes too late', async ({ page }) => {
  await open(page, 'index', 'export function VoiceRecorder()', 'const App = VoiceRecorder;');
  const requests = () => page.evaluate(() => window.captureTest.requests);
  await page.evaluate(() => { window.captureTest.mode = 'defer'; });
  await button(page, 'Record').press('Enter');
  await button(page, 'Cancel').press('Enter');
  await expect(page.getByRole('alert')).toHaveText("Answer the browser's microphone request first.");
  // It keeps the focus for the time after the answer.
  await expect(button(page, 'Record')).toBeDisabled();
  await expect(button(page, 'Record')).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await requests()).toBe(1);
  await page.evaluate(() => { window.captureTest.mode = 'normal'; return window.captureTest.grant(); });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await assertReleased(page);
  await page.keyboard.press('Enter');
  await expect(button(page, 'Stop')).toBeFocused();
  await captureFor(page, 300);
  // A browser can take its time to finish. Nothing new starts meanwhile, and nothing is lost.
  await page.evaluate(() => {
    const recorder = window.captureTest.recorders.at(-1);
    if (!recorder) throw new Error('No recorder');
    recorder.stop = () => { setTimeout(() => MediaRecorder.prototype.stop.call(recorder), 500); };
  });
  await page.keyboard.press('Enter');
  await expect(button(page, 'Record')).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(page.locator('audio')).toBeVisible();
  await expect(button(page, 'Record')).toBeEnabled();
  expect(await requests()).toBe(2);
  await assertReleased(page);
});

test('a key that is held down or a double click ends no recording in the first example, and replaces none', async ({ page }) => {
  await open(page, 'index', 'export function VoiceRecorder()', 'const App = VoiceRecorder;');
  const requests = () => page.evaluate(() => window.captureTest.requests);
  await hold(page, 'Record');
  await expect(button(page, 'Stop')).toBeVisible();
  await captureFor(page, 300);
  await hold(page, 'Stop');
  await expect(page.locator('audio')).toBeVisible();
  await expect(button(page, 'Record')).toBeFocused();
  expect(await requests()).toBe(1);
  await button(page, 'Record').click();
  await expect(button(page, 'Stop')).toBeVisible();
  await clickAgain(page);
  await captureFor(page, 300);
  await button(page, 'Stop').click();
  await expect(page.locator('audio')).toBeVisible();
  await clickAgain(page);
  await page.waitForTimeout(200);
  await expect(page.locator('audio')).toBeVisible();
  expect(await requests()).toBe(2);
  await assertReleased(page);
});

test('the integration guide lists the microphones, records from the chosen one, and notices that it is gone', async ({ page, browserName }) => {
  test.skip(usesGeneratedSource(browserName), 'This build has no microphones to choose from.');
  await open(page, 'docs/integration', 'function listMicrophones', `
    const select = () => document.querySelector('select');
    function App() { return <><select aria-label="Microphone"><option value="">System</option></select><button onClick={() => listMicrophones(select())}>List</button><button onClick={() => recorder.stop()}>Stop</button>
      <button onClick={() => recordFrom(select()).then(() => app.log.push('recording'), error => app.log.push(error.code))}>Record</button></>; }`);
  const select = page.getByLabel('Microphone');
  const names = () => select.locator('option').allTextContents();
  const record = async () => { const before = (await log(page)).length; await button(page, 'Record').click(); await expect.poll(async () => (await log(page)).length).toBe(before + 1); return (await log(page)).at(-1); };
  await button(page, 'List').click();
  // Chromium's test microphones count as allowed.
  if (browserName === 'firefox') expect(await names()).toEqual(['System']);
  const others = browserName === 'firefox' ? ['Default Audio Device'] : ['Fake Audio Input 1', 'Fake Audio Input 2'];
  for (const index of [0, others.length]) {
    await select.selectOption({ index });
    const chosen = await select.inputValue();
    expect(await record()).toBe('recording');
    await expect.poll(names).toEqual(['System', ...others]);
    await expect(select).toHaveValue(chosen);
    if (chosen) expect(await page.evaluate(() => window.captureTest.tracks.at(-1)?.getSettings().deviceId)).toBe(chosen);
    await button(page, 'Stop').click();
    await assertReleased(page);
  }
  // The chosen one is unplugged. It stays the choice, so nothing records from another one without a word.
  const connected = await select.inputValue();
  const enumerate = (without?: string) => page.evaluate(without => {
    const all = MediaDevices.prototype.enumerateDevices;
    navigator.mediaDevices.enumerateDevices = async () => (await all.call(navigator.mediaDevices)).filter(({ deviceId }) => deviceId !== without);
  }, without);
  await enumerate(connected);
  const rest = others.slice(0, -1);
  for (let times = 0; times < 2; times++) {
    await button(page, 'List').click();
    await expect.poll(names).toEqual(['System', ...rest, `${others.at(-1)} (not connected)`]);
    await expect(select).toHaveValue(connected);
  }
  await select.evaluate(element => { const [option] = (element as HTMLSelectElement).selectedOptions; if (option) option.value = 'unplugged'; });
  expect(await record()).toBe('CONSTRAINTS_UNSATISFIED');
  await expect(select).toHaveValue('unplugged');
  await select.selectOption({ index: 0 });
  await enumerate();
  await button(page, 'List').click();
  await expect.poll(names).toEqual(['System', ...others]);
  await expect(select).toHaveValue('');
  // The list is something else than the recording, which goes on without it.
  await page.evaluate(() => { navigator.mediaDevices.enumerateDevices = () => Promise.reject(new DOMException('Refused', 'NotAllowedError')); });
  expect(await record()).toBe('recording');
  expect(await page.evaluate(() => window.captureTest.tracks.at(-1)?.readyState)).toBe('live');
  await button(page, 'Stop').click();
  await assertReleased(page);
});

test('the button on the page about mediaDevices asks once, and keeps no microphone that comes too late', async ({ page }) => {
  await open(page, 'problems/no-media-devices', 'onStream(stream)', `
    function App() { return <RecordButton onStream={stream => { app.log.push('stream'); stream.getTracks().forEach(track => track.stop()); }} onProblem={error => app.log.push(error.name)} />; }`);
  // The answer comes after both clicks. After an answer, a click rightly asks again.
  await page.evaluate(() => { window.captureTest.mode = 'defer'; });
  await button(page, 'Record').dblclick();
  await page.evaluate(() => window.captureTest.grant());
  await expect.poll(() => log(page)).toEqual(['stream']);
  expect(await page.evaluate(() => window.captureTest.requests)).toBe(1);
  await page.evaluate(() => { window.captureTest.mode = 'deny'; });
  await button(page, 'Record').click();
  await expect.poll(() => log(page)).toEqual(['stream', 'NotAllowedError']);
  await page.evaluate(() => { window.captureTest.mode = 'defer'; });
  await button(page, 'Record').click();
  await expect.poll(() => page.evaluate(() => window.captureTest.requests)).toBe(3);
  await page.evaluate(() => window.app.show(false));
  await expect(button(page, 'Record')).toHaveCount(0);
  await page.evaluate(() => window.captureTest.grant());
  await assertReleased(page);
  expect(await log(page)).toEqual(['stream', 'NotAllowedError']);
});

test('the button on the page about mediaDevices turns the microphone off if the application fails to take it', async ({ page }) => {
  await open(page, 'problems/no-media-devices', 'onStream(stream)', `
    function App() { return <RecordButton onStream={stream => { new MediaRecorder(stream, { mimeType: 'audio/unknown' }); }} onProblem={error => app.log.push(error.name)} />; }`);
  await button(page, 'Record').click();
  await expect.poll(() => log(page)).toEqual(['NotSupportedError']);
  await assertReleased(page);
  await expect(button(page, 'Record')).toBeEnabled();
});

test('fixLongRecording gives the package only what is in front of the first cluster', async ({ page }) => {
  const code = codeBlocks((await readFile('site/compare/fix-webm-duration.md', 'utf8')).replaceAll('\r\n', '\n')).find(({ code }) => code.includes('function fixLongRecording'))?.code;
  const { outputFiles: [script] } = await build({ bundle: true, write: false, format: 'iife', stdin: { loader: 'ts', contents: `${code ?? ''} window.fixLongRecording = fixLongRecording;` },
    // `npm run compare:webm` uses the real package. This one keeps what it gets, and adds one byte.
    plugins: [{ name: 'stand-in', setup({ onLoad, onResolve }) {
      onResolve({ filter: /^@fix-webm-duration\/fix$/ }, ({ path }) => ({ path, namespace: 'stand-in' }));
      onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({ contents: 'export const fixWebmDuration = (...given) => { window.given = given; return Promise.resolve(new Blob([given[0], "+"], { type: given[0].type })); };' }));
    } }] });
  await page.route('**/recording.webm', route => route.fulfill({ path: 'tests/fixtures/recordings/chromium-video.webm' }));
  await page.route('**/empty.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><title>Empty</title></html>' }));
  await page.goto('empty.html');
  await page.addScriptTag({ content: script?.text ?? '' });
  const result = await page.evaluate(async () => {
    const { fixLongRecording, ...state } = window as unknown as { fixLongRecording: (recording: Blob, milliseconds: number) => Promise<Blob>; given?: [Blob, number] };
    const recording = new Blob([await (await fetch('recording.webm')).arrayBuffer()], { type: 'video/webm;codecs=vp8,opus' });
    // Another format, and a header in which the four bytes of a cluster are part of something else.
    const others = ['OggS and more', new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x01, 0x02, 0x03, 0x04, 0x05]), ''].map(part => new Blob([part]));
    const untouched = (await Promise.all(others.map(async other => await fixLongRecording(other, 1000) === other))).every(Boolean) && state.given === undefined;
    const fixed = await fixLongRecording(recording, 4300);
    const [head, milliseconds] = (window as unknown as { given: [Blob, number] }).given;
    const same = async (a: Blob, b: Blob) => a.size === b.size && String(new Uint8Array(await a.arrayBuffer())) === String(new Uint8Array(await b.arrayBuffer()));
    return { untouched, headBytes: head.size, milliseconds, types: [head.type, fixed.type], rest: await same(fixed, new Blob([recording.slice(0, head.size), '+', recording.slice(head.size)])) };
  });
  expect(result).toEqual({ untouched: true, headBytes: 206, milliseconds: 4300, types: ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8,opus'], rest: true });
});

/** Enter goes down on a button and repeats itself until it is released. */
async function hold(page: Page, name: string): Promise<void> {
  await button(page, name).focus();
  await page.keyboard.down('Enter');
  await page.waitForTimeout(500);
  for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
}

test('the recorder for WAV gives each recording once, also after a double click or with a key that is held down', async ({ page }) => {
  await open(page, 'recipes/wav', 'export function WavRecorder', `
    function App() { return <WavRecorder onRecorded={wav => { app.blobs.push(wav); }} />; }`);
  const requests = () => page.evaluate(() => window.captureTest.requests);
  const given = () => page.evaluate(() => window.app.blobs.length);
  await hold(page, 'Record');
  await expect(button(page, 'Stop')).toBeVisible();
  await captureFor(page, 400);
  expect(await given()).toBe(0);
  await hold(page, 'Stop');
  await expect.poll(given).toBe(1);
  await expect(button(page, 'Record')).toBeFocused();
  expect(await requests()).toBe(1);

  await button(page, 'Record').click();
  await expect(button(page, 'Stop')).toBeVisible();
  await clickAgain(page);
  await captureFor(page, 400);
  expect(await given()).toBe(1);
  await button(page, 'Stop').click();
  await expect.poll(given).toBe(2);
  await clickAgain(page);
  await page.waitForTimeout(200);
  await expect(button(page, 'Record')).toBeVisible();
  expect([await requests(), await given()]).toEqual([2, 2]);
  await assertReleased(page);
});

test('a key that is held down or a double click sends no recording to be transcribed', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/transcribe', async route => { requests++; await route.fulfill({ json: { text: `Text ${requests}` } }); });
  await open(page, 'recipes/transcribe', 'export function Transcriber', 'function App() { return <Transcriber />; }');
  await button(page, 'Record').focus();
  await page.keyboard.down('Enter');
  await expect(button(page, 'Stop')).toBeVisible();
  await page.waitForTimeout(500);
  for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await captureFor(page, 400);
  await expect(button(page, 'Stop')).toBeVisible();
  expect(requests).toBe(0);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Text 1')).toBeVisible();

  await button(page, 'Record').click();
  await expect(button(page, 'Stop')).toBeVisible();
  await clickAgain(page);
  await captureFor(page, 400);
  await expect(button(page, 'Stop')).toBeVisible();
  expect(requests).toBe(1);
  await button(page, 'Stop').click();
  await expect(page.getByText('Text 2')).toBeVisible();
  await assertReleased(page);
});

test('the recipe for speech to text sends a recording again after a failure, once for a double click, and keeps the focus', async ({ page }) => {
  let requests = 0, fails = true;
  const bodies: string[] = [];
  await page.route('**/api/transcribe', async route => {
    requests++;
    bodies.push(route.request().postDataBuffer()?.toString('base64') ?? '');
    await route.fulfill(fails ? { status: 502, json: { error: 'Transcription failed' } } : { json: { text: `Text ${requests}` } });
  });
  await open(page, 'recipes/transcribe', 'export function Transcriber', 'function App() { return <Transcriber />; }');
  await button(page, 'Record').press('Enter');
  await expect(button(page, 'Stop')).toBeFocused();
  await captureFor(page, 400);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('The recording could not be transcribed.');
  await expect(button(page, 'Record')).toBeFocused();
  // The answer comes so fast that the button is there again for the second half of a double click.
  await button(page, 'Try again').click();
  await expect.poll(() => requests).toBe(2);
  await expect(button(page, 'Try again')).toBeVisible();
  await clickAgain(page);
  await page.waitForTimeout(200);
  expect(requests).toBe(2);
  fails = false;
  await button(page, 'Try again').press('Enter');
  await expect(page.getByText('Text 3')).toBeVisible();
  await expect(button(page, 'Record')).toBeFocused();
  expect([requests, new Set(bodies).size, await page.evaluate(() => window.captureTest.requests)]).toEqual([3, 1, 1]);
});

test('the recorder for WAV also gives a recording that has ended by itself, and the ones whose conversion takes longer', async ({ page }) => {
  await open(page, 'recipes/wav', 'export function WavRecorder', `
    app.waiting = [];
    function App() { return <WavRecorder onRecorded={wav => { app.blobs.push(wav); }} />; }`);
  const record = async (ms: number) => {
    await button(page, 'Record').click();
    await expect(button(page, 'Stop')).toBeVisible();
    await captureFor(page, ms);
  };
  await record(900);
  // The browser ends it, without a press on Stop.
  await page.evaluate(() => { window.captureTest.recorders.at(-1)?.stop(); });
  await expect.poll(() => page.evaluate(() => window.app.blobs.length)).toBe(1);
  await assertReleased(page);
  expect(await page.evaluate(async () => {
    const wav = window.app.blobs[0] as File;
    const view = new DataView(await wav.arrayBuffer());
    return [wav.name, wav.type, String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), view.getUint32(24, true)];
  })).toEqual(['recording.wav', 'audio/wav', 'RIFF', 16_000]);

  // The conversions finish in another order than they began.
  await page.evaluate(() => {
    const decode = OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData = async function (this: OfflineAudioContext, ...given: Parameters<typeof decode>) {
      const audio = await decode.apply(this, given);
      await new Promise<void>(done => { window.app.waiting.push(done); });
      return audio;
    };
  });
  const converting = (count: number) => expect.poll(() => page.evaluate(() => window.app.waiting.length)).toBe(count);
  await record(2_000);
  await button(page, 'Stop').click();
  await converting(1);
  await record(300);
  await button(page, 'Stop').click();
  await converting(2);
  await page.evaluate(() => { window.app.waiting[1]?.(); window.app.waiting[0]?.(); });
  await expect.poll(() => page.evaluate(() => window.app.blobs.length)).toBe(3);
  // 16,000 samples a second with two bytes each: the short one came first.
  const seconds = await page.evaluate(() => window.app.blobs.map(({ size }) => size / 32_000));
  expect(seconds[0]).toBeGreaterThan(0.5);
  expect(seconds[1]).toBeLessThan(1.5);
  expect(seconds[2]).toBeGreaterThan(1.5);

  // One that the browser cannot read says so, and the next one is fine again.
  await page.evaluate(() => {
    const decode = OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData = function () {
      OfflineAudioContext.prototype.decodeAudioData = decode;
      return Promise.reject(new DOMException('Unreadable', 'EncodingError'));
    };
  });
  await record(300);
  await button(page, 'Stop').click();
  await expect(page.getByRole('alert')).toHaveText('This recording cannot be converted.');
  await record(300);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await button(page, 'Stop').click();
  await converting(3);
  await page.evaluate(() => window.app.waiting[2]?.());
  await expect.poll(() => page.evaluate(() => window.app.blobs.length)).toBe(4);
});
