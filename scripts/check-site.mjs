import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { codeBlocks } from './lib/docs.mjs';
import { runNpm } from './lib/npm.mjs';
import { BASE, fileFor, output, serveSite } from './lib/site.mjs';
import { browserWorkers } from './lib/workers.mjs';

// Build the documentation site, check its links and its code blocks, and test it in the browsers.
// Usage: check-site.mjs [playwright arguments]
const ADDRESS = `https://trigger-xyz.github.io${BASE}`;

runNpm(['run', 'build'], { stdio: 'inherit' });
if (!existsSync('site/node_modules')) runNpm(['ci', '--no-audit', '--no-fund'], { cwd: 'site', stdio: 'inherit' });
execFileSync(process.execPath, [resolve('node_modules/typescript-7/bin/tsc'), '-p', 'site/tsconfig.json'], { stdio: 'inherit' });
runNpm(['run', 'build'], { cwd: 'site', stdio: 'inherit' });
await checkLinks();
await checkCode();

const site = await serveSite();
// The pages keep no state on the server, so every parallel worker can use the same one.
const urls = Array.from({ length: browserWorkers }, () => site.url);
const child = spawn(process.execPath, [resolve('node_modules/@playwright/test/cli.js'), 'test', '--config=playwright.site.config.ts', ...process.argv.slice(2)],
  { stdio: 'inherit', env: { ...process.env, RECSTEAD_TEST_URL: urls.join(' ') } });
process.exitCode = await new Promise(/** @param {(code: number) => void} done */ (done, reject) => {
  child.once('error', reject); child.once('exit', code => done(code ?? 1));
});
site.close();

/** VitePress checks Markdown links between pages. This also checks anchors, HTML links, assets and the text files. */
async function checkLinks() {
  const files = (await readdir(output, { recursive: true })).map(name => name.replaceAll('\\', '/'));
  const pages = files.filter(name => name.endsWith('.html'));
  const copies = files.filter(name => name.endsWith('.md'));
  /** @type {Map<string, string>} */
  const contents = new Map();
  for (const name of [...pages, ...copies, 'llms.txt', 'llms-full.txt', 'sitemap.xml']) contents.set(name, await readFile(join(output, name), 'utf8'));
  // These files link to the published site.
  for (const name of ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'docs/testing.md', 'skills/recstead/SKILL.md']) contents.set(name, await readFile(name, 'utf8'));
  /** @type {string[]} */
  const broken = [];
  let links = 0;
  for (const [name, text] of contents) {
    // In the pages also the addresses in meta elements, such as the picture for a shared link.
    const found = name.endsWith('.html') ? [...text.matchAll(/\s(?:(?:href|src|srcset)="([^"]*)"|content="(https:[^"]*)")/g)]
      : copies.includes(name) ? [...text.replace(/^```.*\n[\s\S]*?^```$/gm, '').matchAll(/\]\(([^)\s]+)\)/g)]
        : [...text.matchAll(/(https:[^)<>"\s]+)/g)];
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
      else if (url.hash && !contents.get(target.replace(/\.md$/, '.html'))?.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`)) broken.push(`${name}: ${link} has no such heading`);
    }
  }
  // The file with all pages lies elsewhere than they do, so its links have to be whole.
  for (const [, link] of (contents.get('llms-full.txt') ?? '').replace(/^```.*\n[\s\S]*?^```$/gm, '').matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) broken.push(`llms-full.txt: ${link} is relative`);
  // Search engines take the canonical address for the page's own.
  const own = [...(contents.get('sitemap.xml') ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, address = '']) => address);
  for (const address of own) {
    const page = contents.get(fileFor(address.slice(ADDRESS.length)) ?? '') ?? '';
    for (const tag of [`<link rel="canonical" href="${address}">`, `<meta property="og:url" content="${address}">`]) if (!page.includes(tag)) broken.push(`${address} has no ${tag}`);
  }
  assert.equal(own.length, pages.length - 2, 'Every page but the one for errors and the previews belongs into the sitemap.');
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
