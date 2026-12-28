import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test as base, expect, type Page } from '@playwright/test';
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

/** The key that moves the focus. WebKit on macOS skips buttons with Tab alone, unless the user has changed that in the system. */
export function tabKey(browserName: string): string {
  return browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
}

/** The second half of a double click, which begins with an ordinary click at the same place. */
export async function clickAgain(page: Page): Promise<void> {
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}

/** Leave the page that holds the components, or return to it. Next.js keeps it in the meantime. */
export async function show(page: Page, visible: boolean): Promise<void> {
  await page.evaluate(hash => { location.hash = hash; }, visible ? '' : 'hidden');
  await expect(page.getByRole('main')).toHaveCount(visible ? 1 : 0);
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
