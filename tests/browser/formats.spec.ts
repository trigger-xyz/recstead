import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { longRecording } from '../helpers/long-recording.mjs';
import { captureFor, observeCapture, playback, usesGeneratedSource, lacksNativeRecorder } from './capture.js';

// A recording has to work for the person who receives it, whatever browser each of them has. These hold 4.3 s
// and were made with start(1000) in the browser they are named after: a tone of 1,000 Hz, and a small canvas.
const ENGINES = ['chromium', 'firefox', 'webkit'];
const SECONDS = 4.3;

test.beforeEach(async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This engine build has no MediaRecorder.');
  await observeCapture(page, usesGeneratedSource(browserName));
  await page.route('**/recordings/*', route => route.fulfill({ path: `tests/fixtures/recordings/${route.request().url().split('/').at(-1)}` }));
  await page.goto('/synthetic/');
});

test('fixWebmDuration makes recordings from every browser show their length, seek and play twice in this one', async ({ page }, { project }) => {
  const names = ENGINES.flatMap(engine => ['sound', 'video', 'canvas'].map(kind => `${engine}-${kind}.webm`));
  // Two packages have made these unplayable for WebKit.
  names.push(...ENGINES.map(engine => `${engine}-video.fix-webm-duration.webm`), 'chromium-sound.fix-webm-duration-scoped.webm');
  // Of the browsers here, only Chrome plays H.264 in Matroska, which is also what it records.
  if (project.name === 'chrome') names.push('chrome-matroska.mkv');
  await page.evaluate(async ([entry, names]) => {
    const { fixWebmDuration }: typeof import('recstead/webm') = await import(entry);
    for (const name of names) {
      const type = name.endsWith('.mkv') ? 'video/x-matroska;codecs=avc1,opus' : 'video/webm';
      const recording = new Blob([await (await fetch(`/recordings/${name}`)).arrayBuffer()], { type });
      const player = document.createElement('video');
      player.setAttribute('aria-label', name);
      player.src = URL.createObjectURL(await fixWebmDuration(recording));
      document.body.append(player);
    }
  }, ['/@id/recstead/webm', names] as const);
  const seen = await Promise.all(names.map(async name => ({ name, ...await playback(page, name) })));
  for (const { name, durationSeconds, seekableSeconds, seekedSeconds, ended, replayed } of seen) {
    expect(Math.abs(durationSeconds - SECONDS), `${name} shows ${durationSeconds} s`).toBeLessThan(0.2);
    expect(Math.abs(seekableSeconds - durationSeconds), `${name} seeks to ${seekableSeconds} s`).toBeLessThan(0.1);
    expect(Math.abs(seekedSeconds - (durationSeconds - 0.5)), `${name} lands at ${seekedSeconds} s`).toBeLessThan(0.1);
    expect({ name, ended, replayed }).toEqual({ name, ended: true, replayed: true });
  }
});

test('fixWebmDuration completes a recording of more than 2 GB, which no browser reads as a whole', async ({ page, browserName }) => {
  const long = await page.evaluateHandle(longRecording, { start: await readFile('tests/fixtures/recordings/chromium-canvas.webm', 'base64'), megabytes: 2100 });
  const completed = await long.evaluate(async ({ recording, milliseconds }, [entry, plays]) => {
    const { fixWebmDuration }: typeof import('recstead/webm') = await import(entry);
    const fixed = await fixWebmDuration(recording);
    const head = new DataView(await fixed.slice(0, 400).arrayBuffer());
    let stated = NaN;
    for (let at = 0; at < 300; at++) if (head.getUint32(at) >>> 8 === 0x448988) stated = head.getFloat64(at + 3);
    const player = document.createElement('video');
    player.src = URL.createObjectURL(fixed);
    if (plays) await new Promise((done, fail) => { player.onloadedmetadata = done; player.onerror = () => { fail(new Error(player.error?.message)); }; });
    return { bytes: recording.size, added: fixed.size - recording.size, stated, shown: plays ? player.duration * 1000 : stated, wanted: milliseconds };
    // Playwright's WebKit opens no Blob of more than about 100 MB in a player, completed or not.
  }, ['/@id/recstead/webm', browserName !== 'webkit'] as const);
  expect(completed.bytes).toBeGreaterThan(2 ** 31);
  expect(Math.abs(completed.stated - completed.wanted)).toBeLessThan(1);
  expect(Math.abs(completed.shown - completed.wanted)).toBeLessThan(100);
  // A length, and an entry in the index for each cluster of five seconds.
  expect(completed.added).toBeGreaterThan(27 * completed.wanted / 5000);
  expect(completed.added).toBeLessThan(27 * completed.wanted / 5000 + 100);
});

test('toWav converts recordings from every browser, and the one made here, to the requested rate', async ({ page }) => {
  const convert = (source: string | null) => page.evaluate(async ([entry, source]) => {
    const { toSamples, toWav }: typeof import('recstead/wav') = await import(entry);
    const { formatRecorder } = window as unknown as { formatRecorder?: import('recstead').Recorder };
    const recording = source === null ? (await formatRecorder?.stop())?.blob : new File([await (await fetch(`/recordings/${source}`)).arrayBuffer()], source);
    if (!recording) throw new Error('Nothing was recorded');
    const wav = await toWav(recording, 16_000);
    // Read the file back as a service would: only its samples, at the rate it declares.
    const data = new DataView(await wav.arrayBuffer());
    const rate = data.getUint32(24, true);
    const samples = Array.from({ length: (data.byteLength - 44) / 2 }, (_, index) => data.getInt16(44 + index * 2, true));
    // The pitch in the middle second. AAC begins with some silence, whose length depends on the decoder.
    const middle = samples.slice(rate, 2 * rate);
    const crossings = middle.filter((sample, index) => index > 0 && sample < 0 !== middle[index - 1]! < 0).length;
    return { name: wav.name, type: wav.type, rate, seconds: samples.length / rate, tone: crossings / 2, loudest: Math.max(...samples.map(Math.abs)) / 0x7fff,
      sameSamples: (await toSamples(recording, 16_000)).length === samples.length };
  }, ['/@id/recstead/wav', source] as const);

  for (const name of [...ENGINES.flatMap(engine => [`${engine}-sound.webm`, `${engine}-video.webm`]), 'firefox-sound.ogg', 'webkit-sound.m4a']) {
    const wav = await convert(name);
    expect(wav, name).toMatchObject({ name: name.replace(/\w+$/, 'wav'), type: 'audio/wav', rate: 16_000, sameSamples: true });
    expect(Math.abs(wav.seconds - SECONDS), `${name} lasts ${wav.seconds} s`).toBeLessThan(0.1);
    expect(Math.abs(wav.tone - 1_000), `${name} sounds at ${wav.tone} Hz`).toBeLessThan(5);
    expect(wav.loudest, name).toBeGreaterThan(0.1);
  }

  await page.evaluate(async entry => {
    const { createRecorder }: typeof import('recstead') = await import(entry);
    const recorder = createRecorder();
    Object.assign(window, { formatRecorder: recorder });
    await recorder.start();
  }, '/@id/recstead');
  await captureFor(page, 2_200);
  const own = await convert(null);
  expect(own).toMatchObject({ name: 'recording.wav', type: 'audio/wav', rate: 16_000, sameSamples: true });
  expect(own.seconds).toBeGreaterThan(1);
  expect(own.loudest).toBeGreaterThan(0.02);
});
