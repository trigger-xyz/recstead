import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { expect, test, type BrowserType, type Frame, type Page } from '@playwright/test';
import { transform } from 'esbuild';
import { codeBlocks } from '../../scripts/lib/docs.mjs';
import { firefoxHome } from '../../scripts/lib/firefox.mjs';
import { assertReleased, captureFor, decodedSeconds, lacksNativeRecorder, observeCapture, playback, usesGeneratedSource, webAudioStarts } from '../browser/capture.js';
import { elements, inside } from '../helpers/webm.mjs';
import { clickAgain, tabKey, tapTwice } from './application.js';

// The site's own claims, tested where a reader meets them: the demo records, and what the
// problem pages say about each engine is what that engine does now.

const ENGINE: Record<string, string> = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' };
const TYPES: Record<string, string> = { WebM: 'audio/webm', MP4: 'audio/mp4', Ogg: 'audio/ogg' };

const problems: string[] = [];
test.beforeEach(async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  problems.length = 0;
  // WebKit itself complains about a page that was left while it looked into its cache.
  page.on('pageerror', error => { if (error.message !== 'Context is stopped') problems.push(error.message); });
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  await observeCapture(page, usesGeneratedSource(browserName));
});
test.afterEach(() => { expect(problems).toEqual([]); });

/** The rows of a table, as the reader sees them: column name to cell text. */
async function table(page: Page, index: number): Promise<Record<string, string>[]> {
  return page.locator('table').nth(index).evaluate(table => {
    const texts = (row: Element | null) => [...row?.children ?? []].map(cell => (cell.textContent ?? '').trim());
    const names = texts(table.querySelector('thead tr'));
    return [...table.querySelectorAll('tbody tr')].map(row => Object.fromEntries(texts(row).map((text, index) => [names[index], text])));
  });
}

/** What the page's first table says about one engine. */
async function rows(page: Page, engine: string): Promise<Record<string, string>[]> {
  const about = (await table(page, 0)).filter(row => row.Engine === engine);
  expect(about.length).toBeGreaterThan(0);
  return about;
}

/** Record with the browser's own MediaRecorder, as the page's reader would, and leave the result in a player. */
async function recordNatively(page: Page, mimeType: string | undefined, timeslice: number | undefined, { video = false, request = false } = {}): Promise<{ type: string; typeAfterStop: string; bytes: Buffer }> {
  await page.evaluate(async ({ mimeType, timeslice, video }) => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (video) {
      const canvas = document.createElement('canvas');
      const brush = canvas.getContext('2d');
      const [picture] = canvas.captureStream(10).getTracks();
      if (!brush || !picture) throw new Error('No picture');
      stream.addTrack(picture);
      let frame = 0;
      const timer = setInterval(() => { if (picture.readyState === 'ended') clearInterval(timer); brush.fillStyle = `hsl(${frame++ * 20} 80% 50%)`; brush.fillRect(0, 0, 300, 150); }, 100);
    }
    const recorder = new MediaRecorder(stream, { mimeType });
    const started = new Promise(done => { recorder.onstart = done; });
    recorder.start(timeslice);
    await started;
  }, { mimeType, timeslice, video });
  await captureFor(page, 1_300);
  const { data, ...result } = await page.evaluate(async request => {
    const recorder = window.captureTest.recorders.at(-1);
    if (!recorder) throw new Error('No recorder');
    if (request) recorder.requestData();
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
    return { type, typeAfterStop: recorder.mimeType, data: Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())) };
  }, request);
  return { ...result, bytes: Buffer.from(data) };
}

/** Recordings that engines have made, for the page to load. */
async function serveRecordings(page: Page): Promise<void> {
  await page.route('**/recordings/*', route => route.fulfill({ path: `tests/fixtures/recordings/${route.request().url().split('/').at(-1)}` }));
}

interface Play { complete: boolean; toldTheEnd: boolean; promise: string; error: string }

/**
 * Recordings in an ordinary player, or in one of an application's own that loads them in another way.
 * After some seconds somebody presses play, and then again.
 */
async function playTwice(page: Page, files: string[], preload?: 'auto' | 'none', seconds = 1): Promise<{ first: Play; second: Play }[]> {
  await serveRecordings(page);
  // Now and then WebKit ends a WebM recording again at once, or hangs, whoever wrote the file. Another press starts it over.
  const presses = page.context().browser()?.browserType().name() === 'webkit' ? 3 : 1;
  return page.evaluate(([files, preload, seconds, presses]) => Promise.all(files.map(async file => {
    // WebKit does not play Ogg in a video element.
    const player = document.createElement(file.includes('sound') ? 'audio' : 'video');
    Object.assign(player, { muted: true, ...preload ? { preload } : { controls: true }, src: URL.createObjectURL(await (await fetch(`/recordings/${file}`)).blob()) });
    // The last one stays outside the page, as with new Audio().
    if (preload !== 'none') document.body.append(player);
    await new Promise(done => { setTimeout(done, seconds * 1_000); });
    const play = async (): Promise<Play> => {
      const events = new Set<string>();
      let promise = 'pending';
      // Where it plays. After the first time the player still stands at the end.
      let start = Infinity;
      player.ontimeupdate = () => { start = Math.min(start, player.currentTime); };
      // A player pauses itself at the end, also when it then does not send "ended".
      const over = new Promise(done => {
        for (const name of ['pause', 'ended', 'error']) player.addEventListener(name, () => { events.add(name); done(name); }, { once: true });
        setTimeout(done, 8_000);
      });
      player.play().then(() => { promise = 'resolved'; }, (reason: Error) => { promise = reason.message; });
      await over;
      await new Promise(done => { setTimeout(done, 300); });
      return { complete: start < 1 && player.currentTime > 4 && !player.error, toldTheEnd: events.has('ended'), promise, error: player.error?.message ?? '' };
    };
    const first = await play();
    let second = await play();
    for (let press = 1; press < presses && !second.complete; press++) {
      player.pause();
      second = await play();
    }
    return { first, second };
  })), [files, preload, seconds, presses] as const);
}

/**
 * The length that a player shows first. WebKit corrects a zero a moment later, and a page that has loaded another file before mostly sees only the corrected
 * length. So each file has a page of its own. On a busy machine a player can miss the zero there too, so in WebKit several look.
 */
async function firstLengths(page: Page, files: string[]): Promise<number[]> {
  const players = page.context().browser()?.browserType().name() === 'webkit' ? 5 : 1;
  const lengths: number[] = [];
  for (const file of files) {
    const own = await page.context().newPage();
    await serveRecordings(own);
    await own.goto(page.url());
    lengths.push(await own.evaluate(async ([file, players]) => {
      const source = URL.createObjectURL(await (await fetch(`/recordings/${file}`)).blob());
      let shortest = Infinity;
      for (let tries = 0; tries < players && shortest > 0; tries++) {
        shortest = Math.min(shortest, await new Promise<number>(done => {
          const player = document.createElement(file.includes('sound') ? 'audio' : 'video');
          player.onloadedmetadata = () => { done(player.duration); };
          player.src = source;
        }));
      }
      return shortest;
    }, [file, players] as const));
    await own.close();
  }
  return lengths;
}

/** The milliseconds that a WebM file states, in four or eight bytes. Firefox writes a zero, which says nothing. */
function statedLength(webm: Buffer): number {
  for (const element of elements(webm)) {
    if (element.id !== '1549a966') continue;
    const length = inside(webm, element).find(({ id }) => id === '4489')?.bytes;
    return length?.length === 4 ? length.readFloatBE() : length?.readDoubleBE() ?? 0;
  }
  return 0;
}

type Site = Record<string, { body?: string; headers?: Record<string, string> }>;

/** A second browser, whose microphone the tests do not replace, with a web of its own. Every address in it answers. */
async function withBrowser(type: BrowserType, user: 'allows' | 'refuses' | 'has not been asked', site: Site, look: (page: Page) => Promise<void>): Promise<void> {
  const browser = await type.launch({
    chromium: { args: ['--use-fake-device-for-media-stream', ...{ allows: ['--use-fake-ui-for-media-stream'], refuses: ['--use-fake-ui-for-media-stream=deny'], 'has not been asked': [] }[user]] },
    firefox: { ...firefoxHome(), firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': user === 'allows', 'permissions.default.microphone': { allows: 1, refuses: 2, 'has not been asked': 0 }[user] } },
  }[type.name()]);
  try {
    // In Chromium this also hides what a page's own headers forbid.
    const context = await browser.newContext(user === 'allows' && type.name() !== 'firefox' ? { permissions: ['microphone'] } : {});
    await context.route(/^https?:/, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>', ...site[route.request().url()] }));
    await look(await context.newPage());
  } finally { await browser.close(); }
}

/** What a request for the microphone ends with, and what the browser says about the permission. */
async function request(frame: Page | Frame, constraints: MediaStreamConstraints = { audio: true }): Promise<{ name: string; message: string; state: PermissionState }> {
  return frame.evaluate(async constraints => {
    const { state } = await navigator.permissions.query({ name: 'microphone' });
    try {
      for (const track of (await navigator.mediaDevices.getUserMedia(constraints)).getTracks()) track.stop();
      return { name: 'granted', message: '', state };
    } catch (error) { return { name: (error as Error).name, message: (error as Error).message, state }; }
  }, constraints);
}

/** The code of a page's block that contains some text. */
async function block(path: string, text: string): Promise<string> {
  const found = codeBlocks(await readFile(`site/${path}.md`, 'utf8')).find(({ code }) => code.includes(text));
  if (!found) throw new Error(`${path} has no block with ${text}`);
  return found.code;
}

test('the home page recorder records, plays with its length, and leaving the page releases the microphone', async ({ page }) => {
  await page.goto('');
  const recorder = page.getByRole('region', { name: 'Recorder' });
  const button = (name: string) => recorder.getByRole('button', { name, exact: true });
  /** The highest of some bars on the display. Silence is 2. */
  const highest = (first: number, last: number) => recorder.locator('.signal path').evaluate((path, [first, last]) =>
    Math.max(...[...(path.getAttribute('d') ?? '').matchAll(/v(\d+)/g)].slice(first, last).map(([, height]) => Number(height))), [first, last] as const);
  const listens = await webAudioStarts(page);
  await button('Record').focus();
  expect(await page.evaluate(() => window.captureTest.requests)).toBe(0);
  await expect(recorder.getByLabel('Recording time')).toHaveText('00:00.0');
  await page.keyboard.press('Enter');
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await captureFor(page, 900);
  await expect(recorder.getByLabel('Recording time')).not.toHaveText('00:00.0');
  await expect.poll(() => page.evaluate(() => window.captureTest.copies.length)).toBeGreaterThan(0);
  if (listens) await expect.poll(() => highest(60, 80)).toBeGreaterThan(10);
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
  // The display now shows the whole recording, and no longer only its end.
  if (listens) await expect.poll(() => highest(0, 60)).toBeGreaterThan(10);
  const heard = await playback(page, 'Your recording');
  expect(heard.durationSeconds).toBeGreaterThan(0.5);
  expect(heard.ended).toBe(true);
  const { type, name } = await recorder.getByRole('link', { name: 'Download the file' }).evaluate(async link => ({
    type: (await (await fetch((link as HTMLAnchorElement).href)).blob()).type.split(';')[0], name: (link as HTMLAnchorElement).download }));
  expect(name).toBe({ 'audio/webm': 'recording.webm', 'audio/ogg': 'recording.ogg', 'audio/mp4': 'recording.m4a' }[type ?? '']);

  // Nothing moves for people who prefer less motion, apart from the clock.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await button('Record again').click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await expect.poll(() => highest(0, 80)).toBe(2);
  await captureFor(page, 700);
  expect(await highest(0, 80)).toBe(2);
  await page.getByRole('link', { name: 'Get started' }).click();
  await expect(page.getByRole('heading', { name: 'Getting started', level: 1 })).toBeVisible();
  await assertReleased(page);
  // The document was not reloaded, so the site released the microphone, not the browser.
  expect(await page.evaluate(() => window.captureTest.requests)).toBe(2);
  expect(await page.evaluate(() => window.captureTest.urls.size)).toBe(0);
});

test('a double click, or Enter that is held down, presses the button of the demo once', async ({ page }) => {
  await page.goto('demo');
  const recorder = page.getByRole('region', { name: 'Recorder' });
  const status = recorder.getByRole('status');
  await expect(page.locator('.instrument')).not.toHaveAttribute('inert');
  const hold = async () => {
    for (let repeat = 0; repeat < 6; repeat++) { await page.keyboard.down('Enter'); await page.waitForTimeout(50); }
    await page.keyboard.up('Enter');
  };
  await recorder.getByRole('button', { name: 'Record' }).click();
  await clickAgain(page);
  await expect(status).toHaveText('Microphone on');
  await page.waitForTimeout(500);
  await expect(status).toHaveText('Microphone on');
  await recorder.getByRole('button', { name: 'Stop' }).focus();
  await hold();
  await expect(recorder.getByRole('button', { name: 'Record again' })).toBeFocused();
  await expect(recorder.getByLabel('Your recording')).toBeVisible();
  await hold();
  await expect(status).toHaveText('Microphone on');
  await recorder.getByRole('button', { name: 'Stop' }).click();
  await clickAgain(page);
  await expect(recorder.getByRole('button', { name: 'Record again' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(status).toHaveText('Microphone off');
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });
  test('two quick taps press the button of the demo once', async ({ page }) => {
    await page.goto('demo');
    const recorder = page.getByRole('region', { name: 'Recorder' });
    const status = recorder.getByRole('status');
    const button = (name: string) => recorder.getByRole('button', { name, exact: true });
    const discard = async () => { await button('Discard').click(); await expect(status).toHaveText('Microphone off'); };
    await expect(page.locator('.instrument')).not.toHaveAttribute('inert');
    for (const name of ['Record', 'Record again']) {
      await tapTwice(page, button(name), button('Stop'), discard);
      await captureFor(page, 700);
      await expect(status).toHaveText('Microphone on');
      await button('Stop').tap();
      await expect(button('Record again')).toBeVisible();
      await page.waitForTimeout(600);
    }
    await assertReleased(page);
  });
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

test('the demo plays a file and stops capture when the browser hides the page for navigation', async ({ page }) => {
  await page.goto('demo');
  const recorder = page.getByRole('region', { name: 'Recorder' });
  await recorder.getByRole('button', { name: 'Record' }).click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await captureFor(page, 900);
  await recorder.getByRole('button', { name: 'Stop' }).click();
  await expect(recorder.getByLabel('Your recording')).toBeVisible();
  await assertReleased(page);
  expect((await playback(page, 'Your recording')).ended).toBe(true);
  await recorder.getByRole('button', { name: 'Record again' }).click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect(recorder.getByRole('status')).toHaveText('Microphone off');
  await assertReleased(page);
});

test('leaving the demo turns the microphone off, also while the browser is still finishing a recording', async ({ page }) => {
  // This browser never says that it is done.
  await page.addInitScript(() => {
    const listen = MediaRecorder.prototype.addEventListener;
    MediaRecorder.prototype.addEventListener = function (this: MediaRecorder, type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) {
      if (type !== 'stop') listen.call(this, type, listener, options);
    } as typeof listen;
  });
  await page.goto('demo');
  const recorder = page.getByRole('region', { name: 'Recorder' });
  await recorder.getByRole('button', { name: 'Record' }).click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on');
  await captureFor(page, 500);
  await recorder.getByRole('button', { name: 'Stop' }).click();
  await expect(recorder.getByRole('status')).toHaveText('Microphone on, finishing');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  // At once, and not only when Recstead gives up on the browser.
  await expect(recorder.getByRole('status')).toHaveText('Microphone off', { timeout: 3_000 });
  await assertReleased(page);
});

test('the recorder stands in the page before its script is there, and works from then on', async ({ page }) => {
  let deliver = () => {};
  const held = new Promise<void>(done => { deliver = done; });
  await page.route(/\/mount\.[^/]+\.js$/, async route => { await held; await route.continue(); });
  const asked = page.waitForRequest(/\/mount\.[^/]+\.js$/);
  // Firefox counts the page as loaded only with that script.
  await page.goto('', { waitUntil: 'commit' });
  await asked;
  const face = page.locator('.instrument');
  await expect(face).toContainText('Microphone off00:00.0Record');
  await expect(face).toHaveAttribute('inert');
  const place = await face.getByText('Record', { exact: true }).boundingBox();
  deliver();
  await expect(face).not.toHaveAttribute('inert');
  expect(await face.getByRole('button', { name: 'Record' }).boundingBox()).toEqual(place);
  await face.getByRole('button', { name: 'Record' }).click();
  await expect(face.getByRole('status')).toHaveText('Microphone on');
});

test('while only the script of the recorder is missing, the page says that it is still loading', async ({ page }) => {
  let deliver = () => {};
  const held = new Promise<void>(done => { deliver = done; });
  await page.route(/\/mount\.[^/]+\.js$/, async route => { await held; await route.continue(); });
  await page.goto('', { waitUntil: 'commit' });
  const again = page.getByRole('link', { name: 'reload the page' });
  await expect(page.locator('html')).toHaveClass(/ready/);
  await expect(again).toBeHidden();
  await expect(again).toBeInViewport({ timeout: 8_000 });
  await expect(page.locator('.instrument')).toHaveAttribute('inert');
  // The rest works meanwhile.
  await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
  await expect(page.getByText('Menu', { exact: true })).toBeHidden();
  deliver();
  await expect(page.locator('.instrument')).not.toHaveAttribute('inert');
  await expect(again).toBeHidden();
});

test('the offer to reload loads the page again, although the rest of the site works', async ({ page }) => {
  let asked = 0;
  // The first request for the recorder is never answered.
  await page.route(/\/mount\.[^/]+\.js$/, async route => { if (asked++ > 0) await route.continue(); });
  await page.goto('', { waitUntil: 'commit' });
  const again = page.getByRole('link', { name: 'reload the page' });
  await expect(again).toBeInViewport({ timeout: 8_000 });
  await expect(page.locator('html')).toHaveClass(/ready/);
  await again.click();
  await expect(page.locator('.instrument')).not.toHaveAttribute('inert');
  await expect(again).toBeHidden();
  await page.getByRole('button', { name: 'Record' }).click();
  await expect(page.locator('.instrument').getByRole('status')).toHaveText('Microphone on');
});

test('when the scripts arrive, the keyboard goes from the plain menu to the real one', async ({ page, browserName }) => {
  let deliver = () => {};
  const held = new Promise<void>(done => { deliver = done; });
  await page.route('**/*.js', async route => { await held; await route.continue(); });
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto('guide/start', { waitUntil: 'commit' });
  const menu = page.locator('.plain-menu');
  await expect(menu).toBeVisible({ timeout: 8_000 });
  await page.locator('.VPNavBarTitle a').focus();
  await page.keyboard.press(tabKey(browserName));
  await page.keyboard.press('Enter');
  await page.keyboard.press(tabKey(browserName));
  await expect(menu.getByRole('link').first()).toBeFocused();
  deliver();
  await expect(page.locator('html')).toHaveClass(/ready/);
  await expect(menu).toBeHidden();
  await expect(page.locator('.VPNavBarHamburger')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.VPNavScreen')).toBeVisible();
});

test('if the scripts of the site do not arrive, a menu and a way to try again appear', async ({ page, browserName }) => {
  await page.route('**/*.js', route => route.abort());
  // A tablet has no room for the search next to all links of the menu, from the start.
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('');
  await expect(page.locator('.VPNavBarMenu').getByRole('link', { name: 'Demo' })).toBeVisible();
  expect(await page.locator('.VPNavBarSearch').isVisible()).toBe(false);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('');
  const again = page.getByRole('link', { name: 'reload the page' });
  const menu = page.getByText('Menu', { exact: true });
  await expect(page.locator('.instrument')).toBeVisible();
  await expect(again).toBeHidden();
  await expect(menu).toBeHidden();
  await expect(again).toBeVisible({ timeout: 8_000 });
  await expect(page.locator('.VPNavBarHamburger')).toBeHidden();
  // The line leaves the last links of the page free.
  for (const link of await page.locator('.site-footer').getByRole('link').all()) await link.click({ trial: true });
  // The menu comes after the name of the site, and its links after that.
  await page.locator('.VPNavBarTitle a').focus();
  await page.keyboard.press(tabKey(browserName));
  await expect(menu).toBeFocused();
  await page.keyboard.press('Enter');
  for (const item of await page.locator('.plain-menu').getByRole('link').all()) {
    await page.keyboard.press(tabKey(browserName));
    await expect(item).toBeFocused();
  }
  await menu.press('Enter');
  await menu.click();
  await page.locator('.plain-menu').getByRole('link', { name: 'Demo' }).click();
  await expect(page.locator('main h1')).toContainText('Demo');
  await expect(again).toBeInViewport({ timeout: 8_000 });
  const place = await page.locator('.recorder-host').boundingBox();
  // Nothing new lies on the links that a tablet shows.
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(menu).toBeHidden();
  for (const link of await page.locator('.VPNavBarMenu').getByRole('link').all()) await link.click({ trial: true });
  await page.setViewportSize({ width: 320, height: 720 });
  // Chromium names each script that did not arrive.
  expect(problems.filter(problem => !problem.startsWith('Failed to load resource'))).toEqual([]);
  problems.length = 0;
  await page.unroute('**/*.js');
  await again.click();
  await expect(page.locator('.instrument')).not.toHaveAttribute('inert');
  await expect(page).toHaveURL(/\/demo\?reload$/);
  await expect(again).toBeHidden();
  // The message takes no room of its own.
  expect(await page.locator('.recorder-host').boundingBox()).toEqual(place);
  await expect(menu).toBeHidden();
  await expect(page.locator('.VPNavBarHamburger')).toBeVisible();
});

test('on paper a page is its text and its code, in dark letters', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('guide/start');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: 'dark', media: 'print' });
  for (const part of ['.VPNavBarSearch', '.VPNavBarMenu', '.VPLocalNav', '.VPSidebar', '.VPDocFooter', '.site-footer', 'button.copy']) await expect(page.locator(part).first(), part).toBeHidden();
  await expect(page.locator('main h1')).toBeVisible();
  /** The brightest of the three colours, from 0 to 255. */
  const brightness = (part: string) => page.locator(part).evaluateAll(elements => Math.max(...elements.flatMap(element => (/\d+, \d+, \d+/.exec(getComputedStyle(element).color)?.[0] ?? '255').split(', ').map(Number))));
  expect(await brightness('main :is(h1, h2, p)')).toBeLessThan(100);
  // The colours of code are for white paper: nothing in it is brighter than its green and its blue.
  expect(await brightness('main pre code')).toBeLessThan(100);
  expect(await page.locator('main pre .line span').evaluateAll(words => words.filter(word => { const parts = (/\d+, \d+, \d+/.exec(getComputedStyle(word).color)?.[0] ?? '').split(', ').map(Number); return parts.every(part => part > 150); }).length)).toBe(0);
});

test('every page fits a 320px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const addresses = (await (await page.request.get('sitemap.xml')).text()).matchAll(/<loc>https:\/\/[^/]+\/recstead\/([^<]*)<\/loc>/g);
  let pages = 0;
  for (const [, path = ''] of addresses) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
    pages++;
  }
  expect(pages).toBeGreaterThan(8);
});

// The pages name the Google Chrome in which their tables were measured. In these tests Chromium stands in for it, so
// that a change in the engine is noticed.
test('the duration page describes this engine, and its player fix works', async ({ page, browser, browserName }) => {
  await page.goto('problems/no-duration');
  const engine = ENGINE[browserName] ?? '';
  await expect(page.getByText(`${engine} ${browser.version().split('.').slice(0, browserName === 'webkit' ? 2 : 1).join('.')}`).first()).toBeVisible();
  for (const row of await rows(page, engine)) {
    const container = /^(\w+)/.exec(row.Format ?? '')?.[1] ?? '';
    for (const [column, timeslice] of [['start()', undefined], ['start(1000)', 1000], ['requestData()', undefined]] as const) {
      const { type, bytes } = await recordNatively(page, row.Format?.includes('default') ? undefined : TYPES[container], timeslice, { video: row.Format?.includes('video'), request: column === 'requestData()' });
      expect(type.replace('video/', 'audio/')).toContain(TYPES[container]);
      const claim = `${engine}, ${row.Format}, ${column}`;
      expect(['Correct', 'Infinity', '0.001 seconds'], claim).toContain(row[column]);
      // Whether WebM shows its length in Chromium depends on the file alone. The other engines measure some recordings themselves.
      if (container === 'WebM') {
        if (row[column] === 'Correct') expect(statedLength(bytes), claim).toBeGreaterThan(1_000);
        else expect(statedLength(bytes), claim).toBe(row[column] === 'Infinity' ? 0 : 1);
      }
      if (container !== 'WebM' || browserName === 'chromium') {
        const { durationSeconds } = await playback(page, 'Measured');
        if (row[column] === 'Correct') expect(Math.abs(durationSeconds - await decodedSeconds(page, 'Measured')), claim).toBeLessThan(0.2);
        else expect(durationSeconds, claim).toBe(row[column] === 'Infinity' ? -1 : 0.001);
      }
    }
  }

  // What such a millisecond does in a player, with recordings of 4.3 seconds. WebKit finds out the real length.
  await serveRecordings(page);
  const jumps = await page.evaluate(() => Promise.all(['sound', 'video'].map(async kind => {
    const player = document.createElement(kind === 'sound' ? 'audio' : 'video');
    player.src = URL.createObjectURL(await (await fetch(`/recordings/chromium-${kind}.request-data.webm`)).blob());
    await new Promise(done => { player.onloadeddata = done; });
    const first = player.duration;
    await new Promise(done => { setTimeout(done, 1_000); });
    player.currentTime = 3;
    await new Promise(done => { player.onseeked = done; });
    return { first, later: player.duration, reached: player.currentTime };
  })));
  for (const { first, later, reached } of jumps) {
    if (browserName === 'webkit') { expect(reached).toBe(3); continue; }
    expect(first).toBe(0.001);
    for (const seconds of [later, reached]) expect(seconds).toBeLessThanOrEqual(browserName === 'chromium' ? 2.5 : 0.001);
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

test('Firefox starts a short recording late if its length is a little too long, as the page about fix-webm-duration says', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit does not play such a file at all, which is what the page is about.');
  await page.goto('compare/fix-webm-duration');
  const [, claim = ''] = /then waits for (\d+) seconds/.exec(await page.locator('main').innerText()) ?? [];
  expect(Number(claim)).toBeGreaterThan(0);
  await serveRecordings(page);
  const starts = (preload?: 'auto') => page.evaluate(async preload => {
    const player = Object.assign(document.createElement('video'), { muted: true, controls: true }, preload && { preload });
    player.src = URL.createObjectURL(await (await fetch('/recordings/chromium-video.fix-webm-duration.webm')).blob());
    document.body.append(player);
    await new Promise(done => { player.onloadeddata = done; });
    await new Promise(done => { setTimeout(done, 1_000); });
    const pressed = performance.now();
    void player.play().catch(() => {});
    while (player.currentTime < 0.05 && performance.now() - pressed < 30_000) await new Promise(done => { setTimeout(done, 20); });
    return (performance.now() - pressed) / 1_000;
  }, preload);
  const [ordinary, eager] = await Promise.all([starts(), starts('auto')]);
  if (browserName === 'firefox') expect(Math.abs(ordinary - Number(claim))).toBeLessThan(2);
  else expect(ordinary).toBeLessThan(5);
  expect(eager).toBeLessThan(5);
});

test('the Firefox page describes what this engine does with recordings from Firefox', async ({ page, browserName }) => {
  await page.goto('problems/firefox-webm');
  const message = codeBlocks(await readFile('site/problems/firefox-webm.md', 'utf8')).find(({ language }) => language === 'text')?.code ?? '';
  expect(message).not.toBe('');
  const files = ['firefox-sound.webm', 'firefox-video.webm'];
  const ways = await table(page, 0);
  const [ordinary, auto, none, late] = await Promise.all([
    playTwice(page, files), playTwice(page, files, 'auto'), playTwice(page, files, 'none'), browserName === 'chromium' ? playTwice(page, files, 'auto', 20) : [],
  ]);
  if (browserName === 'chromium') {
    // The table names three ways to load a recording. With the second one, the player gives up what it has loaded after a while.
    expect(ways.map(row => /auto|none/.exec(row['In your page'] ?? '')?.[0])).toEqual([undefined, 'auto', 'none']);
    expect(ways.map(row => row['In Chrome'])).toEqual(['It does not play', 'It plays once, if people press play soon, within about 15 seconds', 'It plays once']);
    for (const { first } of [...ordinary, ...late]) expect(first).toMatchObject({ complete: false, promise: 'resolved', error: message });
    const [, reason = ''] = /rejects with "([^"]+)"/.exec(await page.locator('main').innerText()) ?? [];
    expect(reason).not.toBe('');
    for (const [plays, promise] of [[auto, expect.stringContaining(reason)], [none, 'pending']] as const) for (const { first, second } of plays) {
      expect(first).toMatchObject({ complete: true, toldTheEnd: true });
      expect(second).toMatchObject({ complete: false, promise, error: message });
    }
    // Where it plays, a jump stops the sound recording. In the video, Chrome finds its way with the pictures.
    expect(await page.evaluate(async file => {
      const player = Object.assign(new Audio(URL.createObjectURL(await (await fetch(`/recordings/${file}`)).blob())), { muted: true });
      await player.play();
      await new Promise<void>(done => { player.ontimeupdate = () => { if (player.currentTime > 0.5) done(); }; });
      return new Promise<string>(done => {
        player.onerror = () => { done(player.error?.message ?? ''); };
        player.onseeked = () => { done('It jumped'); };
        player.currentTime = 3;
      });
    }, 'firefox-sound.webm')).toBe(message);
  } else if (browserName === 'webkit') {
    // Whether play() then plays anything depends on when WebKit corrects the length, so only the cause can be tested.
    // It is the same with "ended", which was missing in 8 of 8 tries on a quiet machine and in 4 of 8 on a busy one.
    expect(await firstLengths(page, files)).toEqual([0, 0]);
    expect(ordinary[0]?.first).toMatchObject({ complete: true });
  } else for (const { first, second } of [...ordinary, ...auto, ...none]) expect([first, second]).toMatchObject([{ complete: true, toldTheEnd: true }, { complete: true, toldTheEnd: true }]);
});

test('the formats page says what this engine does with a recording from another one', async ({ page, browserName }) => {
  await page.goto('problems/recording-formats');
  const files: Record<string, string> = { 'WebM from Chromium': 'chromium-sound.webm', 'Ogg from Firefox': 'firefox-sound.ogg', 'MP4 from WebKit': 'webkit-sound.m4a',
    'MP4 from Chrome': 'chrome-sound.m4a', 'WebM from Firefox': 'firefox-sound.webm' };
  const claims = await table(page, 1);
  expect(claims.map(row => row.Recording)).toEqual(Object.keys(files));
  const plays = await playTwice(page, Object.values(files));
  const lengths = await firstLengths(page, Object.values(files));
  const verdicts = plays.map(({ first, second }, index) => {
    const length = lengths[index] ?? NaN;
    if (!first.complete || !second.complete) return first.complete ? 'Only once' : 'No';
    // A missing length is what the text below the table is about.
    return length === 0 ? 'Not reliably' : Number.isFinite(length) && Math.abs(length - 4.3) > 0.3 ? 'Yes, but shows a wrong length' : 'Yes';
  });
  const column = { chromium: 'Chrome', firefox: 'Firefox', webkit: 'WebKit' }[browserName] ?? '';
  expect(claims.map(row => [row.Recording, row[column]?.split('.')[0]])).toEqual(Object.keys(files).map((recording, index) => [recording, verdicts[index]]));
});

test("the WAV page's own code converts what this engine records", async ({ page }) => {
  await page.goto('recipes/wav');
  await recordNatively(page, undefined, 1000);
  const own = codeBlocks(await readFile('site/recipes/wav.md', 'utf8')).find(({ code }) => code.startsWith('async function toWav'));
  if (!own) throw new Error('The page has no toWav function.');
  const { code } = await transform(own.code, { loader: 'ts' });
  const wav = await page.evaluate(async code => {
    const toWav = new Function(`${code}; return toWav;`)() as (recording: Blob, sampleRate: number) => Promise<Blob>;
    const file = await toWav(await (await fetch((document.getElementById('measured') as HTMLAudioElement).src)).blob(), 16_000);
    const data = new DataView(await file.arrayBuffer());
    const samples = Array.from({ length: data.getUint32(40, true) / 2 }, (_, index) => data.getInt16(44 + index * 2, true));
    return { type: file.type, rate: data.getUint32(24, true), size: data.byteLength - 44 - samples.length * 2, seconds: samples.length / 16_000, loudest: Math.max(...samples) };
  }, code);
  expect(wav).toMatchObject({ type: 'audio/wav', rate: 16_000, size: 0 });
  expect(Math.abs(wav.seconds - await decodedSeconds(page, 'Measured'))).toBeLessThan(0.05);
  expect(wav.loudest).toBeGreaterThan(300);
});

test('the file tool repairs and converts recordings, and says when it cannot', async ({ page }) => {
  await page.goto('problems/no-duration');
  const tool = page.getByRole('region', { name: 'Repair a recording here' });
  const choose = (recording: string) => tool.locator('input').setInputFiles(`tests/fixtures/recordings/${recording}`);
  /** The length that the player shows, and the file behind the link. */
  const result = async () => {
    const link = tool.getByRole('link');
    await expect(link).toBeVisible();
    await expect.poll(() => tool.getByLabel('The result').evaluate((player: HTMLVideoElement) => player.readyState)).toBeGreaterThan(0);
    return { ...await tool.getByLabel('The result').evaluate((player: HTMLVideoElement) => ({ seconds: player.duration, picture: player.videoWidth > 0 && player.clientHeight > 100 })),
      ...await link.evaluate(async link => ({ name: (link as HTMLAnchorElement).download, bytes: Array.from(new Uint8Array(await (await fetch((link as HTMLAnchorElement).href)).arrayBuffer())) })) };
  };
  await choose('chromium-sound.webm');
  await expect(tool.getByRole('status')).toHaveText('Repaired. The file now says how long it is.');
  const sound = await result();
  expect(sound).toMatchObject({ name: 'chromium-sound-fixed.webm', picture: false });
  expect(sound.seconds).toBeGreaterThan(4);
  expect(sound.seconds).toBeLessThan(5);
  expect(statedLength(Buffer.from(sound.bytes))).toBeGreaterThan(1_000);
  await choose('firefox-video.webm');
  await expect(tool.getByRole('link')).toHaveText('Download firefox-video-fixed.webm');
  expect(await result()).toMatchObject({ picture: true });
  await choose('webkit-sound.m4a');
  await expect(tool.getByRole('status')).toHaveText('The file is unchanged. It already says how long it is, or its length could not be found.');
  await expect(tool.getByRole('link')).toHaveCount(0);

  // The same tool on the page about a package that breaks files, with one of them.
  await page.getByRole('link', { name: 'fix-webm-duration', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('fix-webm-duration breaks playback in WebKit');
  await choose('chromium-video.fix-webm-duration.webm');
  await expect(tool.getByRole('status')).toHaveText('Repaired. The file now says how long it is.');
  expect(await result()).toMatchObject({ name: 'chromium-video.fix-webm-duration-fixed.webm', picture: true });
  await tool.getByLabel('The result').evaluate((player: HTMLVideoElement) => { player.muted = true; return player.play(); });
  await expect.poll(() => tool.getByLabel('The result').evaluate((player: HTMLVideoElement) => player.currentTime)).toBeGreaterThan(1);

  await page.getByRole('link', { name: 'Record WAV', exact: true }).click();
  const converter = page.getByRole('region', { name: 'Convert a recording here' });
  const convert = async () => {
    const link = converter.getByRole('link');
    await expect(link).toHaveText('Download firefox-sound.wav');
    const wav = Buffer.from(await link.evaluate(async link => Array.from(new Uint8Array(await (await fetch((link as HTMLAnchorElement).href)).arrayBuffer()))));
    return { magic: wav.toString('latin1', 0, 4), rate: wav.readUInt32LE(24), seconds: Math.round(wav.readUInt32LE(40) / 2 / wav.readUInt32LE(24)) };
  };
  await converter.locator('input').setInputFiles('tests/fixtures/recordings/firefox-sound.ogg');
  await expect(converter.getByRole('status')).toHaveText(/^Converted to WAV, 1\d\d KB\.$/);
  expect(await convert()).toEqual({ magic: 'RIFF', rate: 16_000, seconds: 4 });
  await converter.getByLabel('Samples a second').selectOption('8,000');
  await expect(converter.getByRole('status')).toHaveText(/^Converted to WAV, \d\d KB\.$/);
  expect(await convert()).toEqual({ magic: 'RIFF', rate: 8_000, seconds: 4 });
  await converter.locator('input').setInputFiles({ name: 'text.txt', mimeType: 'text/plain', buffer: Buffer.from('No sound') });
  await expect(converter.getByRole('status')).toHaveText('This browser finds no sound that it can decode in this file.');
  await expect(converter.getByRole('link')).toHaveCount(0);
  expect(await page.evaluate(() => window.captureTest.urls.size)).toBe(0);
});

test('the formats page describes this engine', async ({ page, browser, browserName }) => {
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
    expect(supported ? 'Yes' : 'No', `${engine} records ${container}`).toBe(row?.[container]?.split('.')[0]);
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

test('the page about a missing mediaDevices is right about this engine and about Node.js', async ({ page, playwright, browserName }, testInfo) => {
  await page.goto('problems/no-media-devices');
  const messages = await table(page, 0);
  const message = messages.find(({ Where }) => Where?.includes(ENGINE[browserName] ?? ''))?.Message;
  const file = testInfo.outputPath('page.html');
  await writeFile(file, '<!doctype html>');
  const addresses: Record<string, string> = { 'A file on your disk': pathToFileURL(file).href, 'An HTTPS page in a frame of an HTTP page': 'http://outer.example/' };
  const { code } = await transform((await block('problems/no-media-devices', 'canRecord = ')).replace('export ', ''), { loader: 'ts' });
  await withBrowser(playwright[browserName], 'allows', { 'http://outer.example/': { body: '<iframe src="https://inner.example/" allow="microphone"></iframe>' } }, async tab => {
    for (const { 'The page': where = '', 'navigator.mediaDevices': claim } of await table(page, 1)) {
      await tab.goto(addresses[where] ?? where);
      const found = await tab.frames().at(-1)?.evaluate(async code => {
        const canRecord = (new Function(`${code}; return canRecord;`) as () => () => boolean)()();
        const answer = await (async () => navigator.mediaDevices.getUserMedia({ audio: true }))().then(() => '', (error: Error) => error.message);
        return { devices: typeof navigator.mediaDevices, secure: isSecureContext, canRecord, recorder: typeof MediaRecorder, message: isSecureContext ? '' : answer };
      }, code);
      const secure = claim === 'Available';
      expect(found, where).toEqual({ devices: secure ? 'object' : 'undefined', secure, canRecord: secure, recorder: 'function', message: secure ? '' : message });
    }
  });
  const server = (code: string) => spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  expect(server('navigator.mediaDevices.getUserMedia({ audio: true })').stderr).toContain(`TypeError: ${messages.find(({ Where }) => Where?.includes('Node.js'))?.Message}\n`);
  expect(server(`${code}; process.stdout.write(String(canRecord()))`).stdout).toBe('false');
});

test('the permission page is right about who can refuse the microphone in this engine', async ({ page, playwright, browserName }) => {
  const path = 'problems/permission-errors';
  await page.goto(path);
  const chromium = browserName === 'chromium';
  const text = await page.locator('main').innerText();
  const names = (await table(page, 0)).map(({ Name }) => Name);
  const [refused = ''] = (await table(page, 1)).map(row => row['Message in Chromium']);
  const [forbidding, allowing] = await Promise.all(['microphone=()', 'microphone=(self)'].map(async value => {
    const [name = '', header = ''] = (await block(path, value)).split(': ');
    return { headers: { [name]: header } };
  }));
  const frame = await block(path, '<iframe');
  const inner = /src="([^"]+)"/.exec(frame)?.[1] ?? '';
  const [, naming = ''] = /`(microphone=\(self "[^`]+)`/.exec(await readFile(`site/${path}.md`, 'utf8')) ?? [];
  const site: Site = {
    'https://forbidden.example/': forbidding ?? {}, 'https://allowed.example/': allowing ?? {},
    'https://frame.example/': { body: frame }, 'https://careless.example/': { body: frame.replace(' allow="microphone"', '') },
    'https://sandbox.example/': { body: frame.replace(' ', ' sandbox="allow-scripts" ') }, 'https://open-sandbox.example/': { body: frame.replace(' ', ' sandbox="allow-scripts allow-same-origin" ') },
    'https://nested.example/': { body: frame.replace(inner, 'https://careless.example/') },
    'https://strict.example/': { ...allowing, body: frame }, 'https://naming.example/': { headers: { 'Permissions-Policy': naming }, body: frame },
  };

  await withBrowser(playwright[browserName], 'refuses', site, async tab => {
    await tab.goto('https://page.example/');
    const { name, message } = await request(tab);
    expect(name).toBe('NotAllowedError');
    if (chromium) expect(message).toBe(refused);
    else for (const part of message.replace(/\.$/, '').split(', ')) expect(text).toContain(part);
  });

  await withBrowser(playwright[browserName], 'allows', site, async tab => {
    const said: string[] = [];
    tab.on('console', message => said.push(message.text()));
    const open = async (address: string, constraints?: MediaStreamConstraints) => {
      await tab.goto(address);
      const innermost = tab.frames().at(-1);
      if (!innermost) throw new Error('No frame');
      return request(innermost, constraints);
    };
    expect((await open('https://page.example/')).name).toBe('granted');
    const forbidden = await open('https://forbidden.example/');
    expect(forbidden).toMatchObject(chromium ? { name: 'NotAllowedError', message: refused } : { name: 'granted' });
    expect(said).toEqual(chromium ? [await block(path, 'policy violation')] : []);
    expect((await open('https://allowed.example/')).name).toBe('granted');
    expect((await open('https://frame.example/')).name).toBe('granted');
    expect((await open('https://careless.example/')).name).toBe('NotAllowedError');
    expect((await open('https://nested.example/')).name).toBe('NotAllowedError');
    expect((await open('https://sandbox.example/')).name).toBe(chromium ? 'SecurityError' : 'NotAllowedError');
    expect((await open('https://open-sandbox.example/')).name).toBe('granted');
    expect((await open('https://strict.example/')).name).toBe(chromium ? 'NotAllowedError' : 'granted');
    expect((await open('https://naming.example/')).name).toBe('granted');
    expect((await open('https://page.example/', {})).name).toBe('TypeError');
    expect((await open('https://page.example/', { audio: { deviceId: { exact: 'none' } } })).name).toBe('OverconstrainedError');
  });

  await withBrowser(playwright[browserName], 'has not been asked', site, async tab => {
    const state = async (address: string) => {
      await tab.goto(address);
      return tab.frames().at(-1)?.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' })).state);
    };
    expect(await state('https://page.example/')).toBe('prompt');
    expect(await state('https://frame.example/')).toBe('prompt');
    expect(await state('https://careless.example/')).toBe('denied');
    expect(await state('https://forbidden.example/')).toBe(chromium ? 'denied' : 'prompt');
  });

  // The example has a sentence of its own for every error that a user can do something about.
  const { code } = await transform((await block(path, 'function explain')).replace('export ', ''), { loader: 'ts' });
  const explain = (new Function(`${code}; return explain;`) as () => (error: unknown) => string)();
  const sentences = names.map((name = '') => explain(new DOMException('', name)));
  expect(sentences.filter(sentence => sentence === explain(null))).toHaveLength(1);
  expect(new Set(sentences).size).toBe(5);
});
