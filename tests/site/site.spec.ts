import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { transform } from 'esbuild';
import { codeBlocks } from '../../scripts/lib/docs.mjs';
import { assertReleased, captureFor, lacksNativeRecorder, observeCapture, playback, usesGeneratedSource } from '../browser/capture.js';

// The site's own claims, tested where a reader meets them: the demo records, and what the
// problem pages say about each engine is what that engine does now.

const ENGINE: Record<string, string> = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' };
const TYPES: Record<string, string> = { WebM: 'audio/webm', MP4: 'audio/mp4', Ogg: 'audio/ogg' };

const problems: string[] = [];
test.beforeEach(async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  problems.length = 0;
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  await observeCapture(page, usesGeneratedSource(browserName));
});
test.afterEach(() => { expect(problems).toEqual([]); });

/** The table rows about one engine, as the reader sees them: column name to cell text. */
async function rows(page: Page, engine: string): Promise<Record<string, string>[]> {
  const found = await page.locator('table').first().evaluate(table => {
    const texts = (row: Element | null) => [...row?.children ?? []].map(cell => (cell.textContent ?? '').trim());
    const names = texts(table.querySelector('thead tr'));
    return [...table.querySelectorAll('tbody tr')].map(row => Object.fromEntries(texts(row).map((text, index) => [names[index], text])));
  });
  const about = found.filter(row => row.Engine === engine);
  expect(about.length).toBeGreaterThan(0);
  return about;
}

/** Record with the browser's own MediaRecorder, as the page's reader would, and leave the result in a player. */
async function recordNatively(page: Page, mimeType: string | undefined, timeslice: number | undefined): Promise<{ type: string; typeAfterStop: string }> {
  await page.evaluate(async ({ mimeType, timeslice }) => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType });
    const started = new Promise(done => { recorder.onstart = done; });
    recorder.start(timeslice);
    await started;
  }, { mimeType, timeslice });
  await captureFor(page, 1_300);
  return page.evaluate(async () => {
    const recorder = window.captureTest.recorders.at(-1);
    if (!recorder) throw new Error('No recorder');
    const stopped = new Promise(done => { recorder.onstop = done; });
    recorder.stop();
    await stopped;
    for (const track of recorder.stream.getTracks()) track.stop();
    const chunks = window.captureTest.chunks.at(-1) ?? [];
    const type = chunks[0]?.type ?? '';
    document.getElementById('measured')?.remove();
    const player = document.createElement('audio');
    player.id = 'measured';
    player.setAttribute('aria-label', 'Measured');
    player.src = URL.createObjectURL(new Blob(chunks, { type }));
    document.body.append(player);
    return { type, typeAfterStop: recorder.mimeType };
  });
}

test('the home page recorder records, plays with its length, and leaving the page releases the microphone', async ({ page }) => {
  await page.goto('');
  const recorder = page.getByRole('region', { name: 'Recorder' });
  const button = (name: string) => recorder.getByRole('button', { name, exact: true });
  await button('Record').focus();
  await page.keyboard.press('Enter');
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await captureFor(page, 900);
  await expect(recorder.getByLabel('Recording time')).not.toHaveText('0:00.0');
  await button('Pause').click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on, paused');
  await button('Resume').click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await button('Stop').focus();
  await page.keyboard.press('Enter');
  await expect(recorder.getByRole('status')).toHaveText('Microphone off');
  // The same button now records again, and still has the keyboard's focus.
  await expect(button('Record again')).toBeFocused();
  await assertReleased(page);
  const heard = await playback(page, 'Your recording');
  expect(heard.durationSeconds).toBeGreaterThan(0.5);
  expect(heard.ended).toBe(true);
  const { type, name } = await recorder.getByRole('link', { name: 'Download the file' }).evaluate(async link => ({
    type: (await (await fetch((link as HTMLAnchorElement).href)).blob()).type.split(';')[0], name: (link as HTMLAnchorElement).download }));
  expect(name).toBe({ 'audio/webm': 'recording.webm', 'audio/ogg': 'recording.ogg', 'audio/mp4': 'recording.m4a' }[type ?? '']);

  await button('Record again').click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await page.getByRole('link', { name: 'Get started' }).click();
  await expect(page.getByRole('heading', { name: 'Getting started', level: 1 })).toBeVisible();
  await assertReleased(page);
  // The document was not reloaded, so the site released the microphone, not the browser.
  expect(await page.evaluate(() => window.captureTest.requests)).toBe(2);
  expect(await page.evaluate(() => window.captureTest.urls.size)).toBe(0);
});

test('the demo explains a refused microphone, and recovers', async ({ page }) => {
  await page.goto('demo');
  const recorder = page.getByRole('region', { name: 'Recorder' });
  await expect(recorder).toBeVisible();
  await page.evaluate(() => { window.captureTest.mode = 'deny'; });
  await recorder.getByRole('button', { name: 'Record' }).click();
  await expect(recorder.getByRole('alert')).toBeVisible();
  await page.evaluate(() => { window.captureTest.mode = 'normal'; });
  await recorder.getByRole('button', { name: 'Record' }).click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await recorder.getByRole('button', { name: 'Discard' }).click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone off');
  await expect(recorder.getByRole('alert')).toHaveCount(0);
  await assertReleased(page);
});

test('every page fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const addresses = (await (await page.request.get('sitemap.xml')).text()).matchAll(/<loc>https:\/\/[^/]+\/recstead\/([^<]*)<\/loc>/g);
  let pages = 0;
  for (const [, path = ''] of addresses) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
    pages++;
  }
  expect(pages).toBeGreaterThan(8);
});

test('the duration page describes this engine, and its player fix works', async ({ page, browser, browserName }) => {
  test.setTimeout(90_000);
  await page.goto('problems/no-duration');
  const engine = ENGINE[browserName] ?? '';
  await expect(page.getByText(`${engine} ${browser.version().split('.').slice(0, browserName === 'webkit' ? 2 : 1).join('.')}`).first()).toBeVisible();
  for (const row of await rows(page, engine)) {
    const container = /^(\w+)/.exec(row.Format ?? '')?.[1] ?? '';
    for (const [column, timeslice] of [['start()', undefined], ['start(1000)', 1000]] as const) {
      const { type } = await recordNatively(page, row.Format?.includes('default') ? undefined : TYPES[container], timeslice);
      expect(type).toContain(TYPES[container]);
      const { durationSeconds } = await playback(page, 'Measured');
      const claim = `${engine}, ${row.Format}, ${column}`;
      if (row[column] === 'Infinity') expect(durationSeconds, claim).toBe(-1);
      else { expect(row[column]).toBe('Correct'); expect(durationSeconds, claim).toBeGreaterThan(1); }
    }
  }

  const blocks = codeBlocks(await readFile('site/problems/no-duration.md', 'utf8'));
  const fix = blocks.find(({ code }) => code.startsWith('function findDuration'));
  if (!fix) throw new Error('The page has no findDuration function.');
  await recordNatively(page, 'audio/webm', 1000);
  const { code } = await transform(fix.code, { loader: 'ts' });
  const repaired = await page.evaluate(async code => {
    const player = document.getElementById('measured') as HTMLAudioElement;
    const source = player.src;
    const fresh = document.createElement('audio');
    (new Function(`${code}; return findDuration;`)() as (audio: HTMLAudioElement) => void)(fresh);
    fresh.src = source;
    document.body.append(fresh);
    for (let attempt = 0; attempt < 100 && !(Number.isFinite(fresh.duration) && fresh.currentTime === 0 && !fresh.seeking); attempt++) {
      await new Promise(done => { setTimeout(done, 50); });
    }
    return { known: Number.isFinite(fresh.duration), currentTime: fresh.currentTime };
  }, code);
  // The page says that this fix does nothing in Firefox.
  expect(repaired).toEqual({ known: browserName !== 'firefox', currentTime: 0 });
});

test('the formats page describes this engine', async ({ page, browser, browserName }) => {
  test.setTimeout(60_000);
  await page.goto('problems/recording-formats');
  const engine = ENGINE[browserName] ?? '';
  await expect(page.getByText(`${engine} ${browser.version().split('.').slice(0, browserName === 'webkit' ? 2 : 1).join('.')}`).first()).toBeVisible();
  const [row] = await rows(page, engine);
  const standard = await recordNatively(page, undefined, undefined);
  expect(standard.type).toBe(row?.Default);
  // The page warns about reading the recorder's type after it has stopped.
  expect(standard.typeAfterStop === '').toBe(browserName === 'firefox');
  for (const [container, type] of Object.entries(TYPES)) {
    const supported = await page.evaluate(type => MediaRecorder.isTypeSupported(type), type);
    expect(supported ? 'Yes' : 'No', `${engine} records ${container}`).toBe(row?.[container]);
    if (supported) expect((await recordNatively(page, type, undefined)).type).toContain(type);
  }
  expect(await page.evaluate(() => ['audio/mpeg', 'audio/mp3', 'audio/wav'].filter(type => MediaRecorder.isTypeSupported(type)))).toEqual([]);
  expect((await recordNatively(page, 'audio/webm;codecs=opus', undefined)).type).toContain('audio/webm');
  expect(await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    try { new MediaRecorder(stream, { mimeType: 'audio/mpeg' }); return 'accepted'; }
    catch (error) { return (error as DOMException).name; }
    finally { for (const track of stream.getTracks()) track.stop(); }
  })).toBe('NotSupportedError');
});

test('the microphone page is right about what leaves a track running', async ({ page }) => {
  await page.goto('problems/microphone-stays-on');
  expect(await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const [track] = stream.getAudioTracks();
    if (!track) throw new Error('No track');
    const clone = track.clone();
    const recorder = new MediaRecorder(stream);
    const after = (type: string, action: () => void) => new Promise<MediaStreamTrackState>(done => {
      recorder.addEventListener(type, () => done(track.readyState), { once: true });
      action();
    });
    await after('start', () => recorder.start());
    const paused = await after('pause', () => recorder.pause());
    const stopped = await after('stop', () => recorder.stop());
    stream.removeTrack(track);
    const removed = track.readyState;
    track.stop();
    const states = { paused, stopped, removed, ended: track.readyState, clone: clone.readyState };
    clone.stop();
    return states;
  })).toEqual({ paused: 'live', stopped: 'live', removed: 'live', ended: 'ended', clone: 'live' });
});
