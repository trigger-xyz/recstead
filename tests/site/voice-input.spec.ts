import type { Frame, Locator, Page } from '@playwright/test';
import { assertLateGrantReleased, assertReleased, captureFor, lacksNativeRecorder, nativeDigest, webAudioStarts } from '../browser/capture.js';
import { clickAgain, deliverNothing, deliverTooMuch, edges, expect, expectRecording, intoDialog, layOut, received, show, tapTwice, test, waitForData } from './application.js';

/** The parts of the component and of the chat box around it. */
function parts(page: Page | Frame | Locator) {
  const group = page.getByRole('group', { name: 'Voice input' });
  return {
    group,
    button: (name: 'Start voice input' | 'Insert as text' | 'Try again' | 'Cancel voice input') => group.getByRole('button', { name, exact: true }),
    status: group.getByRole('status'),
    alert: group.getByRole('alert'),
    field: page.getByRole('textbox', { name: 'Message' }),
    sent: page.getByRole('list', { name: 'Sent messages' }).getByRole('listitem'),
  };
}

test.describe('voice input', () => {
  test.beforeEach(({ browserName }) => { test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.'); });

  /** Record `ms` of audio and leave the component waiting for a decision. */
  async function speak(page: Page, ms = 500, { button } = parts(page)): Promise<void> {
    await button('Start voice input').click();
    await expect(button('Insert as text')).toBeVisible();
    await captureFor(page, ms);
  }

  test('the transcript joins the text, with what was typed in the meantime, and nothing is sent', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status, alert, field, sent } = parts(page);
    await field.fill('Dear team,');
    await button('Start voice input').focus();
    await page.keyboard.press('Enter');
    // One button leads through every step, so the keyboard never loses its place.
    await expect(button('Insert as text')).toBeFocused();
    await expect(status).toHaveText('Recording');
    await captureFor(page, 1_100);
    await expect(page.getByText('0:01', { exact: true })).toBeVisible();
    expect(app.calls).toHaveLength(0);
    await button('Insert as text').dblclick();
    await expect(status).toHaveText('Transcribing');
    const call = await received(app, 1);
    await assertReleased(page);

    expect(call.route).toBe('POST /api/transcribe');
    expectRecording(call, await nativeDigest(page));

    await field.press('End');
    await page.keyboard.type(' good news:');
    call.answer(200, { text: ' We ship today.\n' });
    await expect(field).toHaveValue('Dear team, good news: We ship today.');
    await expect(field).toBeFocused();
    await expect(status).toHaveText('Text inserted');
    await expect(alert).toHaveCount(0);
    await expect(sent).toHaveCount(0);
    expect(app.calls).toHaveLength(1);

    await page.getByRole('button', { name: 'Send' }).click();
    await expect(sent).toHaveText('Dear team, good news: We ship today.');
    // And again, with the keyboard alone.
    await button('Start voice input').focus();
    await page.keyboard.press('Enter');
    await expect(button('Insert as text')).toBeFocused();
    await captureFor(page, 300);
    await page.keyboard.press('Enter');
    (await received(app, 2)).answer(200, { text: 'Second.' });
    await expect(field).toHaveValue('Second.');
    await expect(button('Start voice input')).toBeFocused();
    await assertReleased(page);
  });

  test('after a failure the same recording is sent again, without speaking again', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status, alert, field } = parts(page);
    await speak(page);
    await button('Insert as text').click();
    const first = await received(app, 1);
    first.answer(502, { error: 'Transcription failed' });
    await expect(alert).toHaveText('The recording could not be transcribed.');
    await button('Try again').click();
    await expect(alert).toHaveCount(0);
    const second = await received(app, 2);
    second.breakOff();
    await expect(alert).toHaveText('The recording could not be transcribed.');
    await expect(status).toHaveText('');
    await button('Try again').click();
    const third = await received(app, 3);
    third.answer(200, { message: 'An answer without a text' });
    await expect(alert).toHaveText('The recording could not be transcribed.');
    await button('Try again').click();
    const fourth = await received(app, 4);
    fourth.answer(200, { text: 'Fourth time lucky.' });
    await expect(field).toHaveValue('Fourth time lucky.');
    for (const { body } of [second, third, fourth]) expect(body.equals(first.body)).toBe(true);
    expect(first.body.length).toBeGreaterThan(100);
    expect(await page.evaluate(() => window.captureTest.requests)).toBe(1);
  });

  test('silence inserts nothing and says so', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, alert, field } = parts(page);
    await field.fill('Untouched');
    await speak(page);
    await button('Insert as text').click();
    (await received(app, 1)).answer(200, { text: ' \n' });
    await expect(alert).toHaveText('No speech was heard.');
    await expect(field).toHaveValue('Untouched');
    await button('Start voice input').click();
    await expect(alert).toHaveCount(0);
    await expect(button('Insert as text')).toBeVisible();
  });

  test('cancelling works in every step, and nothing arrives afterwards', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status, alert, field } = parts(page);
    await field.fill('Untouched');
    const idle = async () => {
      await expect(button('Start voice input')).toBeFocused();
      await expect(button('Cancel voice input')).toHaveCount(0);
      await expect(status).toHaveText('Voice input cancelled');
      await assertReleased(page);
    };

    // While the browser asks for the microphone.
    await page.evaluate(() => { window.captureTest.mode = 'defer'; });
    await button('Start voice input').click();
    await expect(status).toHaveText('Waiting for the microphone');
    await button('Cancel voice input').focus();
    await page.keyboard.press('Enter');
    await idle();
    await button('Start voice input').click();
    await expect(alert).toHaveText("Answer the browser's microphone request first.");
    await page.evaluate(() => window.captureTest.grant());
    await assertLateGrantReleased(page);
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    // While recording. Escape is enough, right after the click that began it.
    await speak(page);
    await expect(alert).toHaveCount(0);
    await page.keyboard.press('Escape');
    await idle();
    expect(app.calls).toHaveLength(0);

    // While the server works. Its answer comes too late.
    await speak(page);
    await button('Insert as text').click();
    const late = await received(app, 1);
    await button('Cancel voice input').focus();
    await page.keyboard.press('Enter');
    await idle();
    await expect.poll(() => late.abandoned).toBe(true);

    // The same with a request that goes on regardless. Its text must not appear, nor disturb the next recording.
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = async (address, options) => {
        window.fetch = send;
        const answer = await send(address, { ...options, signal: null });
        const read = answer.json.bind(answer);
        // The mark comes after the component has had the text and the page has been drawn again.
        answer.json = async () => { const value: unknown = await read(); setTimeout(() => requestAnimationFrame(() => { document.documentElement.dataset.late = 'read'; })); return value; };
        return answer;
      };
    });
    await speak(page);
    await button('Insert as text').click();
    const stubborn = await received(app, 2);
    await button('Cancel voice input').click();
    await speak(page);
    await button('Insert as text').click();
    const next = await received(app, 3);
    stubborn.answer(200, { text: 'Too late' });
    await expect(page.locator('html')).toHaveAttribute('data-late', 'read');
    await expect(status).toHaveText('Transcribing');
    await expect(field).toHaveValue('Untouched');

    // After a failure.
    next.answer(500, {});
    await button('Try again').focus();
    await page.keyboard.press('Escape');
    await idle();
    await expect(alert).toHaveCount(0);
    await expect(field).toHaveValue('Untouched');
    expect(app.calls).toHaveLength(3);
  });

  test('a double click counts as one', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status, field } = parts(page);
    // Its second half comes when the recording has already started.
    await button('Start voice input').click();
    await expect(button('Insert as text')).toBeVisible();
    await clickAgain(page);
    await captureFor(page, 500);
    await expect(status).toHaveText('Recording');
    expect(app.calls).toHaveLength(0);
    // Two clicks before the page is drawn again, as a script or a slow page makes them.
    await button('Insert as text').evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click(); });
    (await received(app, 1)).answer(200, { text: 'Once' });
    await expect(field).toHaveValue('Once');
    expect(app.calls).toHaveLength(1);
  });

  test.describe('on a touch screen', () => {
    test.use({ hasTouch: true });
    test('a double tap counts as one, and a single tap still inserts the text', async ({ page, app }) => {
      await page.goto(app.preview('voice-input'));
      const { group, button, status, field } = parts(page);
      const undo = async () => { await button('Cancel voice input').click(); app.calls.length = 0; };
      await tapTwice(page, button('Start voice input'), button('Insert as text'), undo);
      await captureFor(page, 700);
      await expect(status).toHaveText('Recording');
      expect(app.calls).toHaveLength(0);
      await button('Insert as text').tap();
      (await received(app, 1)).answer(200, { text: 'Tapped' });
      await expect(field).toHaveValue('Tapped');
      await expect(group.getByRole('button')).toHaveCount(1);
    });
  });

  test('a key that is held down counts as one press', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status } = parts(page);
    await button('Start voice input').focus();
    await page.keyboard.down('Enter');
    await expect(status).toHaveText('Recording');
    await captureFor(page, 300);
    // The browser repeats the key, and the same button now means something else.
    for (let repeats = 0; repeats < 3; repeats++) await page.keyboard.down('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.up('Enter');
    await expect(status).toHaveText('Recording');
    expect(app.calls).toHaveLength(0);
    // Cancelling hands the focus to the button that starts the next recording.
    await button('Cancel voice input').focus();
    await page.keyboard.down('Enter');
    await expect(button('Start voice input')).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await assertReleased(page);
    expect(await page.evaluate(() => window.captureTest.requests)).toBe(1);
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('Recording');
  });

  test('a closed dialog ends the recording after a second, and has it when it opens again', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const open = await intoDialog(page);
    const { button, status, alert, field } = parts(page);
    // While the browser still asks for the microphone. An answer that comes later turns nothing on.
    await page.evaluate(() => { window.captureTest.mode = 'defer'; });
    await button('Start voice input').click();
    await expect(status).toHaveText('Waiting for the microphone');
    await open(false);
    await page.waitForTimeout(1_700);
    await page.evaluate(() => window.captureTest.grant());
    await assertLateGrantReleased(page);
    await open(true);
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    await speak(page);
    // For a moment something else can hide it, such as React while it waits for data.
    await open(false);
    await page.waitForTimeout(400);
    await open(true);
    await page.waitForTimeout(1_200);
    await expect(status).toHaveText('Recording');
    expect(await page.evaluate(() => window.captureTest.tracks.at(-1)?.readyState)).toBe('live');

    await open(false);
    await assertReleased(page);
    await open(true);
    await expect(status).toHaveText('Recording finished');
    await expect(alert).toHaveCount(0);
    expect(app.calls).toHaveLength(0);
    await button('Insert as text').click();
    const call = await received(app, 1);
    expectRecording(call, await nativeDigest(page));
    call.answer(200, { text: 'Kept.' });
    await expect(field).toHaveValue('Kept.');

    // What is on its way to the server is not held back.
    await speak(page);
    await button('Insert as text').click();
    const late = await received(app, 2);
    await open(false);
    await page.waitForTimeout(1_200);
    late.answer(200, { text: 'Written while it was closed.' });
    await expect.poll(() => page.locator('textarea').evaluate(element => (element as HTMLTextAreaElement).value)).toBe('Kept. Written while it was closed.');
  });

  test('a browser that does not know checkVisibility() ends it too, and not while it can be seen', async ({ page, app }) => {
    await page.addInitScript(() => { Reflect.deleteProperty(Element.prototype, 'checkVisibility'); });
    await page.goto(app.preview('voice-input'));
    const open = await intoDialog(page);
    const { button, status } = parts(page);
    for (const hide of [(hidden: boolean) => open(!hidden), (hidden: boolean) => layOut(page, hidden ? 'main { visibility: hidden; }' : '')]) {
      await speak(page);
      await page.waitForTimeout(1_800);
      await expect(status).toHaveText('Recording');
      await hide(true);
      await assertReleased(page);
      await hide(false);
      await expect(status).toHaveText('Recording finished');
      await button('Cancel voice input').click();
    }
  });

  test('what is only laid out in another way goes on, and what is made invisible ends', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status } = parts(page);
    const track = () => page.evaluate(() => window.captureTest.tracks.at(-1)?.readyState);
    // The buttons are in the row of the page itself, and the group has no box. First from the start, then in the middle.
    const inTheRow = '[role=group] { display: contents !important; }';
    await layOut(page, inTheRow);
    await speak(page);
    for (const css of ['', inTheRow]) {
      await page.waitForTimeout(1_800);
      await expect(status).toHaveText('Recording');
      expect(await track()).toBe('live');
      await layOut(page, css);
    }
    // A panel can keep its place while nobody sees it.
    await layOut(page, 'main { visibility: hidden; }');
    await page.waitForTimeout(700);
    expect(await track()).toBe('live');
    await assertReleased(page);
    await layOut(page, '');
    await expect(status).toHaveText('Recording finished');
    await button('Cancel voice input').click();

    // React hides a page that waits for data. That can be short, also several times in a row, or long.
    await speak(page);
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
    await expect(status).toHaveText('Recording finished');
    await expect(button('Insert as text')).toBeVisible();
  });

  test('a page that was left and is shown again starts afresh', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status, alert, field } = parts(page);
    // After a failure, whose message and whose recording belong together.
    await speak(page);
    await button('Insert as text').click();
    (await received(app, 1)).answer(500, {});
    await expect(alert).toBeVisible();
    await show(page, false);
    await show(page, true);
    await expect(button('Start voice input')).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(status).toHaveText('');
    // While it is transcribed.
    await speak(page);
    await button('Insert as text').click();
    const call = await received(app, 2);
    await show(page, false);
    await expect.poll(() => call.abandoned).toBe(true);
    await show(page, true);
    await speak(page);
    await button('Insert as text').click();
    (await received(app, 3)).answer(200, { text: 'Afresh' });
    await expect(field).toHaveValue('Afresh');
  });

  test('Escape cancels the recording and leaves the dialog around it open', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      document.body.append(dialog);
      dialog.append(document.getElementById('root') ?? '');
      dialog.showModal();
      // Dialog libraries listen here, before the key reaches any element.
      document.addEventListener('keydown', event => { if (event.key === 'Escape') dialog.dataset.heard = 'Escape'; }, true);
    });
    const { button, field } = parts(page);
    const dialog = page.locator('dialog');
    await speak(page);
    await button('Cancel voice input').focus();
    await page.keyboard.press('Escape');
    await expect(button('Start voice input')).toBeFocused();
    await assertReleased(page);
    await expect(dialog).toHaveAttribute('open');
    await expect(dialog).not.toHaveAttribute('data-heard');
    // Without a recording the key belongs to the dialog, and so it does anywhere else.
    const closes = async () => {
      await expect(dialog).toHaveAttribute('data-heard', 'Escape');
      await expect(dialog).not.toHaveAttribute('open');
      await dialog.evaluate(element => { delete element.dataset.heard; (element as HTMLDialogElement).showModal(); });
    };
    await page.keyboard.press('Escape');
    await closes();
    await speak(page);
    await field.press('Escape');
    await closes();
    expect(app.calls).toHaveLength(0);
  });

  test('two chat boxes on one page do not disturb each other', async ({ page, app }) => {
    await page.goto(app.preview('voice-input', '&two'));
    const [first, second] = [0, 1].map(index => parts(page.getByRole('main').nth(index)));
    if (!first || !second) throw new Error('Two chat boxes expected');
    await speak(page, 500, first);
    await speak(page, 500, second);
    await first.button('Insert as text').click();
    const cancelled = await received(app, 1);
    await second.button('Insert as text').click();
    const kept = await received(app, 2);
    await first.button('Cancel voice input').click();
    await expect.poll(() => cancelled.abandoned).toBe(true);
    expect(kept.abandoned).toBe(false);
    await expect(second.status).toHaveText('Transcribing');
    kept.answer(200, { text: 'Second' });
    await expect(second.field).toHaveValue('Second');
    await expect(first.field).toHaveValue('');
    await assertReleased(page);
  });

  test('a disabled button starts nothing, and does not hold back a recording that is running', async ({ page, app }) => {
    await page.goto(app.preview('voice-input', '#disabled'));
    const { button, field, status } = parts(page);
    // It can still be found with the keyboard and by screen readers, which then say that it is not available.
    await expect(button('Start voice input')).toBeDisabled();
    await button('Start voice input').focus();
    await page.keyboard.press('Enter');
    await button('Start voice input').click({ force: true });
    await expect(status).toHaveText('');
    expect(await page.evaluate(() => window.captureTest.requests)).toBe(0);

    const disable = (hash: string) => page.evaluate(hash => { location.hash = hash; }, hash);
    await disable('');
    await expect(button('Start voice input')).toBeEnabled();
    await speak(page);
    await disable('disabled');
    await expect(button('Insert as text')).toBeEnabled();
    await button('Insert as text').click();
    (await received(app, 1)).answer(200, { text: 'Finished' });
    await expect(field).toHaveValue('Finished');
    await expect(button('Start voice input')).toBeDisabled();
  });

  test('a refused, a missing, a muted and a disconnected microphone are explained', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, status, alert, field } = parts(page);
    await page.evaluate(() => { window.captureTest.mode = 'defer'; });
    await button('Start voice input').click();
    await button('Cancel voice input').focus();
    await page.evaluate(() => window.captureTest.refuse());
    await expect(alert).toContainText('The microphone is blocked.');
    await expect(button('Start voice input')).toBeFocused();
    await page.evaluate(() => { window.captureTest.mode = 'missing'; });
    await button('Start voice input').click();
    await expect(alert).toHaveText('No microphone was found.');
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    await speak(page);
    await expect(alert).toHaveCount(0);
    await page.evaluate(() => window.captureTest.report('mute'));
    await expect(alert).toHaveText('The microphone is muted.');
    await page.evaluate(() => window.captureTest.report('unmute'));
    await expect(alert).toHaveCount(0);

    // What was said before the microphone disappeared can still be used.
    await page.evaluate(() => window.captureTest.report('ended'));
    await expect(alert).toHaveText('The microphone was disconnected. You can still insert what was recorded.');
    await expect(status).toHaveText('Recording finished');
    await button('Insert as text').click();
    const call = await received(app, 1);
    expect(call.body.length).toBe((await nativeDigest(page)).bytes);
    call.answer(200, { text: 'The first half' });
    await expect(field).toHaveValue('The first half');
    await expect(alert).toHaveCount(0);
    await expect(status).toHaveText('Text inserted');
    await page.evaluate(() => { window.captureTest.mode = 'deny'; });
    await button('Start voice input').click();
    await expect(alert).toContainText('The microphone is blocked.');
    await expect(status).toHaveText('');
    await page.evaluate(() => { window.captureTest.mode = 'normal'; });

    // A browser that delivers no audio at all.
    await deliverNothing(page);
    await speak(page);
    await button('Insert as text').click();
    await expect(alert).toHaveText('Nothing was recorded. Try again.');
    await expect(button('Start voice input')).toBeVisible();
    expect(app.calls).toHaveLength(1);
  });

  test('a recording ends by itself when it is too large for the server, and keeps what fits', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { button, alert, field } = parts(page);
    await speak(page, 1_000);
    await deliverTooMuch(page);
    await expect(alert).toHaveText('The recording has reached its size limit. You can still insert what was recorded.');
    await assertReleased(page);
    await button('Insert as text').click();
    const call = await received(app, 1);
    expect(call.body.length).toBeGreaterThan(100);
    expect(call.body.length).toBeLessThan(1024 * 1024);
    call.answer(200, { text: 'What fits' });
    await expect(field).toHaveValue('What fits');
  });

  test('a recording ends by itself after three minutes and waits for a decision', async ({ page, app }) => {
    await page.clock.install();
    await page.goto(app.preview('voice-input'));
    const { button, status, field } = parts(page);
    await status.evaluate(element => {
      new MutationObserver(() => { element.dataset.heard = `${element.dataset.heard ?? ''}${element.textContent}. `; }).observe(element, { childList: true, characterData: true, subtree: true });
    });
    await speak(page, 1_000);
    await page.clock.fastForward(177_000);
    await expect(status).toHaveText('Recording');
    await page.clock.runFor(4_000);
    await expect(status).toHaveText('Recording finished');
    // Nothing is transcribed yet, and nothing may say so on the way here.
    await expect(status).not.toHaveAttribute('data-heard', /Transcribing/);
    await expect(status).toHaveAttribute('data-heard', /Recording\. (Finishing the recording\. )?Recording finished\. $/);
    await expect(page.getByText('3:00', { exact: true })).toBeVisible();
    await assertReleased(page);
    expect(app.calls).toHaveLength(0);
    await button('Insert as text').click();
    (await received(app, 1)).answer(200, { text: 'All of it' });
    await expect(field).toHaveValue('All of it');
  });

  test('the waveform follows the voice, and does not scroll for people who prefer less motion', async ({ page, app }) => {
    /** Where the first bar starts, in CSS pixels, in several frames; and the highest bar as a share of the height. */
    const watch = () => page.locator('canvas').evaluate(async canvas => {
      const element = canvas as HTMLCanvasElement;
      const starts = new Set<number>();
      let highest = 0;
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(done => { setTimeout(done, 37); });
        const { width, height } = element;
        const pixels = element.getContext('2d')?.getImageData(0, 0, width, height).data;
        if (!pixels) break;
        const inked = (x: number) => Array.from({ length: height }, (_, y) => pixels[(y * width + x) * 4 + 3] ?? 0).filter(alpha => alpha > 40).length;
        const columns = Array.from({ length: width }, (_, x) => inked(x));
        starts.add(columns.findIndex(size => size > 0));
        highest = Math.max(highest, ...columns.map(size => size / height));
      }
      return { places: starts.size, highest };
    });
    await page.goto(app.preview('voice-input'));
    test.skip(!await webAudioStarts(page), 'This browser cannot start Web Audio on this host.');
    await speak(page, 1_500);
    const moving = await watch();
    expect(moving.places).toBeGreaterThan(1);
    expect(moving.highest).toBeGreaterThan(0.4);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await parts(page).button('Cancel voice input').click();
    await speak(page, 500);
    const still = await watch();
    expect(still.places).toBe(1);
    // A meter fills from the left. Its bars all have one height.
    expect(still.highest).toBeLessThan(0.6);
  });

  const place = async (control: Locator) => {
    const box = await control.boundingBox();
    if (!box) throw new Error('Not on the page');
    return edges(box);
  };

  test('every step fits a narrow chat box, in light and dark, and never submits the form around it', async ({ page, app }) => {
    const { button, alert, group } = parts(page);
    const time = group.getByText(/^\d:\d\d$/);
    const fits = async (step: string) => {
      // From a small phone to a row so full that the Send button has to go below.
      for (const width of [320, 280, 180, 160]) {
        const where = `${step} at ${width}`;
        await page.setViewportSize({ width, height: 480 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), where).toBe(0);
        const own = await Promise.all((await group.getByRole('button').all()).map(place));
        const buttons = [...own, await place(page.getByRole('button', { name: 'Send' }))];
        const [messages, times, box] = [await Promise.all((await alert.all()).map(place)), await Promise.all((await time.all()).map(place)), await place(page.locator('form'))];
        expect(new Set(own.map(({ top }) => top)).size, `${where}: one line of buttons`).toBe(1);
        for (const { bottom } of messages) expect(bottom > (own[0]?.top ?? 0), `${where}: the message is beside the buttons where there is room, and above them otherwise`).toBe(width >= 280);
        // The time shows all of itself, or nothing.
        const shown = await time.evaluateAll(times => times.filter(time => { const { left, top, height } = time.getBoundingClientRect(); return document.elementFromPoint(left + 6, top + height / 2) === time; }).length);
        const all = [...buttons, ...messages, ...shown ? times : []];
        for (const { left, right } of all) expect(left >= box.left && right <= box.right, `${where}: inside the chat box`).toBe(true);
        for (const { width, height } of buttons) expect(Math.min(width, height), `${where}: large enough for a finger`).toBeGreaterThanOrEqual(32);
        for (const [index, one] of all.entries()) for (const other of all.slice(index + 1)) {
          expect(one.right <= other.left || other.right <= one.left || one.bottom <= other.top || other.bottom <= one.top, `${where}: nothing covers anything`).toBe(true);
        }
      }
      await expect(group.locator('button:not([type=button])'), step).toHaveCount(0);
    };
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(app.preview('voice-input'));
      await expect(page.locator('html')).toHaveClass(scheme === 'dark' ? /dark/ : /^$/);
      await expect(button('Start voice input')).toBeVisible();
      await fits('ready');
      await speak(page);
      await fits('recording');
      await page.evaluate(() => window.captureTest.report('ended'));
      await expect(alert).toBeVisible();
      await fits('message');
      // As a translation may have one.
      await alert.evaluate(message => { message.textContent = 'Mikrofonzugriffsberechtigungsfehler'.repeat(2); });
      await fits('a word that is longer than the row');
      await button('Cancel voice input').click();
    }
  });

  test('a row that is only as wide as its content has room for the waveform and the time', async ({ page, app }) => {
    await page.goto(app.preview('voice-input'));
    const { group } = parts(page);
    await speak(page);
    for (const row of ['display: inline-flex', 'display: grid; grid-template-columns: auto auto; justify-content: end']) {
      await group.evaluate((element, row) => { element.parentElement?.setAttribute('style', row); }, row);
      const [around, waveform, time] = await Promise.all([group, group.locator('canvas'), group.getByText(/^\d:\d\d$/)].map(place));
      expect(waveform.right - waveform.left, row).toBeGreaterThan(40);
      expect(time.top >= around.top && time.bottom <= around.bottom, `${row}: the time is in sight`).toBe(true);
      const paint = await group.locator('canvas').evaluate(canvas => { let paint = 1; for (let part: Element | null = canvas; part; part = part.parentElement) paint *= Number(getComputedStyle(part).opacity); return paint; });
      expect(paint, `${row}: nothing is see-through`).toBe(1);
    }
  });

  test('the preview on the page records in its frame, follows its colors and sends nothing', async ({ page, app }) => {
    await page.goto(`${app.address}components/voice-input`);
    await page.locator('iframe').scrollIntoViewIfNeeded();
    await expect(page.frameLocator('iframe').getByRole('button', { name: 'Start voice input' })).toBeVisible();
    const frame = page.frame({ url: /\/preview\// });
    if (!frame) throw new Error('No preview');
    const { button, field } = parts(frame);
    await button('Start voice input').click();
    await expect(button('Insert as text')).toBeVisible();
    await captureFor(frame, 500);
    await button('Insert as text').click();
    await expect(field).toHaveValue(/recording\.(webm|ogg|m4a), \d\.\d seconds, \d+ kB/);
    await expect.poll(() => frame.evaluate(() => window.captureTest.tracks.map(track => track.readyState))).toEqual(['ended']);
    expect(app.calls).toHaveLength(0);
    await expect(frame.locator('html')).not.toHaveClass(/dark/);
    await page.getByRole('switch', { name: 'Appearance' }).click();
    await expect(frame.locator('html')).toHaveClass(/dark/);
  });
});

test('a browser that cannot record says so', async ({ page, app, browserName }) => {
  test.skip(!lacksNativeRecorder(browserName), 'This browser can record.');
  await page.goto(app.preview('voice-input'));
  await parts(page).button('Start voice input').click();
  await expect(parts(page).alert).toHaveText('This browser cannot record on this page.');
});
