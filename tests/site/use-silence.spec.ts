import { expect, test as base } from '@playwright/test';
import { assertReleased, lacksNativeRecorder, observeCapture, playback, webAudioStarts } from '../browser/capture.js';

// The hook in browsers, which bring their own sound, recorder and timers. tests/silence.test.mjs has every case of its rule.

/** The preview of the hook, with a microphone whose volume the test controls. */
interface Room {
  record: (volume?: number) => Promise<void>;
  /**
   * Hears volumes for some seconds each. The last one stays. Returns how many seconds after that one began the recording
   * ended, or null if it still went on after a few. All of this is time of the sound, because a busy machine can be late.
   */
  hear: (...sounds: [volume: number, seconds?: number][]) => Promise<number | null>;
}
/** The room itself. No microphone is entirely silent. */
const QUIET = 0.0015;
const test = base.extend<{ room: Room }>({
  room: async ({ page, browserName }, use) => {
    test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
    await observeCapture(page, true);
    await page.goto('preview/?component=use-silence');
    test.skip(!(await webAudioStarts(page)), 'This host has no sound output, so nothing can listen while it records.');
    const record = page.getByRole('button', { name: 'Record', exact: true });
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    await use({
      record: async (volume = QUIET) => {
        await page.evaluate(value => { window.captureTest.volume(value); }, volume);
        await record.click();
        await expect(stop).toBeVisible();
      },
      hear: async (...sounds) => {
        const last = await page.evaluate(sounds => window.captureTest.play(...sounds), sounds);
        // The clock of the sound stops with the microphone.
        const since = async () => (await page.evaluate(() => window.captureTest.audioSeconds()) ?? NaN) - last;
        await expect.poll(async () => await since() > 4 || await record.isVisible(), { timeout: 30_000, intervals: [100] }).toBe(true);
        return await record.isVisible() ? since() : null;
      },
    });
    if (await stop.isVisible()) await stop.click();
    await expect(record).toBeVisible();
    await assertReleased(page);
  },
});
/** Two seconds of silence, and a moment until the hook has noticed that it is quiet. */
const expectEnding = (seconds: number | null) => { expect(seconds).toBeGreaterThan(2); expect(seconds).toBeLessThan(3); };

test('a recording waits for the first words, and ends two seconds after the last one', async ({ page, room: { record, hear } }) => {
  await record();
  expectEnding(await hear([QUIET, 2.6], [0.3, 0.4], [QUIET, 0.6], [0.3, 0.4], [QUIET, 0.6], [0.3, 0.4], [QUIET]));
  expect((await playback(page, 'Your recording')).durationSeconds).toBeGreaterThan(6);
});

test('a voice that the browser turns down after the first words is not cut off', async ({ room: { record, hear } }) => {
  await record();
  expectEnding(await hear([QUIET, 0.4], [0.5, 1], [0.1, 0.5], [QUIET, 0.5], [0.1, 0.5], [QUIET, 0.5], [0.1, 0.5], [QUIET, 0.5], [0.1, 0.5], [QUIET]));
});

test('a click and a noise that the browser removes do not end it', async ({ room: { record, hear } }) => {
  // The noise is there from the start.
  await record(0.05);
  expect(await hear([0.05, 0.8], [QUIET, 0.6], [0.5, 0.02], [QUIET])).toBeNull();
});
