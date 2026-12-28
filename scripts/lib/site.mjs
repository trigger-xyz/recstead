import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

/** Where the site lives on its host, and where the build puts it. */
export const BASE = '/recstead/';
export const output = resolve('site/.vitepress/dist');

const TYPES = /** @type {Record<string, string>} */ ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json', '.xml': 'application/xml' });

/** The file that GitHub Pages serves for an address inside the site, or null. @param {string} path */
export function fileFor(path) {
  const name = path === '' || path.endsWith('/') ? `${path}index.html` : path;
  return [name, `${name}.html`].find(candidate => extname(candidate) && existsSync(join(output, candidate))) ?? null;
}

/** The built site on this computer, as GitHub Pages serves it. */
export async function serveSite() {
  const server = createServer((request, response) => {
    void (async () => {
      const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      const file = path.startsWith(BASE) && !path.includes('..') ? fileFor(path.slice(BASE.length)) : null;
      const shown = file ?? '404.html';
      response.writeHead(file ? 200 : 404, { 'Content-Type': `${TYPES[extname(shown)] ?? 'text/plain'}; charset=utf-8` });
      response.end(await readFile(join(output, shown)));
    })();
  });
  await new Promise(done => { server.listen(0, '127.0.0.1', () => done(undefined)); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The server has no port.');
  return { port: address.port, url: `http://127.0.0.1:${address.port}${BASE}`, close: () => { server.closeAllConnections(); server.close(); } };
}
