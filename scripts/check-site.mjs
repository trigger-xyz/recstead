import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { codeBlocks } from './lib/docs.mjs';
import { runNpm } from './lib/npm.mjs';
import { browserWorkers } from './lib/workers.mjs';

// Build the documentation site, check its links and its code blocks, and test it in the browsers.
// Usage: check-site.mjs [playwright arguments]
const BASE = '/recstead/';
const ADDRESS = `https://trigger-xyz.github.io${BASE}`;
const output = resolve('site/.vitepress/dist');

runNpm(['run', 'build'], { stdio: 'inherit' });
if (!existsSync('site/node_modules')) runNpm(['ci', '--no-audit', '--no-fund'], { cwd: 'site', stdio: 'inherit' });
execFileSync(process.execPath, [resolve('node_modules/typescript-7/bin/tsc'), '-p', 'site/tsconfig.json'], { stdio: 'inherit' });
runNpm(['run', 'build'], { cwd: 'site', stdio: 'inherit' });
await checkLinks();
await checkCode();

const server = createServer((request, response) => { void serve(request.url ?? '/', response); });
await new Promise(done => { server.listen(0, '127.0.0.1', () => done(undefined)); });
const address = server.address();
assert(address && typeof address === 'object');
// The pages keep no state on the server, so every parallel worker can use the same one.
const urls = Array.from({ length: browserWorkers }, () => `http://127.0.0.1:${address.port}${BASE}`);
const child = spawn(process.execPath, [resolve('node_modules/@playwright/test/cli.js'), 'test', '--config=playwright.site.config.ts', ...process.argv.slice(2)],
  { stdio: 'inherit', env: { ...process.env, RECSTEAD_TEST_URL: urls.join(' ') } });
process.exitCode = await new Promise(/** @param {(code: number) => void} done */ (done, reject) => {
  child.once('error', reject); child.once('exit', code => done(code ?? 1));
});
server.closeAllConnections();
server.close();

/** The file that GitHub Pages serves for an address inside the site, or null. @param {string} path */
function fileFor(path) {
  const name = path === '' || path.endsWith('/') ? `${path}index.html` : path;
  return [name, `${name}.html`].find(candidate => extname(candidate) && existsSync(join(output, candidate))) ?? null;
}

/** @param {string} url @param {import('node:http').ServerResponse} response */
async function serve(url, response) {
  const path = decodeURIComponent(new URL(url, 'http://localhost').pathname);
  const file = path.startsWith(BASE) && !path.includes('..') ? fileFor(path.slice(BASE.length)) : null;
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json', '.xml': 'application/xml' }[extname(file ?? '.html')];
  response.writeHead(file ? 200 : 404, { 'Content-Type': `${type ?? 'text/plain'}; charset=utf-8` });
  response.end(await readFile(join(output, file ?? '404.html')));
}

/** VitePress checks Markdown links between pages. This also checks anchors, HTML links, assets and the text files. */
async function checkLinks() {
  const files = (await readdir(output, { recursive: true })).map(name => name.replaceAll('\\', '/'));
  const pages = files.filter(name => name.endsWith('.html'));
  /** @type {Map<string, string>} */
  const contents = new Map();
  for (const name of [...pages, 'llms.txt', 'sitemap.xml']) contents.set(name, await readFile(join(output, name), 'utf8'));
  // These files link to the published site.
  for (const name of ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'docs/testing.md', 'skills/recstead/SKILL.md']) contents.set(name, await readFile(name, 'utf8'));
  /** @type {string[]} */
  const broken = [];
  let links = 0;
  for (const [name, text] of contents) {
    // In the pages also the addresses in meta elements, such as the picture for a shared link.
    const found = name.endsWith('.html') ? [...text.matchAll(/\s(?:(?:href|src|srcset)="([^"]*)"|content="(https:[^"]*)")/g)] : [...text.matchAll(/(https:[^)<>"\s]+)/g)];
    for (const [, attribute, content] of found) {
      const link = attribute ?? content ?? '';
      const url = new URL(link.replaceAll('&amp;', '&'), ADDRESS + name.replace(/(?:index)?\.html$/, ''));
      if (!url.href.startsWith(ADDRESS)) {
        if (url.origin === new URL(ADDRESS).origin) broken.push(`${name}: ${link} is outside the site`);
        continue;
      }
      links++;
      const target = fileFor(url.pathname.slice(BASE.length));
      if (!target) broken.push(`${name}: ${link}`);
      else if (url.hash && !contents.get(target)?.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`)) broken.push(`${name}: ${link} has no such heading`);
    }
  }
  assert.deepEqual(broken, [], `Broken links in the site:\n${broken.join('\n')}`);
  assert(links > 100, 'The link check found too few links to be trusted.');
  console.log(`Site: ${pages.length} pages, ${links} internal links checked.`);
}

/** A page must show its code exactly as it is written. The highlighter can remove parts of it, as it does with some markers. */
async function checkCode() {
  /** @type {Record<string, string>} */
  const characters = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", '#x3C': '<', '#x26': '&' };
  let blocks = 0;
  for (const name of (await readdir(output, { recursive: true })).map(name => name.replaceAll('\\', '/')).filter(name => /^[^4].*\.html$/.test(name))) {
    // A page in the sidebar has its Markdown beside it, with every included file in its place.
    const source = [join(output, name), join('site', name)].map(path => path.replace(/\.html$/, '.md')).find(existsSync);
    if (!source) continue;
    const written = codeBlocks((await readFile(source, 'utf8')).replaceAll('\r\n', '\n')).map(({ code }) => code.trim());
    const shown = [...(await readFile(join(output, name), 'utf8')).matchAll(/<pre class="shiki[^>]*><code[^>]*>([\s\S]*?)<\/code>/g)]
      .map(([, code = '']) => code.replace(/<[^>]+>/g, '').replace(/&([#\w]+);/g, (entity, key) => characters[key] ?? entity).trim());
    assert.deepEqual(shown, written, `${name} shows different code than ${source}.`);
    blocks += shown.length;
  }
  assert(blocks > 30, 'The check found too few code blocks to be trusted.');
  console.log(`Site: ${blocks} code blocks are shown as written.`);
}
