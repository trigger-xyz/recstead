import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { observeCapture, usesGeneratedSource } from '../browser/capture.js';

// The components from registry/, in the page that the site shows as their preview. With ?server they do what they do
// in an application: they send the recording to a route on their own server.

/** One request to the application's server. The test answers it. */
export interface Call {
  route: string;
  type: string;
  body: Buffer;
  /** The browser closed the connection before the answer. */
  abandoned: boolean;
  answer: (status: number, body: unknown) => void;
  /** Break off in the middle of the answer. */
  breakOff: () => void;
}
export interface Application {
  /** Where the preview is, for a component and further options such as "&two". */
  preview: (component: string, options?: string) => string;
  /** Where the site is. */
  address: string;
  calls: Call[];
}

/** What the preview of speech to text gets from a CDN. Here the application's server has a stand-in for it. */
const LIBRARY = /https:\/\/cdn\.jsdelivr\.net\/npm\/@huggingface\/transformers@[^"']+/;

/** The site with the server routes that the components expect, on one address, as in an application. */
export const test = base.extend<{ app: Application }>({
  app: async ({ page, baseURL, browserName }, use) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await observeCapture(page, usesGeneratedSource(browserName));
    // Firefox reports an error on a machine without a sound output, such as the container. A muted player does not need one.
    if (browserName === 'firefox') await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { this.muted = true; return play.call(this); };
    });
    const calls: Call[] = [];
    const server = createServer((request, response) => { void (async () => {
      const { url = '/', method = '' } = request;
      if (url === '/library.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript' });
        response.end(await readFile('tests/site/speech-model.mjs'));
        return;
      }
      if (!url.startsWith('/api/')) {
        const file = await fetch(new URL(url, baseURL));
        const type = file.headers.get('content-type') ?? 'text/plain';
        response.writeHead(file.status, { 'Content-Type': type });
        response.end(type.startsWith('text/javascript') ? (await file.text()).replace(LIBRARY, '/library.js') : Buffer.from(await file.arrayBuffer()));
        return;
      }
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const call: Call = {
        route: `${method} ${url}`, type: request.headers['content-type'] ?? '', body: Buffer.concat(parts), abandoned: false,
        answer: (status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); },
        breakOff: () => { response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 100 }); response.write('{'); setTimeout(() => response.destroy(), 50); },
      };
      response.on('close', () => { call.abandoned = !response.writableFinished; });
      calls.push(call);
    })(); });
    await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}${new URL(baseURL ?? '').pathname}`;
    await use({ address, calls, preview: (component, options = '') => `${address}preview/?server&component=${component}${options}` });
    server.closeAllConnections();
    server.close();
    expect(errors).toEqual([]);
  },
});
export { expect };

/** The latest request, once the server has all of it. */
export async function received(app: Application, count: number): Promise<Call> {
  await expect.poll(() => app.calls.length).toBe(count);
  const call = app.calls.at(-1);
  if (!call) throw new Error('No request');
  return call;
}

/** The browser delivers more audio at once than a component keeps, after some that fits. */
export async function deliverTooMuch(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.captureTest.chunks.at(-1)?.length)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const recorder = window.captureTest.recorders.at(-1);
    recorder?.dispatchEvent(new BlobEvent('dataavailable', { data: new Blob([new Uint8Array(4 * 1024 * 1024)], { type: recorder.mimeType }) }));
  });
}

/**
 * The edges and the size of a box, in hundredths of a CSS pixel. Firefox places things in sixtieths of a pixel,
 * so a height of 32 can come out as 31.999996.
 */
export function edges({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  const round = (value: number) => Math.round(value * 100) / 100;
  return { left: round(x), right: round(x + width), top: round(y), bottom: round(y + height), width: round(width), height: round(height) };
}

/** The key that moves the focus. WebKit on macOS skips buttons with Tab alone, unless the user has changed that in the system. */
export function tabKey(browserName: string): string {
  return browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
}

/** The second half of a double click, which begins with an ordinary click at the same place. */
export async function clickAgain(page: Page): Promise<void> {
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}

/**
 * Two quick taps at the same place, the second once `changed` shows what the first has done. On a slow machine they can come
 * out as two separate ones. That is not what this is about, so it then takes everything back with `undo` and tries again.
 */
export async function tapTwice(page: Page, target: Locator, changed: Locator, undo: () => Promise<void>): Promise<void> {
  await page.evaluate(() => {
    if ('taps' in window) return;
    const taps: number[] = Object.assign(window, { taps: [] }).taps;
    document.addEventListener('touchend', event => { taps.push(event.timeStamp); }, true);
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    const box = await target.boundingBox();
    if (!box) throw new Error('Nothing to tap');
    const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap();
    // This looks at every frame, and expect() in intervals that grow.
    await changed.waitFor();
    await tap();
    const [first = 0, second = Infinity] = await page.evaluate(() => (window as unknown as { taps: number[] }).taps.slice(-2));
    if (second - first < 450) return;
    await undo();
    // So that the next one does not belong to this one.
    await page.waitForTimeout(600);
  }
  throw new Error('This machine is too slow for two quick taps');
}

/** Leave the page that holds the components, or return to it. Next.js keeps it in the meantime. */
export async function show(page: Page, visible: boolean): Promise<void> {
  await page.evaluate(hash => { location.hash = hash; }, visible ? '' : 'hidden');
  await expect(page.getByRole('main')).toHaveCount(visible ? 1 : 0);
}

/** Something beside the component waits for data, or has it. React hides the component in the meantime. */
export async function waitForData(page: Page, waiting: boolean): Promise<void> {
  await page.evaluate(hash => { location.hash = hash; }, waiting ? 'waiting' : '');
  await expect(page.getByText('Loading…')).toHaveCount(waiting ? 1 : 0);
}

/** Put the component into a dialog. Returns what closes it and opens it again, with everything still in it. */
export async function intoDialog(page: Page): Promise<(open: boolean) => Promise<void>> {
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.append(document.getElementById('root') ?? '');
    dialog.showModal();
  });
  return open => page.locator('dialog').evaluate((element, open) => {
    if (open) (element as HTMLDialogElement).showModal();
    else (element as HTMLDialogElement).close();
  }, open);
}

/** Give the component another place in the layout of its page, or "" for its own again. */
export async function layOut(page: Page, css: string): Promise<void> {
  await page.evaluate(css => {
    const id = 'layout';
    const sheet = document.getElementById(id) ?? document.head.appendChild(Object.assign(document.createElement('style'), { id }));
    sheet.textContent = css;
  }, css);
}

/** From now on the browser records nothing at all. */
export async function deliverNothing(page: Page): Promise<void> {
  await page.evaluate(() => { Object.defineProperty(BlobEvent.prototype, 'data', { get: () => new Blob([]) }); });
}

/** The request must hold the recording. Recstead adds a length and an index to WebM. Other formats are unchanged. */
export function expectRecording(call: Call, recorded: { bytes: number; type: string }): void {
  expect(call.type.split(';')[0]).toBe(recorded.type);
  expect(call.body.length - recorded.bytes).toBeGreaterThanOrEqual(0);
  expect(call.body.length - recorded.bytes).toBeLessThanOrEqual(recorded.type === 'audio/webm' ? 128 : 0);
}
