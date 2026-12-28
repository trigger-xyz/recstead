import type { Locator, Page } from '@playwright/test';
import { assertLateGrantReleased, assertReleased, captureFor, lacksNativeRecorder, nativeDigest } from '../browser/capture.js';
import { clickAgain, deliverNothing, deliverTooMuch, edges, expect, expectRecording, intoDialog, layOut, received, show, tabKey, tapTwice, test, waitForData } from './application.js';

/** The parts of the component and of the conversation above it. */
function parts(page: Page | Locator, send = 'Send') {
  const group = page.getByRole('group', { name: 'Voice recorder' });
  const names = { Send: send };
  return {
    group,
    button: (name: 'Record' | 'Waiting for the microphone' | 'Stop recording' | 'Pause recording' | 'Resume recording' | 'Play' | 'Pause' | 'Send' | 'Discard recording') =>
      group.getByRole('button', { name: name === 'Send' ? names.Send : name, exact: true }),
    position: group.getByRole('slider', { name: 'Position' }),
    player: group.locator('audio'),
    status: group.getByRole('status'),
    alert: group.getByRole('alert'),
    sent: page.getByRole('list', { name: 'Sent messages' }).getByRole('listitem'),
  };
}

test.describe('voice recorder', () => {
  test.beforeEach(({ browserName }) => { test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.'); });

  async function record(page: Page, ms = 500, { button } = parts(page)): Promise<void> {
    await button('Record').click();
    await expect(button('Stop recording')).toBeVisible();
    await captureFor(page, ms);
  }
  /** Record and stop, so that the recording can be heard, sent or discarded. */
  async function review(page: Page, ms = 500, all = parts(page)): Promise<void> {
    await record(page, ms, all);
    await all.button('Stop recording').click();
    await expect(all.position).toBeVisible();
  }

  test('record, pause, listen and send, with the keyboard alone', async ({ page, app, browserName }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, alert, position, player, sent, group } = parts(page);
    const forward = () => page.keyboard.press(tabKey(browserName));
    const back = () => page.keyboard.press(`Shift+${tabKey(browserName)}`);
    const enter = () => page.keyboard.press('Enter');
    await expect(button('Record')).toBeVisible();
    await forward();
    await expect(button('Record')).toBeFocused();
    await enter();
    // One button leads through every step, so the keyboard never loses its place.
    await expect(button('Stop recording')).toBeFocused();
    await expect(status).toHaveText('Recording');
    await captureFor(page, 1_100);
    const time = group.getByText(/^\d:\d\d \/ 3:00$/);
    await expect(time).toHaveText(/^0:0[1-9]/);

    await forward();
    await expect(button('Pause recording')).toBeFocused();
    await enter();
    await expect(button('Resume recording')).toBeFocused();
    await expect(status).toHaveText('Paused. The microphone stays on.');
    await expect(status).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.captureTest.tracks.map(track => track.readyState))).toEqual(['live']);
    const paused = await time.textContent() ?? '';
    await page.waitForTimeout(1_100);
    await expect(time).toHaveText(paused);
    await enter();
    await expect(button('Pause recording')).toBeFocused();
    await expect(status).toHaveText('Recording');
    await captureFor(page, 400);

    await back();
    await enter();
    await expect(button('Play')).toBeFocused();
    await expect(status).toHaveText('Recording finished');
    await assertReleased(page);
    expect(app.calls).toHaveLength(0);

    await enter();
    await expect(button('Pause')).toBeFocused();
    await enter();
    await expect(button('Play')).toBeFocused();
    await position.fill('0.5');
    await expect.poll(() => player.evaluate(element => (element as HTMLAudioElement).currentTime)).toBeCloseTo(0.5, 1);
    await button('Play').focus();
    await enter();
    await expect(button('Pause')).toBeFocused();
    // To the end, where the slider is all the way to the right.
    await expect(button('Play')).toBeFocused();
    expect(await position.evaluate(element => { const { value, max } = element as HTMLInputElement; return Number(max) - Number(value); })).toBeLessThan(0.15);
    const seconds = await player.evaluate(element => (element as HTMLAudioElement).duration);
    expect(seconds).toBeGreaterThan(1.2);
    expect(Math.abs(Number(await position.getAttribute('max')) - seconds)).toBeLessThan(0.001);
    await expect(position).toHaveAttribute('aria-valuetext', /^0:0\d of 0:0\d$/);
    const heard = await player.evaluate(async element => [...new Uint8Array(await (await fetch((element as HTMLAudioElement).src)).arrayBuffer())]);

    await forward();
    await expect(position).toBeFocused();
    await forward();
    await expect(button('Discard recording')).toBeFocused();
    await forward();
    await expect(button('Send')).toBeFocused();
    await enter();
    await expect(status).toHaveText('Please wait');
    await enter();
    const call = await received(app, 1);
    expect(call.route).toBe('POST /api/messages');
    expect(call.type.split(';')[0]).toBe((await nativeDigest(page)).type);
    expect(call.body.equals(Buffer.from(heard))).toBe(true);
    await expect(sent).toHaveCount(0);
    call.answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(status).toHaveText('Done');
    await expect(alert).toHaveCount(0);
    await expect(button('Record')).toBeFocused();
    expect(app.calls).toHaveLength(1);
    // Only the message in the list still needs an address for its sound.
    await expect.poll(() => page.evaluate(() => window.captureTest.urls.size)).toBe(1);

    await enter();
    await expect(button('Stop recording')).toBeFocused();
    await expect(status).toHaveText('Recording');
  });

  test('a recording that still runs is sent in one step, also while it is paused', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, alert, position, sent } = parts(page);
    await record(page, 1_000);
    await button('Send').click();
    const first = await received(app, 1);
    await assertReleased(page);
    expectRecording(first, await nativeDigest(page));
    first.answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(status).toHaveText('Done');

    // If that fails, the recording is there to be heard and sent again.
    await record(page);
    await button('Pause recording').click();
    await expect(button('Resume recording')).toBeVisible();
    await button('Send').click();
    const second = await received(app, 2);
    expectRecording(second, await nativeDigest(page));
    second.answer(500, {});
    await expect(alert).toHaveText('That did not work. The recording is still here: try again.');
    await expect(position).toBeVisible();
    await expect(sent).toHaveCount(1);
    await button('Discard recording').click();

    // A browser that takes its time to finish. The decision may come earlier.
    await record(page);
    await page.evaluate(() => {
      const recorder = window.captureTest.recorders.at(-1);
      const stop = recorder?.stop.bind(recorder);
      if (recorder && stop) recorder.stop = () => { setTimeout(stop, 700); };
    });
    await button('Stop recording').click();
    await expect(status).toHaveText('Finishing the recording');
    await button('Send').click();
    const third = await received(app, 3);
    // Meanwhile the user goes on elsewhere, and keeps the focus there.
    const earlier = page.getByLabel('Voice message');
    await earlier.focus();
    third.answer(201, {});
    await expect(sent).toHaveCount(2);
    await expect(button('Record')).toBeVisible();
    await expect(earlier.first()).toBeFocused();

    // Where nothing was recorded there is nothing to send.
    await deliverNothing(page);
    await record(page);
    await button('Send').click();
    await expect(alert).toHaveText('Nothing was recorded. Try again.');
    await expect(status).toHaveText('');
    await expect(button('Record')).toBeVisible();
    expect(app.calls).toHaveLength(3);
  });

  test('after a failure the same recording is sent again, without speaking again', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, alert, position, sent } = parts(page);
    await review(page);
    await button('Send').click();
    const first = await received(app, 1);
    first.answer(500, {});
    await expect(alert).toHaveText('That did not work. The recording is still here: try again.');
    await expect(status).toHaveText('Recording finished');
    await expect(position).toBeVisible();
    // Listening to it once more does not settle that.
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    await expect(alert).toBeVisible();
    await button('Send').click();
    await expect(alert).toHaveCount(0);
    const second = await received(app, 2);
    // The slider disappears once this has worked, and the focus must not go with it.
    await position.focus();
    second.answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(button('Record')).toBeFocused();
    expect(second.body.equals(first.body)).toBe(true);
    expect(await page.evaluate(() => window.captureTest.requests)).toBe(1);
  });

  test('discarding works in every step, and nothing is sent or heard afterwards', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, alert, player, position, sent } = parts(page);
    const discard = async () => {
      await button('Discard recording').focus();
      await page.keyboard.press('Enter');
      await expect(button('Record')).toBeFocused();
      await expect(button('Discard recording')).toHaveCount(0);
      await expect(status).toHaveText('Recording discarded');
      await expect(alert).toHaveCount(0);
      await assertReleased(page);
      await expect.poll(() => page.evaluate(() => window.captureTest.urls.size)).toBe(0);
    };

    // While the browser asks for the microphone.
    await page.evaluate(() => { window.captureTest.mode = 'defer'; });
    await button('Record').click();
    await expect(button('Waiting for the microphone')).toBeVisible();
    await discard();
    await button('Record').click();
    await expect(alert).toHaveText("Answer the browser's microphone request first.");
    await page.evaluate(() => window.captureTest.grant());
    await assertLateGrantReleased(page);
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    // While recording, and while paused.
    await record(page);
    await expect(alert).toHaveCount(0);
    await discard();
    await record(page);
    await button('Pause recording').click();
    await expect(button('Resume recording')).toBeVisible();
    await discard();

    // While it plays. The next recording starts with a player that is not playing.
    await review(page, 1_500);
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    const sound = await player.elementHandle();
    await discard();
    await expect.poll(() => sound?.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true);
    await review(page);
    await expect(button('Play')).toBeVisible();

    // While it is sent. Neither the answer nor a failure matters any more.
    await button('Send').click();
    const call = await received(app, 1);
    await discard();
    await expect.poll(() => call.abandoned).toBe(true);
    await expect(sent).toHaveCount(0);

    // After a failure.
    await review(page);
    await button('Send').click();
    (await received(app, 2)).answer(500, {});
    await expect(alert).toBeVisible();
    await discard();

    // While it is sent by code that goes on regardless. Its end must not disturb the next recording.
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = (address, options) => { window.fetch = send; return send(address, { ...options, signal: null }); };
    });
    await review(page);
    await button('Send').click();
    const stubborn = await received(app, 3);
    await button('Discard recording').click();
    await review(page);
    await button('Send').click();
    const next = await received(app, 4);
    stubborn.answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(status).toHaveText('Please wait');
    await expect(position).toBeVisible();
    next.answer(201, {});
    await expect(sent).toHaveCount(2);
    await expect(status).toHaveText('Done');
    expect(app.calls).toHaveLength(4);
  });

  test('a double click counts as one', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, sent } = parts(page);
    /** A click where the same button is hit again after a line of text has moved it up. */
    const click = (name: Parameters<typeof button>[0]) => button(name).click({ position: { x: 12, y: 6 } });
    // The second half comes when the recording has already started, and hits the button that stops it.
    await click('Record');
    await expect(button('Stop recording')).toBeVisible();
    await clickAgain(page);
    await captureFor(page, 500);
    await expect(status).toHaveText('Recording');
    await click('Pause recording');
    await expect(button('Resume recording')).toBeVisible();
    await clickAgain(page);
    await captureFor(page, 100);
    await expect(status).toHaveText('Paused. The microphone stays on.');
    await button('Stop recording').click();
    await expect(button('Play')).toBeVisible();
    await clickAgain(page);
    // Two clicks before the page is drawn again, as a script or a slow page makes them.
    await button('Send').evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click(); });
    await expect(button('Play')).toBeVisible();
    (await received(app, 1)).answer(201, {});
    await expect(sent).toHaveCount(1);
    expect(app.calls).toHaveLength(1);
  });

  for (const { place, label, width, dir } of [
    { place: 'on one row', label: 'Send', width: 600, dir: 'ltr' },
    // Without the pause button, one row would be enough here.
    { place: 'on two rows', label: 'Send', width: 370, dir: 'ltr' },
    { place: 'from right to left', label: 'Send voice message', width: 320, dir: 'rtl' },
    { place: 'with a text that is too long', label: 'Send this voice message to everybody in the team', width: 320, dir: 'ltr' },
  ]) {
    test(`every button keeps its place when a recording ends by itself, ${place}`, async ({ page, app }) => {
      await page.setViewportSize({ width, height: 480 });
      await page.goto(app.preview('voice-recorder', `&label=${encodeURIComponent(label)}`));
      await page.evaluate(dir => { document.documentElement.dir = dir; }, dir);
      const { button, group, alert } = parts(page, label);
      const boxes = async () => {
        const found: Record<string, { x: number; y: number; width: number; height: number }> = {};
        for (const control of await group.getByRole('button').all()) {
          const box = await control.boundingBox();
          if (!box) throw new Error('A button without a place');
          const place = edges(box);
          expect(place.left).toBeGreaterThanOrEqual(0);
          expect(place.right).toBeLessThanOrEqual(width);
          expect(Math.min(place.width, place.height)).toBeGreaterThanOrEqual(32);
          found[await control.getAttribute('aria-label') ?? 'Send'] = box;
        }
        // Nothing covers anything else, nor reaches out of the page.
        const others = await Promise.all((await group.locator('canvas, input, span:not(button span):not([role])').all()).map(part => part.boundingBox()));
        const all = [...Object.values(found), ...others.filter(box => box !== null)].map(edges);
        expect(others).toHaveLength(2);
        for (const [index, one] of all.entries()) for (const two of all.slice(index + 1)) {
          expect(one.right <= two.left || two.right <= one.left || one.bottom <= two.top || two.bottom <= one.top).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        return found;
      };
      /** The place relative to the main button. A message at the end of the page moves all of them up together. */
      const place = (step: Awaited<ReturnType<typeof boxes>>, name: string) => {
        const [main, box] = [Object.values(step)[0], step[name]];
        return main && box && [box.x - main.x, box.y - main.y, box.width, box.height].map(Math.round);
      };

      await page.evaluate(() => { window.captureTest.mode = 'defer'; });
      await button('Record').click();
      await expect(button('Waiting for the microphone')).toBeVisible();
      const waiting = await boxes();
      // There is nothing to send yet, and the request goes on.
      await button('Send').click({ force: true });
      await page.evaluate(() => window.captureTest.grant());
      await expect(button('Stop recording')).toBeVisible();
      await captureFor(page, 500);
      const recording = await boxes();
      await page.evaluate(() => window.captureTest.report('ended'));
      await expect(alert).toBeVisible();
      const finished = await boxes();

      expect(Object.keys(recording)).toEqual(['Stop recording', 'Pause recording', 'Discard recording', 'Send']);
      expect(Object.keys(finished)).toEqual(['Play', 'Discard recording', 'Send']);
      expect(waiting['Waiting for the microphone']?.x).toBe(recording['Stop recording']?.x);
      expect(finished.Play?.x).toBe(recording['Stop recording']?.x);
      for (const name of ['Discard recording', 'Send']) {
        expect(place(waiting, name), name).toEqual(place(recording, name));
        expect(place(finished, name), name).toEqual(place(recording, name));
      }
      // Somebody was about to click one of the other buttons.
      for (const name of ['Stop recording', 'Pause recording', 'Discard recording']) {
        const now = await page.evaluate(({ x, y, width, height }) => [[0.5, 0.5], [0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]].map(([across = 0, down = 0]) => {
          const button = document.elementFromPoint(x + width * across, y + height * down)?.closest('button');
          return button && (button.getAttribute('aria-label') ?? 'Send');
        }), recording[name] ?? { x: 0, y: 0, width: 0, height: 0 });
        expect(now, name).toHaveLength(5);
        expect(now, name).not.toContain('Send');
      }
    });
  }

  test('a recording ends by itself after three minutes, and keyboard focus is not lost', async ({ page, app }) => {
    await page.clock.install();
    await page.goto(app.preview('voice-recorder'));
    const { button, status, group } = parts(page);
    await record(page, 1_000);
    await button('Pause recording').focus();
    await page.clock.fastForward(177_000);
    await expect(status).toHaveText('Recording');
    await page.clock.runFor(4_000);
    await expect(status).toHaveText('The recording ended at its limit of 3 minutes.');
    await expect(status).toBeInViewport({ ratio: 1 });
    await expect(button('Play')).toBeFocused();
    await expect(group.getByText(/^0:00 \/ /)).toBeVisible();
    await assertReleased(page);
    expect(app.calls).toHaveLength(0);
  });

  test('a refused, a missing, a muted and a disconnected microphone are explained', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, alert, position, sent, group } = parts(page);
    await page.evaluate(() => { window.captureTest.mode = 'defer'; });
    await button('Record').click();
    await button('Discard recording').focus();
    await page.evaluate(() => window.captureTest.refuse());
    await expect(alert).toContainText('The microphone is blocked.');
    await expect(button('Record')).toBeFocused();
    await page.evaluate(() => { window.captureTest.mode = 'missing'; });
    await button('Record').click();
    await expect(alert).toHaveText('No microphone was found.');
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    await record(page, 1_200);
    await expect(alert).toHaveCount(0);
    await page.evaluate(() => window.captureTest.report('mute'));
    await expect(alert).toHaveText('The microphone is muted.');
    await page.evaluate(() => window.captureTest.report('unmute'));
    await expect(alert).toHaveCount(0);

    // What was recorded before the microphone disappeared can still be heard and sent. Focus stays where it still can.
    await button('Send').focus();
    await page.evaluate(() => window.captureTest.report('ended'));
    await expect(alert).toHaveText('The microphone was disconnected. You can still use what was recorded.');
    await expect(button('Send')).toBeFocused();
    // Its length is known even where the browser did not write it into the file.
    await expect(position).toHaveAttribute('max', /^[1-9]/);
    await expect(group.getByText(/^0:00 \/ 0:0[12]$/)).toBeVisible();
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    await expect(button('Play')).toBeVisible();
    await button('Send').click();
    const call = await received(app, 1);
    expect(call.body.length).toBe((await nativeDigest(page)).bytes);
    call.answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(alert).toHaveCount(0);
  });

  test('a recording ends by itself when it is too large, and keeps what fits', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, alert, sent } = parts(page);
    await record(page, 1_000);
    await deliverTooMuch(page);
    await expect(alert).toHaveText('The recording has reached its size limit. You can still use what was recorded.');
    await assertReleased(page);
    await button('Send').click();
    const call = await received(app, 1);
    expect(call.body.length).toBeGreaterThan(100);
    expect(call.body.length).toBeLessThan(1024 * 1024);
    call.answer(201, {});
    await expect(sent).toHaveCount(1);
  });

  test('a recording that cannot be played can still be sent', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, alert, player, sent } = parts(page);
    await review(page, 1_000);
    // This is what the browser reports when a sound ends before it has begun. A real refusal comes without an event of the player.
    const refuse = (name: string) => player.evaluate((element, name) => { (element as HTMLAudioElement).play = () => Promise.reject(new DOMException('Refused', name)); }, name);
    await refuse('AbortError');
    await button('Play').click();
    await expect(alert).toHaveCount(0);
    await refuse('NotAllowedError');
    await button('Play').click();
    await expect(alert).toHaveText('The recording cannot be played here.');
    await expect(button('Play')).toBeVisible();
    await player.evaluate(element => { delete (element as Partial<HTMLAudioElement>).play; });
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    await expect(alert).toHaveCount(0);

    // A player that fails in the middle. The button must not go on offering a pause.
    await button('Play').click();
    await player.evaluate(element => { (element as HTMLAudioElement).loop = true; });
    await expect(button('Pause')).toBeVisible();
    await player.evaluate(element => { element.dispatchEvent(new Event('error')); });
    await expect(alert).toHaveText('The recording cannot be played here.');
    await expect(button('Play')).toBeVisible();
    await player.evaluate(element => { (element as HTMLAudioElement).src = 'data:audio/webm;base64,AAAA'; });
    await button('Play').click();
    await expect(alert).toHaveText('The recording cannot be played here.');
    await expect(button('Play')).toBeVisible();
    await button('Send').click();
    (await received(app, 1)).answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(alert).toHaveCount(0);
  });

  test.describe('on a touch screen', () => {
    test.use({ hasTouch: true });
    test('a double tap counts as one, and single taps still work', async ({ page, app }) => {
      await page.goto(app.preview('voice-recorder'));
      const { button, status, position } = parts(page);
      const discard = () => button('Discard recording').click();
      await tapTwice(page, button('Record'), button('Stop recording'), discard);
      await captureFor(page, 700);
      await expect(status).toHaveText('Recording');
      await tapTwice(page, button('Pause recording'), button('Resume recording'), () => button('Resume recording').click());
      await captureFor(page, 100);
      await expect(status).toHaveText('Paused. The microphone stays on.');
      await page.waitForTimeout(600);
      await button('Resume recording').tap();
      await expect(status).toHaveText('Recording');
      await button('Stop recording').tap();
      await expect(position).toBeVisible();
      await button('Send').tap();
      const call = await received(app, 1);
      expectRecording(call, await nativeDigest(page));
      call.answer(201, {});
      await expect(status).toHaveText('Done');
    });
  });

  test('a key that is held down counts as one press', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status } = parts(page);
    await button('Record').focus();
    await page.keyboard.down('Enter');
    await expect(status).toHaveText('Recording');
    await captureFor(page, 300);
    // The browser repeats the key, and the same button now means something else.
    for (let repeats = 0; repeats < 3; repeats++) await page.keyboard.down('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.up('Enter');
    await expect(status).toHaveText('Recording');
    // Discarding hands the focus to the button that starts the next recording.
    await button('Discard recording').focus();
    await page.keyboard.down('Enter');
    await expect(button('Record')).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await assertReleased(page);
    expect(await page.evaluate(() => window.captureTest.requests)).toBe(1);
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('Recording');
    expect(app.calls).toHaveLength(0);
  });

  test('a closed dialog ends the recording and the playback after a second, and has the recording when it opens again', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const open = await intoDialog(page);
    const { button, status, alert, player, position } = parts(page);
    // While the browser still asks for the microphone. An answer that comes later turns nothing on.
    await page.evaluate(() => { window.captureTest.mode = 'defer'; });
    await button('Record').click();
    await expect(status).toHaveText('Waiting for the microphone');
    await open(false);
    await page.waitForTimeout(1_700);
    await page.evaluate(() => window.captureTest.grant());
    await assertLateGrantReleased(page);
    await open(true);
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    await record(page, 3_000);
    // For a moment something else can hide it, such as React while it waits for data.
    await open(false);
    await page.waitForTimeout(400);
    await open(true);
    await page.waitForTimeout(1_200);
    await expect(status).toHaveText('Recording');
    // The microphone is on in a pause, too.
    await button('Pause recording').click();
    await open(false);
    await assertReleased(page);
    await open(true);
    await expect(status).toHaveText('Recording finished');
    await expect(alert).toHaveCount(0);

    const audio = await player.elementHandle();
    const state = () => audio?.evaluate(element => { const { paused, ended, duration, currentTime } = element as HTMLAudioElement; return { paused, ended, rest: duration - currentTime > 0.5 }; });
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    await open(false);
    await expect.poll(state).toEqual({ paused: true, ended: false, rest: true });
    await open(true);
    await expect(position).toBeVisible();
    await button('Send').click();
    const call = await received(app, 1);
    expectRecording(call, await nativeDigest(page));
    call.answer(201, {});
    await expect(status).toHaveText('Done');
  });

  test('a browser that does not know checkVisibility() ends both too, and not while they can be seen', async ({ page, app }) => {
    await page.addInitScript(() => { Reflect.deleteProperty(Element.prototype, 'checkVisibility'); });
    await page.goto(app.preview('voice-recorder'));
    const open = await intoDialog(page);
    const { button, status, position, player } = parts(page);
    for (const hide of [(hidden: boolean) => open(!hidden), (hidden: boolean) => layOut(page, hidden ? 'main { visibility: hidden; }' : '')]) {
      await record(page, 3_000);
      await expect(status).toHaveText('Recording');
      await button('Pause recording').click();
      await expect(status).toHaveText('Paused. The microphone stays on.');
      await hide(true);
      await assertReleased(page);
      await hide(false);
      await expect(position).toBeVisible();
      const sound = await player.elementHandle();
      await button('Play').click();
      await expect(button('Pause')).toBeVisible();
      await hide(true);
      await expect.poll(() => sound?.evaluate(element => { const { paused, ended } = element as HTMLAudioElement; return { paused, ended }; })).toEqual({ paused: true, ended: false });
      await hide(false);
      await button('Discard recording').click();
    }
  });

  test('what is only laid out in another way goes on, and what is made invisible ends, also in a pause', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, position, player } = parts(page);
    const track = () => page.evaluate(() => window.captureTest.tracks.at(-1)?.readyState);
    // The parts are in the row of the page itself, and the group has no box. First from the start, then in the middle.
    const inTheRow = '[role=group] { display: contents !important; }';
    await layOut(page, inTheRow);
    await record(page);
    for (const css of ['', inTheRow]) {
      await page.waitForTimeout(1_800);
      await expect(status).toHaveText('Recording');
      expect(await track()).toBe('live');
      await layOut(page, css);
    }
    // A panel can keep its place while nobody sees it. A pause has no limit of its own, and the microphone is on.
    await button('Pause recording').click();
    await expect(status).toHaveText('Paused. The microphone stays on.');
    await layOut(page, 'main { visibility: hidden; }');
    await page.waitForTimeout(700);
    expect(await track()).toBe('live');
    await assertReleased(page);
    await layOut(page, '');
    await expect(position).toBeVisible();
    await expect(status).toHaveText('Recording finished');
    await button('Discard recording').click();

    // React hides a page that waits for data. That can be short, also several times in a row, or long.
    await record(page);
    for (let times = 0; times < 6; times++) {
      await waitForData(page, true);
      await page.waitForTimeout(400);
      await waitForData(page, false);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(1_200);
    await expect(status).toHaveText('Recording');
    await waitForData(page, true);
    await assertReleased(page);
    await waitForData(page, false);
    await expect(position).toBeVisible();
    await expect(status).toHaveText('Recording finished');
    // The same for the sound of a player.
    const sound = await player.elementHandle();
    const paused = () => sound?.evaluate(element => { const { paused, ended } = element as HTMLAudioElement; return { paused, ended }; });
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    await waitForData(page, true);
    await page.waitForTimeout(300);
    await waitForData(page, false);
    await expect(button('Pause')).toBeVisible();
    await waitForData(page, true);
    await expect.poll(paused).toEqual({ paused: true, ended: false });
    await waitForData(page, false);
    await expect(button('Play')).toBeVisible();
  });

  test('a page that was left and is shown again starts afresh', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder'));
    const { button, status, alert, player } = parts(page);
    await record(page);
    await show(page, false);
    await assertReleased(page);
    await show(page, true);
    await expect(button('Record')).toBeVisible();

    // While it plays.
    await review(page, 1_500);
    await button('Play').click();
    await expect(button('Pause')).toBeVisible();
    const sound = await player.elementHandle();
    await show(page, false);
    expect(await sound?.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true);
    await show(page, true);

    // After a failure, whose message would promise a recording that is gone.
    await review(page);
    await button('Send').click();
    (await received(app, 1)).answer(500, {});
    await expect(alert).toBeVisible();
    await show(page, false);
    await show(page, true);
    await expect(button('Record')).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(status).toHaveText('');

    // While it is sent.
    await review(page);
    await button('Send').click();
    const call = await received(app, 2);
    await show(page, false);
    await expect.poll(() => call.abandoned).toBe(true);
    await show(page, true);
    await expect(status).toHaveText('');
    await review(page);
    await button('Send').click();
    (await received(app, 3)).answer(201, {});
    await expect(status).toHaveText('Done');
    await show(page, false);
    await show(page, true);
    await expect(status).toHaveText('');
  });

  test('a disabled button starts nothing, and does not hold back a recording that is running', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder', '#disabled'));
    const { button, status, sent } = parts(page);
    await expect(button('Record')).toBeDisabled();
    await expect(button('Record')).toHaveCSS('opacity', '0.5');
    await button('Record').focus();
    await page.keyboard.press('Enter');
    await button('Record').click({ force: true });
    await expect(status).toHaveText('');
    expect(await page.evaluate(() => window.captureTest.requests)).toBe(0);

    const disable = (hash: string) => page.evaluate(hash => { location.hash = hash; }, hash);
    await disable('');
    await expect(button('Record')).toBeEnabled();
    await record(page);
    await disable('disabled');
    await expect(button('Stop recording')).toHaveCSS('opacity', '1');
    await button('Stop recording').click();
    await button('Send').click();
    (await received(app, 1)).answer(201, {});
    await expect(sent).toHaveCount(1);
    await expect(button('Record')).toBeDisabled();
  });

  test('two recorders on one page do not disturb each other', async ({ page, app }) => {
    await page.goto(app.preview('voice-recorder', '&two'));
    const [first, second] = [0, 1].map(index => parts(page.getByRole('main').nth(index)));
    if (!first || !second) throw new Error('Two recorders expected');
    await review(page, 500, first);
    await review(page, 500, second);
    await first.button('Send').click();
    const discarded = await received(app, 1);
    await second.button('Send').click();
    const kept = await received(app, 2);
    await first.button('Discard recording').click();
    await expect.poll(() => discarded.abandoned).toBe(true);
    expect(kept.abandoned).toBe(false);
    kept.answer(201, {});
    await expect(second.sent).toHaveCount(1);
    await expect(first.sent).toHaveCount(0);
  });

  test('every step fits a narrow screen, in light and dark, and never submits a form around it', async ({ page, app }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    const { button, alert, group } = parts(page);
    const fits = async (step: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), step).toBe(0);
      for (const control of [...await group.getByRole('button').all(), ...await group.getByRole('slider').all()]) {
        const box = await control.boundingBox();
        const place = box && edges(box);
        expect(place && place.left >= 0 && place.right <= 320 && place.width >= 32, step).toBe(true);
      }
      await expect(group.locator('button:not([type=button])'), step).toHaveCount(0);
    };
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(app.preview('voice-recorder'));
      await expect(page.locator('html')).toHaveClass(scheme === 'dark' ? /dark/ : /^$/);
      await expect(button('Record')).toBeVisible();
      await fits('ready');
      await record(page);
      await fits('recording');
      await button('Pause recording').click();
      await expect(button('Resume recording')).toBeVisible();
      await fits('paused');
      await page.evaluate(() => window.captureTest.report('ended'));
      await expect(alert).toBeVisible();
      await fits('review');
      await button('Send').click();
      await fits('sending');
      await button('Discard recording').click();
    }
  });
});

test('a browser that cannot record says so', async ({ page, app, browserName }) => {
  test.skip(!lacksNativeRecorder(browserName), 'This browser can record.');
  await page.goto(app.preview('voice-recorder'));
  await parts(page).button('Record').click();
  await expect(parts(page).alert).toHaveText('This browser cannot record on this page.');
});
