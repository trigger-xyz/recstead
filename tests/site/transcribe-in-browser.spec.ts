import type { Page } from '@playwright/test';
import { assertReleased, captureFor, lacksNativeRecorder } from '../browser/capture.js';
import { expect, received, test, type Application, type Call } from './application.js';

// Speech to text in the browser, with its worker and the decoder of each engine. The test takes the place of the model.
// tests/speech.test.mjs has the rules of the worker, and scripts/check-registry.mjs the real model.

/** Where the files of the model are. */
const folder = 'https://huggingface.co/onnx-community/whisper-base/resolve/main/';

function parts(page: Page) {
  const group = page.getByRole('group', { name: 'Voice input' });
  return {
    download: page.getByRole('button', { name: 'Download and try it' }),
    bar: page.getByRole('progressbar', { name: 'Download of the speech model' }),
    button: (name: 'Start voice input' | 'Insert as text' | 'Cancel voice input') => group.getByRole('button', { name, exact: true }),
    status: group.getByRole('status'),
    alert: group.getByRole('alert'),
    field: page.getByRole('textbox', { name: 'Message' }),
  };
}

test.describe('speech to text in the browser', () => {
  test.beforeEach(({ browserName }) => { test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.'); });

  /** The next step of the download. Without a progress the model is complete. */
  async function load(app: Application, count: number, answer: { progress?: number } = {}): Promise<void> {
    const call = await received(app, count);
    expect(call.route).toBe(`GET /api/model?${new URLSearchParams({ task: 'automatic-speech-recognition', model: folder }).toString()}`);
    call.answer(200, answer);
  }
  async function speak(page: Page, ms: number): Promise<void> {
    const { button } = parts(page);
    await button('Start voice input').click();
    await expect(button('Insert as text')).toBeVisible();
    await captureFor(page, ms);
    await button('Insert as text').click();
  }
  /** What reached the model: how long it was, and how loud. */
  function heard({ route }: Call): { seconds: number; volume: number } {
    const { pathname, searchParams } = new URL(route.replace('GET ', ''), 'http://localhost');
    expect(pathname).toBe('/api/words');
    return { seconds: Number(searchParams.get('seconds')), volume: Number(searchParams.get('volume')) };
  }

  test('the recipe shows it at work, and loads nothing from elsewhere before somebody asks for it', async ({ page, app }) => {
    const elsewhere: string[] = [];
    page.on('request', request => { if (!request.url().startsWith(new URL(app.address).origin)) elsewhere.push(request.url()); });
    await page.goto(`${app.address}recipes/transcribe-in-browser`);
    await page.locator('iframe').scrollIntoViewIfNeeded();
    await expect(page.frameLocator('iframe').getByRole('button', { name: 'Download and try it' })).toBeVisible();
    expect(elsewhere).toEqual([]);
  });

  test('it asks before the download, shows how far it is, and needs no server for the words', async ({ page, app }) => {
    const elsewhere: string[] = [];
    page.on('request', request => { if (!request.url().startsWith(new URL(app.address).origin) && !request.url().startsWith('blob:')) elsewhere.push(request.url()); });
    await page.goto(app.preview('transcribe-in-browser'));
    const { download, bar, button, status, field } = parts(page);
    await expect(download).toBeVisible();
    expect([app.calls.length, page.workers().length]).toEqual([0, 0]);
    await download.click();
    await load(app, 1, { progress: 40 });
    await expect(bar).toHaveAttribute('value', '0.4');
    await expect(page.getByText('Downloading the speech model', { exact: true })).toBeVisible();
    await load(app, 2, { progress: 100 });
    await expect(page.getByText('Starting the speech model', { exact: true })).toBeVisible();
    await load(app, 3);

    await field.fill('Dear team,');
    await speak(page, 1_500);
    await expect(status).toHaveText('Transcribing');
    await assertReleased(page);
    const words = await received(app, 4);
    const { seconds, volume } = heard(words);
    expect(seconds).toBeGreaterThan(1.2);
    expect(seconds).toBeLessThan(15);
    expect(volume).toBeGreaterThan(0.03);
    words.answer(200, { text: ' We ship today.' });
    await expect(field).toHaveValue('Dear team, We ship today.');
    await expect(page.getByText(/^Your device turned \d+\.\d seconds of sound into text in \d+\.\d seconds\.$/)).toBeVisible();

    // The next recording finds the same worker, with its model.
    await speak(page, 500);
    const next = await received(app, 5);
    expect(heard(next).seconds).toBeGreaterThan(0.1);
    next.answer(200, { text: '' });
    await expect(parts(page).alert).toHaveText('No speech was heard.');
    expect(page.workers()).toHaveLength(1);
    expect(elsewhere).toEqual([]);
    await expect(button('Start voice input')).toBeVisible();
  });

  test('a failed download can be repeated', async ({ page, app }) => {
    await page.goto(app.preview('transcribe-in-browser'));
    const { download, button } = parts(page);
    await download.click();
    (await received(app, 1)).answer(503, {});
    await expect(page.getByText('The download failed.', { exact: true })).toBeVisible();
    await expect.poll(() => page.workers().length).toBe(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await load(app, 2);
    await expect(button('Start voice input')).toBeVisible();
  });

  test('cancelling ends the work, and the next recording starts with a new worker', async ({ page, app }) => {
    await page.goto(app.preview('transcribe-in-browser'));
    const { download, button, status, alert, field } = parts(page);
    await download.click();
    await load(app, 1);
    await speak(page, 500);
    const words = await received(app, 2);
    await button('Cancel voice input').click();
    await expect(status).toHaveText('Voice input cancelled');
    await expect.poll(() => page.workers().length).toBe(0);
    await expect.poll(() => words.abandoned).toBe(true);
    await speak(page, 500);
    await load(app, 3);
    (await received(app, 4)).answer(200, { text: 'Again.' });
    await expect(field).toHaveValue('Again.');
    await expect(alert).toHaveCount(0);
  });

  test('somebody who has the model is not asked again, and a download that broke off does not count', async ({ page, app }) => {
    const { download, button, field } = parts(page);
    // This is like a private window, in which WebKit forgets the files together with the last page that uses them.
    const other = await page.context().newPage();
    await other.goto(app.preview('transcribe-in-browser'));
    const files = () => other.evaluate(async () => {
      const cache = await caches.open('transformers-cache');
      Object.assign(window, { cache });
      return (await cache.keys()).length;
    });
    expect(await files()).toBe(0);
    await page.goto(app.preview('transcribe-in-browser'));
    await download.click();
    await load(app, 1, { progress: 90 });
    (await received(app, 2)).answer(503, {});
    await expect(page.getByText('The download failed.', { exact: true })).toBeVisible();
    expect(await files()).toBe(1);
    await page.reload();
    await expect(download).toBeVisible();

    await download.click();
    await load(app, 3, { progress: 90 });
    await load(app, 4);
    await expect(button('Start voice input')).toBeVisible();
    await page.reload();
    await expect(button('Start voice input')).toBeVisible();
    // The model starts with the first recording.
    expect([app.calls.length, page.workers().length]).toEqual([4, 0]);
    await speak(page, 500);
    await load(app, 5);
    (await received(app, 6)).answer(200, { text: 'Back.' });
    await expect(field).toHaveValue('Back.');
  });
});
