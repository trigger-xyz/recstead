import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test as base, expect, type Frame, type Locator, type Page } from '@playwright/test';
import { assertLateGrantReleased, assertReleased, captureFor, lacksNativeRecorder, nativeDigest, observeCapture, usesGeneratedSource, webAudioStarts } from '../browser/capture.js';

// The component from registry/, in the page that the site shows as its preview. With ?server it does what it
// does in an application: it sends the recording to /api/transcribe on its own server.

/** One request to /api/transcribe, as the server sees it. The test answers it. */
interface Call {
  method: string;
  type: string;
  body: Buffer;
  /** The browser closed the connection before the answer. */
  abandoned: boolean;
  answer: (status: number, body: unknown) => void;
  /** Break off in the middle of the answer. */
  breakOff: () => void;
}
interface Application { address: string; calls: Call[] }

/** The site with the server route that the component expects, on one address, as in an application. */
const test = base.extend<{ app: Application }>({
  app: async ({ baseURL }, use) => {
    const calls: Call[] = [];
    const server = createServer((request, response) => { void (async () => {
      if (request.url !== '/api/transcribe') {
        const file = await fetch(new URL(request.url ?? '/', baseURL));
        response.writeHead(file.status, { 'Content-Type': file.headers.get('content-type') ?? 'text/plain' });
        response.end(Buffer.from(await file.arrayBuffer()));
        return;
      }
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const call: Call = {
        method: request.method ?? '', type: request.headers['content-type'] ?? '', body: Buffer.concat(parts), abandoned: false,
        answer: (status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); },
        breakOff: () => { response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 100 }); response.write('{'); setTimeout(() => response.destroy(), 50); },
      };
      response.on('close', () => { call.abandoned = !response.writableFinished; });
      calls.push(call);
    })(); });
    await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    const { port } = server.address() as AddressInfo;
    await use({ address: `http://127.0.0.1:${port}${new URL(baseURL ?? '').pathname}`, calls });
    server.closeAllConnections();
    server.close();
  },
});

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

const errors: string[] = [];
test.beforeEach(async ({ page, browserName }) => {
  errors.length = 0;
  page.on('pageerror', error => errors.push(error.message));
  await observeCapture(page, usesGeneratedSource(browserName));
});
test.afterEach(() => { expect(errors).toEqual([]); });

test.describe('voice input', () => {
  test.beforeEach(({ browserName }) => { test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.'); });

  /** Record `ms` of audio and leave the component waiting for a decision. */
  async function speak(page: Page, ms = 500, { button } = parts(page)): Promise<void> {
    await button('Start voice input').click();
    await expect(button('Insert as text')).toBeVisible();
    await captureFor(page, ms);
  }
  /** The next request, once the server has all of it. */
  async function received(app: Application, count: number): Promise<Call> {
    await expect.poll(() => app.calls.length).toBe(count);
    const call = app.calls.at(-1);
    if (!call) throw new Error('No request');
    return call;
  }

  test('the transcript joins the text, with what was typed in the meantime, and nothing is sent', async ({ page, app }) => {
    await page.goto(`${app.address}preview/?server`);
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

    const { bytes, type } = await nativeDigest(page);
    expect(call.method).toBe('POST');
    expect(call.type.split(';')[0]).toBe(type);
    // Recstead writes the length into a WebM recording, which adds a few bytes. Other formats are unchanged.
    expect(call.body.length - bytes).toBeGreaterThanOrEqual(0);
    expect(call.body.length - bytes).toBeLessThanOrEqual(type === 'audio/webm' ? 12 : 0);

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
    await page.goto(`${app.address}preview/?server`);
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
    await page.goto(`${app.address}preview/?server`);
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
    await page.goto(`${app.address}preview/?server`);
    const { button, status, alert, field } = parts(page);
    await field.fill('Untouched');
    const idle = async () => {
      await expect(button('Start voice input')).toBeFocused();
      await expect(button('Cancel voice input')).toHaveCount(0);
      await expect(status).toHaveText('');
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

    // While recording. Escape is enough.
    await speak(page);
    await expect(alert).toHaveCount(0);
    await button('Insert as text').focus();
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

  test('Escape cancels the recording and leaves the dialog around it open', async ({ page, app }) => {
    await page.goto(`${app.address}preview/?server`);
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
    await page.goto(`${app.address}preview/?server&two`);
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
    await page.goto(`${app.address}preview/?server#disabled`);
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

  test('a refused, a muted and a disconnected microphone are explained', async ({ page, app }) => {
    await page.goto(`${app.address}preview/?server`);
    const { button, status, alert, field } = parts(page);
    await page.evaluate(() => { window.captureTest.mode = 'deny'; });
    await button('Start voice input').click();
    await expect(alert).toContainText('The microphone is blocked.');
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
  });

  test('a recording ends by itself when it is too large for the server, and keeps what fits', async ({ page, app }) => {
    await page.goto(`${app.address}preview/?server`);
    const { button, alert, field } = parts(page);
    await speak(page, 1_000);
    await expect.poll(() => page.evaluate(() => window.captureTest.chunks.at(-1)?.length)).toBeGreaterThan(0);
    await page.evaluate(() => {
      const recorder = window.captureTest.recorders.at(-1);
      recorder?.dispatchEvent(new BlobEvent('dataavailable', { data: new Blob([new Uint8Array(4 * 1024 * 1024)], { type: recorder.mimeType }) }));
    });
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
    await page.goto(`${app.address}preview/?server`);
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
    await page.goto(`${app.address}preview/?server`);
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

  test('every step fits a narrow chat box, in light and dark', async ({ page, app }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    const { button, alert, group } = parts(page);
    const fits = async (step: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), step).toBe(0);
      for (const control of await group.getByRole('button').all()) {
        const box = await control.boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= 320 && box.width >= 32 && box.height >= 32, step).toBe(true);
      }
    };
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`${app.address}preview/?server`);
      await expect(page.locator('html')).toHaveClass(scheme === 'dark' ? /dark/ : /^$/);
      await fits('ready');
      await speak(page);
      await fits('recording');
      await page.evaluate(() => window.captureTest.report('ended'));
      await expect(alert).toBeVisible();
      await fits('message');
      await button('Cancel voice input').click();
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
  await page.goto(`${app.address}preview/?server`);
  await parts(page).button('Start voice input').click();
  await expect(parts(page).alert).toHaveText('This browser cannot record on this page.');
});
