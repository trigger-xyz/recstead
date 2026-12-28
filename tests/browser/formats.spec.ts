import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { longRecording } from '../helpers/long-recording.mjs';
import { captureFor, observeCapture, playback, usesGeneratedSource, lacksNativeRecorder, type Playback } from './capture.js';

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
  // Two packages have made the first four unplayable for WebKit. The fifth has got its length and no index, so Chrome does not play it.
  names.push(...ENGINES.map(engine => `${engine}-video.fix-webm-duration.webm`), 'chromium-sound.fix-webm-duration-scoped.webm', 'firefox-sound.fix-webm-duration-start.webm');
  // After requestData(), Chromium's files say that they last 1 ms.
  names.push(...['sound', 'video', 'canvas'].map(kind => `chromium-${kind}.request-data.webm`));
  // Of the browsers here, only Chrome plays H.264 in Matroska, which is also what it records.
  if (project.name === 'chrome') names.push('chrome-matroska.mkv');
  const seen: ({ name: string } & Playback)[] = [];
  // A few at a time: with twenty players at once, WebKit gives up on some of them.
  for (let from = 0; from < names.length; from += 5) {
    const group = names.slice(from, from + 5);
    await page.evaluate(async ([entry, names]) => {
      const { fixWebmDuration }: typeof import('recstead/webm') = await import(entry);
      document.querySelectorAll('video').forEach(player => { player.removeAttribute('src'); player.load(); player.remove(); });
      for (const name of names) {
        const type = name.endsWith('.mkv') ? 'video/x-matroska;codecs=avc1,opus' : 'video/webm';
        const recording = new Blob([await (await fetch(`/recordings/${name}`)).arrayBuffer()], { type });
        const player = document.createElement('video');
        player.setAttribute('aria-label', name);
        player.src = URL.createObjectURL(await fixWebmDuration(recording));
        document.body.append(player);
      }
    }, ['/@id/recstead/webm', group] as const);
    seen.push(...await Promise.all(group.map(async name => ({ name, ...await playback(page, name) }))));
  }
  for (const { name, durationSeconds, seekableSeconds, seekedSeconds, ended, replayed } of seen) {
    expect(Math.abs(durationSeconds - SECONDS), `${name} shows ${durationSeconds} s`).toBeLessThan(0.2);
    expect(Math.abs(seekableSeconds - durationSeconds), `${name} seeks to ${seekableSeconds} s`).toBeLessThan(0.1);
    expect(Math.abs(seekedSeconds - (durationSeconds - 0.5)), `${name} lands at ${seekedSeconds} s`).toBeLessThan(0.1);
    expect({ name, ended, replayed }).toEqual({ name, ended: true, replayed: true });
  }
});

test('a repaired recording starts at once when somebody presses play some time after it was loaded', async ({ page }) => {
  // Firefox waits 15 seconds if the file says a millisecond more than what it can derive from the frames. It does not with
  // preload="auto", which most pages leave out.
  const names = [...ENGINES.flatMap(engine => ['sound', 'video', 'canvas'].map(kind => `${engine}-${kind}.webm`)),
    ...['sound', 'video', 'canvas'].map(kind => `chromium-${kind}.request-data.webm`), 'firefox-sound-short.fix-webm-duration.webm'];
  const waited = await page.evaluate(async ([entry, names]) => {
    const { fixWebmDuration }: typeof import('recstead/webm') = await import(entry);
    const players = await Promise.all(names.map(async name => {
      const player = document.body.appendChild(Object.assign(document.createElement('video'), { muted: true, controls: true }));
      const loaded = new Promise((done, fail) => { player.addEventListener('loadeddata', done, { once: true }); player.onerror = () => { fail(new Error(`${name}: ${player.error?.message}`)); }; });
      player.src = URL.createObjectURL(await fixWebmDuration(await (await fetch(`/recordings/${name}`)).blob()));
      await loaded;
      return { name, player };
    }));
    await new Promise(done => { setTimeout(done, 1_000); });
    return Promise.all(players.map(async ({ name, player }) => {
      const pressed = performance.now();
      void player.play().catch(() => {});
      while (player.currentTime < 0.05 && performance.now() - pressed < 10_000) await new Promise(done => { setTimeout(done, 20); });
      return { name, seconds: (performance.now() - pressed) / 1_000 };
    }));
  }, ['/@id/recstead/webm', names] as const);
  for (const { name, seconds } of waited) expect(seconds, `${name} starts after ${seconds} s`).toBeLessThan(6);
});

test('a recording whose data the application requested in between gains its length and an index', async ({ page }) => {
  const recorded = await page.evaluate(async entry => {
    const { fixWebmDuration }: typeof import('recstead/webm') = await import(entry);
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', ({ data }) => { chunks.push(data); });
    const stopped = new Promise(done => { recorder.addEventListener('stop', done, { once: true }); });
    // Without start(1000), a browser keeps everything until somebody asks for it.
    recorder.start();
    await new Promise(done => { setTimeout(done, 1_500); });
    recorder.requestData();
    await new Promise(done => { setTimeout(done, 1_500); });
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => { track.stop(); });
    const native = new Blob(chunks, { type: recorder.mimeType });
    const player = document.createElement('video');
    player.setAttribute('aria-label', 'requested');
    player.src = URL.createObjectURL(await fixWebmDuration(native));
    document.body.append(player);
    const { duration } = await new AudioContext().decodeAudioData(await native.arrayBuffer());
    return { chunks: chunks.length, duration };
  }, '/@id/recstead/webm');
  expect(recorded.chunks).toBeGreaterThan(1);
  expect(recorded.duration).toBeGreaterThan(1);
  const { durationSeconds, seekableSeconds, seekedSeconds, ended, replayed } = await playback(page, 'requested');
  expect(Math.abs(durationSeconds - recorded.duration), `it shows ${durationSeconds} s of ${recorded.duration} s`).toBeLessThan(0.2);
  expect(Math.abs(seekableSeconds - durationSeconds)).toBeLessThan(0.1);
  expect(Math.abs(seekedSeconds - (durationSeconds - 0.5))).toBeLessThan(0.1);
  expect({ ended, replayed }).toEqual({ ended: true, replayed: true });
});

test('a video without sound shows the length that the application measured, and one with sound its own', async ({ page, browserName }) => {
  const seen = await page.evaluate(async ([entry, engines]) => {
    const { fixWebmDuration }: typeof import('recstead/webm') = await import(entry);
    return Promise.all(engines.flatMap(engine => ['canvas', 'video'].map(async kind => {
      // Outside the page, WebKit sometimes stops loading a player.
      const player = document.body.appendChild(document.createElement('video'));
      const heard = (type: string) => new Promise((done, fail) => { player.addEventListener(type, done, { once: true }); player.onerror = () => { fail(new Error(player.error?.message)); }; });
      const loaded = heard('loadeddata');
      player.src = URL.createObjectURL(await fixWebmDuration(await (await fetch(`/recordings/${engine}-${kind}.webm`)).blob(), 8_000));
      await loaded;
      const { duration } = player;
      const moved = heard('seeked');
      player.currentTime = 7;
      await moved;
      return { name: `${engine}-${kind}`, duration, at: player.currentTime };
    })));
  }, ['/@id/recstead/webm', ENGINES] as const);
  for (const { name, duration, at } of seen) {
    // WebKit goes by the pictures as soon as it has read them all, whatever the file says.
    if (name.endsWith('canvas') && browserName !== 'webkit') expect({ name, duration, at }).toEqual({ name, duration: 8, at: 7 });
    else if (name.endsWith('video')) expect(Math.abs(duration - SECONDS), `${name} shows ${duration} s`).toBeLessThan(0.2);
    else expect(duration, name).toBeGreaterThan(SECONDS - 0.2);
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
