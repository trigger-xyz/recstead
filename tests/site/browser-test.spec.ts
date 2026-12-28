import { expect, test, type Page } from '@playwright/test';
import type { Finding } from '../../site/.vitepress/theme/browser-test.js';
import { assertLateGrantReleased, assertReleased, lacksNativeRecorder, observeCapture, usesGeneratedSource, webAudioStarts } from '../browser/capture.js';

// The page where people test their own browser. scripts/check-devices.mjs uses the same page in Safari and on phones.

const MICROPHONE = 'Test with the microphone';
const TONE = 'Without it, with a tone';
const tool = (page: Page) => page.getByRole('region', { name: 'Test this browser' });

async function open(page: Page): Promise<void> {
  await page.goto('problems/browser-test');
  await page.waitForFunction(() => '__vue_app__' in (document.querySelector('#app') ?? {}));
}

async function finished(page: Page): Promise<Record<string, Finding>> {
  await expect(tool(page).getByRole('status')).toHaveText('Finished.', { timeout: 45_000 });
  const findings = JSON.parse(await tool(page).getAttribute('data-findings') ?? '[]') as Finding[];
  await expect(tool(page).getByRole('row')).toHaveCount(findings.length);
  return Object.fromEntries(findings.map(finding => [finding.id, finding]));
}

async function press(page: Page, name: string): Promise<Record<string, Finding>> {
  await tool(page).getByRole('button', { name }).click();
  return finished(page);
}

/** What each row says, without its words. */
const answers = (findings: Record<string, Finding>) => Object.fromEntries(Object.entries(findings).map(([id, { ok }]) => [id, ok]));

test('the test page reports what this engine records, and what Recstead makes of it', async ({ page, browserName }) => {
  await open(page);
  if (lacksNativeRecorder(browserName)) {
    expect(await press(page, TONE)).toEqual({ page: { id: 'page', title: 'The page has what recording needs', ok: false, detail: expect.stringContaining('MediaRecorder') } });
    return;
  }
  test.skip(!await webAudioStarts(page), 'This browser cannot start Web Audio on this host.');
  const findings = await press(page, TONE);
  // Chromium does not write the length into a recording that it gives away in pieces.
  expect(answers(findings), JSON.stringify(findings, null, 2)).toEqual({ page: true, formats: null, native: true, 'native-player': browserName !== 'chromium', recording: true, level: true, released: true, player: true, wav: true });
  const [formats, type, extension] = { chromium: ['WebM, MP4', 'audio/webm', 'webm'], firefox: ['WebM, Ogg', 'audio/ogg', 'ogg'], webkit: ['WebM, MP4', 'audio/mp4', 'm4a'] }[browserName];
  expect(findings.formats?.detail).toBe(formats);
  expect(findings.native?.detail).toMatch(new RegExp(`^${type}.*, [2-9] pieces, 2\\.\\d s( of \\d+\\.\\d s)?, \\d+ kbit/s$`));
  expect(findings.recording?.detail).toMatch(new RegExp(`^recording\\.${extension}, 2\\.\\d s( of \\d+\\.\\d s)?, \\d+ kbit/s when asked for 32$`));
  expect(findings.released?.title).toBe('It lets go of the sound');
  await expect(tool(page).locator('audio')).toHaveCount(0);
  await expect(page.locator('body > audio')).toHaveCount(0);
});

test('the test page gives the visitor the recording to listen to', async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await observeCapture(page, usesGeneratedSource(browserName));
  await open(page);
  test.skip(!await webAudioStarts(page), 'This browser cannot start Web Audio on this host.');
  await tool(page).getByRole('button', { name: MICROPHONE }).click();
  // A row is there while it is being tried.
  await expect(tool(page).getByRole('row', { name: "The browser's own recorder" })).toContainText('…');
  const findings = await finished(page);
  expect(answers(findings), JSON.stringify(findings, null, 2)).toMatchObject({ native: true, recording: true, released: true, player: true, wav: true });
  expect(findings.released?.title).toBe('The microphone goes off');
  await assertReleased(page);
  const player = tool(page).getByLabel('The recording that Recstead made');
  await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.duration)).toBeGreaterThan(1.5);
});

test('the test page notices faults, and always finishes', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The faults are made by the test, so one engine is enough.');
  await open(page);
  await page.evaluate(() => {
    // The first press on play works, and the second one does nothing.
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () { return this.ended ? Promise.reject(new DOMException('Interrupted', 'AbortError')) : play.call(this); };
    // The browser cannot decode what it has recorded.
    OfflineAudioContext.prototype.decodeAudioData = () => Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError'));
    // The copy of the sound stays on.
    const { clone } = MediaStreamTrack.prototype;
    MediaStreamTrack.prototype.clone = function () { return Object.assign(clone.call(this), { stop: () => {} }); };
  });
  const findings = await press(page, TONE);
  expect(answers(findings), JSON.stringify(findings, null, 2)).toEqual({ page: true, formats: null, native: false, 'native-player': false, recording: false, level: true, released: false, player: false, wav: false });
  expect(findings.native?.detail).toMatch(/^audio\/webm\S*, [2-9] pieces, \d+ KB that this browser cannot decode$/);
  expect(findings.player?.detail).toMatch(/^2\.\d s, played, then did not play$/);
  expect(findings.released?.detail).toBe('1 of 3 are still on');
});

// Much more than a busy computer can add.
for (const [words, seconds] of [['too much', 3], ['too little', -2]] as const) {
  test(`the test page notices ${words} sound`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The fault is made by the test, so one engine is enough.');
    await open(page);
    await page.evaluate(seconds => {
      const { decodeAudioData } = OfflineAudioContext.prototype;
      OfflineAudioContext.prototype.decodeAudioData = async function (data) {
        const { length, sampleRate } = await decodeAudioData.call(this, data);
        const other = new AudioBuffer({ length: length + seconds * sampleRate, sampleRate });
        other.getChannelData(0).fill(0.5);
        return other;
      };
    }, seconds);
    const findings = await press(page, TONE);
    expect(answers(findings), JSON.stringify(findings, null, 2)).toMatchObject({ native: false, recording: false, released: true, player: true, wav: false });
    expect(findings.native?.detail).toMatch(seconds > 0 ? /, [5-9]\.\d s of \d+\.\d s, / : /, [01]\.\d s of \d+\.\d s, /);
  });
}

test('a page that hears late that a recording has begun does not blame the browser', async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await open(page);
  test.skip(!await webAudioStarts(page), 'This browser cannot start Web Audio on this host.');
  await page.evaluate(() => {
    const busy = () => { for (const end = performance.now() + 900; performance.now() < end;); };
    const { start, resume } = MediaRecorder.prototype;
    MediaRecorder.prototype.start = function (timeslice) { start.call(this, timeslice); busy(); };
    MediaRecorder.prototype.resume = function () { resume.call(this); busy(); };
  });
  const findings = await press(page, TONE);
  expect(answers(findings), JSON.stringify(findings, null, 2)).toMatchObject({ native: true, recording: true, released: true, player: true, wav: true });
  // Firefox begins only when the page has time again.
  if (browserName !== 'firefox') expect(findings.native?.detail).toMatch(/, [3-9]\.\d s( of \d+\.\d s)?, /);
});

test('a browser that wants a press for each sound is not called broken', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The refusal is made by the test, so one engine is enough.');
  await open(page);
  await page.evaluate(() => { HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException('Press play', 'NotAllowedError')); });
  const { player } = await press(page, TONE);
  expect(player).toMatchObject({ ok: null, detail: expect.stringMatching(/^2\.\d s, but this browser wants you to press play yourself$/) });
});

test('the test page says why it cannot use the microphone, and can be tried again', async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await open(page);
  const contexts = await page.evaluateHandle(() => {
    MediaDevices.prototype.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    const opened: AudioContext[] = [];
    window.AudioContext = class extends AudioContext { constructor() { super(); opened.push(this); } };
    return opened;
  });
  for (let tries = 0; tries < 2; tries++) {
    const { native, ...rest } = await press(page, MICROPHONE);
    expect(native).toMatchObject({ ok: false, detail: 'NotAllowedError: Permission denied' });
    expect(Object.keys(rest)).toEqual(['page', 'formats']);
  }
  await expect.poll(() => contexts.evaluate(contexts => contexts.map(({ state }) => state))).toEqual(['closed', 'closed']);
});

test('a permission that comes after the test has ended opens nothing', async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await observeCapture(page, usesGeneratedSource(browserName));
  await page.clock.install();
  await open(page);
  const original = await page.evaluateHandle(() => MediaDevices.prototype.getUserMedia);
  await page.evaluate(() => { window.captureTest.mode = 'defer'; });
  const asked = (times: number) => expect.poll(() => page.evaluate(() => window.captureTest.requests)).toBe(times);

  await tool(page).getByRole('button', { name: MICROPHONE }).click();
  await asked(1);
  await page.clock.fastForward(61_000);
  expect((await finished(page)).native).toMatchObject({ ok: false, detail: 'No answer for a minute' });
  await page.evaluate(() => window.captureTest.grant());
  await assertLateGrantReleased(page);

  // The visitor leaves while the browser still asks.
  await tool(page).getByRole('button', { name: MICROPHONE }).click();
  await asked(2);
  await page.evaluate(() => { document.querySelector<HTMLAnchorElement>('.VPSidebar a[href$="/problems/no-duration"]')?.click(); });
  await expect(page).toHaveURL(/\/problems\/no-duration$/);
  await page.evaluate(() => window.captureTest.grant());
  await assertReleased(page);
  expect(await page.evaluate(() => window.captureTest.recorders.length)).toBe(0);
  expect(await original.evaluate(original => MediaDevices.prototype.getUserMedia === original)).toBe(true);
});

for (const [moment, recordings] of [["the browser's own recording", 1], ['the recording with Recstead', 2]] as const) {
  test(`leaving during ${moment} ends the test`, async ({ page, browserName }) => {
    test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
    await observeCapture(page, usesGeneratedSource(browserName));
    await open(page);
    const original = await page.evaluateHandle(() => MediaDevices.prototype.getUserMedia);
    await tool(page).getByRole('button', { name: MICROPHONE }).click();
    await expect.poll(() => page.evaluate(() => window.captureTest.recorders.filter(({ state }) => state === 'recording').length === 1 && window.captureTest.recorders.length), { timeout: 20_000 }).toBe(recordings);
    await page.evaluate(() => { document.querySelector<HTMLAnchorElement>('.VPSidebar a[href$="/problems/no-duration"]')?.click(); });
    await assertReleased(page);
    // Nothing goes on that nobody waits for any more.
    await page.waitForTimeout(500);
    await assertReleased(page);
    expect(await page.evaluate(() => [window.captureTest.requests, ...window.captureTest.recorders.map(({ state }) => state)])).toEqual([recordings, ...Array<string>(recordings).fill('inactive')]);
    await expect(page.locator('body > audio')).toHaveCount(0);
    expect(await original.evaluate(original => MediaDevices.prototype.getUserMedia === original)).toBe(true);
  });
}

test('the results can be copied into a report', async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await open(page);
  await page.evaluate(() => {
    MediaDevices.prototype.getUserMedia = () => Promise.reject(new DOMException('No microphone', 'NotFoundError'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => { document.body.dataset.copied = text; return Promise.resolve(); } } });
  });
  await press(page, MICROPHONE);
  await page.getByRole('button', { name: 'Copy the results' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  const report = await page.locator('body').getAttribute('data-copied') ?? '';
  const lines = report.split('\n');
  expect(lines[0]).toMatch(/^Recstead \d+\.\d+\.\d+\S*, with the microphone$/);
  expect(lines[1]).toBe(await page.evaluate(() => navigator.userAgent));
  expect(lines).toContain('- The page has what recording needs: Yes');
  expect(lines).toContain("- The browser's own recorder: No, NotFoundError: No microphone");

  // Where a page may not copy, the visitor can do it.
  await press(page, MICROPHONE);
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); });
  await page.getByRole('button', { name: 'Copy the results' }).click();
  expect(await page.getByLabel('The results as text').textContent()).toBe(report);
});
