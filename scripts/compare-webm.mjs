import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';
import { longRecording } from '../tests/helpers/long-recording.mjs';
import { codeBlocks } from './lib/docs.mjs';
import { firefoxHome } from './lib/firefox.mjs';
import { runNpm } from './lib/npm.mjs';

// What packages that repair WebM recordings make of nine short ones, of three after requestData(), and of some that are
// very large. The results are on the site, in problems/no-duration.md and compare/fix-webm-duration.md. This needs npm's
// registry, so no check depends on it: run it by hand when one of the packages has a new version.
// Usage: npm run compare:webm [-- chrome|chromium|firefox|webkit [short | megabytes...]]. With sizes it leaves out the short ones.
const [engine = 'chrome', ...rest] = process.argv.slice(2);
const sizes = rest.filter(size => size !== 'short').map(Number);

/** The function on the page that gives a package only the start of the recording. */
const onlyStart = codeBlocks((await readFile('site/compare/fix-webm-duration.md', 'utf8')).replaceAll('\r\n', '\n')).find(({ code }) => code.includes('function fixLongRecording'))?.code;
/** Each package as a function of the recording and its length in milliseconds. */
const PACKAGES = [
  { name: 'nothing', code: 'export default blob => blob;' },
  { name: 'fix-webm-duration@1.0.6', code: 'import fix from "fix-webm-duration"; export default (blob, ms) => fix(blob, ms, { logger: false });' },
  { name: '@fix-webm-duration/fix@1.0.1', code: 'import { fixWebmDuration } from "@fix-webm-duration/fix"; export default (blob, ms) => fixWebmDuration(blob, ms, { logger: false });' },
  { name: 'the same, then recstead/webm', code: `import { fixWebmDuration as fix } from "@fix-webm-duration/fix"; import { fixWebmDuration } from ${JSON.stringify(resolve('dist/webm.js'))}; export default async (blob, ms) => fixWebmDuration(await fix(blob, ms, { logger: false }));` },
  { name: 'the same, only the start', code: `${onlyStart} export default fixLongRecording;` },
  { name: 'webm-duration-fix@1.0.4', code: 'import fix from "webm-duration-fix"; export default blob => fix(blob);' },
  { name: 'mediabunny@1.66.8', code: `import { BlobSource, BufferTarget, Conversion, Input, MATROSKA, Output, WEBM, WebMOutputFormat } from "mediabunny"; export default async blob => {
    const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
    const conversion = await Conversion.init({ input: new Input({ source: new BlobSource(blob), formats: [WEBM, MATROSKA] }), output });
    await conversion.execute();
    return new Blob([output.target.buffer], { type: blob.type });
  };` },
  { name: 'recstead/webm', code: `import { fixWebmDuration } from ${JSON.stringify(resolve('dist/webm.js'))}; export default blob => fixWebmDuration(blob);` },
];
const KINDS = ['sound', 'video', 'canvas'];
const RECORDINGS = {
  'made in chunks': ['chromium', 'firefox', 'webkit'].flatMap(engine => KINDS.map(kind => `${engine}-${kind}.webm`)),
  'after requestData()': KINDS.map(kind => `chromium-${kind}.request-data.webm`),
};

/** A private window would keep every Blob in memory, and has less room for them. @type {Record<string, (profile: string) => Promise<import('@playwright/test').BrowserContext>>} */
const BROWSERS = {
  chrome: profile => chromium.launchPersistentContext(profile, { channel: 'chrome' }),
  chromium: profile => chromium.launchPersistentContext(profile),
  firefox: profile => firefox.launchPersistentContext(profile, firefoxHome()),
  webkit: profile => webkit.launchPersistentContext(profile),
};
const launch = BROWSERS[engine];
if (!launch || sizes.some(Number.isNaN)) throw new Error(`Usage: npm run compare:webm [-- ${Object.keys(BROWSERS).join('|')} [short | megabytes...]]`);

/** The memory of the page, in megabytes. Only Chromium's processes tell which profile they belong to. @param {string} profile */
function memoryOf(profile) {
  if (engine !== 'chrome' && engine !== 'chromium') return NaN;
  const processes = execFileSync('ps', ['-Aww', '-o', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 2 ** 26 }).split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []);
  const main = processes.find(([, , , , command = '']) => command.includes(`--user-data-dir=${profile}`) && !command.includes('--type='))?.[1];
  return Math.max(0, ...processes.filter(([, , parent, , command = '']) => parent === main && command.includes('--type=renderer')).map(([, , , size]) => Number(size) / 1024));
}

/** @typedef {{ repairs: ((recording: Blob, milliseconds: number) => Promise<Blob>)[]; first?: Blob }} Packages */
/**
 * Runs in the page. How an ordinary player fares with each recording: it shows the length, jumps near the end, and plays to
 * the end twice. Another one starts from the beginning, a second after it was loaded. `breaks` says that one of them gave up
 * with an error. @param {[index: number, names: string[]]} task
 */
async function play([index, names]) {
  const { repairs } = /** @type {Packages} */ (/** @type {unknown} */ (window));
  return Promise.all(names.map(async name => {
    const src = URL.createObjectURL(await /** @type {(typeof repairs)[number]} */ (repairs[index])(await (await fetch(`/${name}`)).blob(), 4300));
    const [player, other] = [0, 1].map(() => document.body.appendChild(Object.assign(document.createElement('video'), { muted: true, controls: true, src })));
    if (!player || !other) throw new Error('No player');
    const waitFor = (/** @type {string} */ event) => new Promise(done => { player.addEventListener(event, () => done(true), { once: true }); setTimeout(done, 9000, false); });
    const jumps = async () => {
      await waitFor('loadedmetadata');
      const length = Math.abs(player.duration - 4.3) < 0.2;
      const seeked = waitFor('seeked');
      player.currentTime = 3.8;
      let plays = await seeked && Math.abs(player.currentTime - 3.8) < 0.1;
      for (let turn = 0; turn < 2 && plays; turn++) {
        const ended = waitFor('ended');
        player.play().catch(() => {});
        plays = Boolean(await ended);
      }
      return { length, plays };
    };
    const begins = async () => {
      await new Promise(done => { setTimeout(done, 1000); });
      const pressed = performance.now();
      other.play().catch(() => {});
      while (other.currentTime < 0.05 && performance.now() - pressed < 5000) await new Promise(done => { setTimeout(done, 20); });
      return { starts: other.currentTime >= 0.05 };
    };
    return Object.assign({ name }, ...await Promise.all([jumps(), begins()]), { breaks: Boolean(player.error ?? other.error) });
  }));
}
/** Runs in the page. Repairs a long recording, and reads what the start of the result says. @param {{ recording: Blob; milliseconds: number }} long @param {number} index */
async function repair({ recording, milliseconds }, index) {
  const { repairs } = /** @type {Packages} */ (/** @type {unknown} */ (window));
  const started = performance.now();
  const fixed = await /** @type {(typeof repairs)[number]} */ (repairs[index])(recording, milliseconds);
  const seconds = `${((performance.now() - started) / 1000).toFixed(1)} s`;
  if (fixed === recording) return `${seconds}, the same object, not repaired`;
  const start = new DataView(await fixed.slice(0, 400_000).arrayBuffer());
  const find = (/** @type {number} */ id) => { for (let at = 0; at < start.byteLength - 12; at++) if (start.getUint32(at) === id) return at; return Infinity; };
  /** Where an element ends according to its size, which can be unknown. @param {number} id */
  const endOf = id => {
    const at = find(id) + 4, first = start.getUint8(at), width = Math.clz32(first) - 23;
    let size = first & 0xff >> width, unknown = size === 0xff >> width;
    for (let more = 1; more < width; more++) { const byte = start.getUint8(at + more); size = size * 256 + byte; unknown &&= byte === 0xff; }
    return unknown ? null : at + width + size;
  };
  let length = NaN;
  for (let at = 0; at < 1000; at++) if (start.getUint16(at) === 0x4489 && start.getUint8(at + 2) === 0x88) length = start.getFloat64(at + 3);
  const [segment, cluster] = [endOf(0x18538067), endOf(0x1f43b675)];
  return [seconds,
    // Some count the last frame, the others end with its start.
    Math.abs(length - milliseconds) < 100 ? 'right length' : `LENGTH ${length}`,
    find(0x1c53bb6b) < find(0x1f43b675) ? 'an index' : 'no index',
    // One package writes the file anew, which can save a few bytes.
    ...(fixed.size < recording.size * 0.999 ? ['BYTES MISSING'] : []),
    ...(segment !== null && segment < fixed.size ? ['THE FILE ENDS BEFORE THE SOUND'] : []),
    ...(cluster !== null && cluster >= fixed.size ? ['THE OTHER CLUSTERS LIE INSIDE THE FIRST'] : []),
  ].join(', ');
}

const temp = await realpath(await mkdtemp(join(tmpdir(), 'recstead-webm-')));
/** @type {import('node:http').Server | undefined} */
let server;
/** @type {{ profile: string; context: import('@playwright/test').BrowserContext; page: import('@playwright/test').Page }[]} */
let visits = [];
try {
  runNpm(['init', '--yes'], { cwd: temp, stdio: 'pipe' });
  runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', 'buffer', ...PACKAGES.map(({ name }) => name).filter(name => /@\d/.test(name))], { cwd: temp, stdio: 'pipe' });
  const { outputFiles: [script] } = await build({ bundle: true, write: false, format: 'iife', define: { global: 'window', 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: temp, contents: `import { Buffer } from 'buffer'; window.Buffer = Buffer;
      ${PACKAGES.map((_, index) => `import repair${index} from 'package:${index}';`).join('\n')}
      window.repairs = [${PACKAGES.map((_, index) => `repair${index}`).join()}];` },
    plugins: [{ name: 'packages', setup({ onLoad, onResolve }) {
      onResolve({ filter: /^package:/ }, ({ path }) => ({ path: path.slice('package:'.length), namespace: 'package' }));
      onLoad({ filter: /.*/, namespace: 'package' }, ({ path }) => ({ contents: PACKAGES[Number(path)]?.code ?? '', loader: 'ts', resolveDir: temp }));
    } }] });
  const listening = server = createServer((request, response) => {
    void (async () => {
      const name = Object.values(RECORDINGS).flat().find(name => request.url === `/${name}`);
      response.writeHead(200, { 'Content-Type': name ? 'video/webm' : request.url === '/packages.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' });
      response.end(name ? await readFile(`tests/fixtures/recordings/${name}`) : request.url === '/packages.js' ? script?.text : '<!doctype html><script src="/packages.js"></script>');
    })();
  });
  await new Promise(done => { listening.listen(0, '127.0.0.1', () => done(undefined)); });
  const address = listening.address();
  const origin = `http://127.0.0.1:${typeof address === 'object' && address?.port}/`;
  /** A browser for each package, so that nobody pays for what another one left behind. */
  const open = () => Promise.all(PACKAGES.map(async () => {
    const profile = await mkdtemp(join(temp, 'profile-'));
    const context = await launch(profile);
    const page = await context.newPage();
    await page.goto(origin);
    // For some time after its first Blob, Chrome has room for only 500 MB of them.
    await page.evaluate(() => { Object.assign(window, { first: new Blob([new Uint8Array(3_000_000)]) }); });
    await page.waitForTimeout(4000);
    return { profile, context, page };
  }));
  const close = async () => { await Promise.all(visits.map(({ context }) => context.close())); visits = []; };

  visits = await open();
  console.log(`${engine} ${/(?:Chrome|Firefox|Version)\/([\d.]+)/.exec(await /** @type {(typeof visits)[number]} */ (visits[0]).page.evaluate(() => navigator.userAgent))?.[1]}, ${new Date().toISOString().slice(0, 10)}`);
  if (!sizes.length) {
    for (const [what, names] of Object.entries(RECORDINGS)) {
      console.log(`\n${names.length} recordings of 4.3 s ${what}: ${names.join(', ')}`);
      const seen = await Promise.all(visits.map(({ page }, index) => page.evaluate(play, /** @type {[number, string[]]} */ ([index, names]))));
      for (const [index, results] of seen.entries()) {
        const count = (/** @type {'length' | 'plays' | 'starts' | 'breaks'} */ what) => {
          const failed = results.filter(result => !result[what]).map(({ name }) => name.replace('.webm', ''));
          return `${names.length - failed.length} of ${names.length}${failed.length && failed.length < names.length ? ` (not ${failed.join(', ')})` : ''}`;
        };
        console.log(`  ${(PACKAGES[index]?.name ?? '').padEnd(30)} right length ${count('length')}; seeks and plays twice ${count('plays')}; starts at once ${count('starts')}; ends with an error ${count('breaks')}`);
      }
    }
  }
  const start = await readFile('tests/fixtures/recordings/chromium-canvas.webm', 'base64');
  for (const megabytes of rest.length ? sizes : [1000, 1900, 2300]) {
    if (!visits.length) visits = await open();
    console.log(`\n${megabytes} MB`);
    for (const [index, { profile, page }] of visits.entries()) {
      if (index === 0) continue;
      const long = await page.evaluateHandle(longRecording, { start, megabytes });
      const before = memoryOf(profile);
      let most = before;
      const timer = setInterval(() => { most = Math.max(most, memoryOf(profile)); }, 100);
      const result = await long.evaluate(repair, index).catch((/** @type {unknown} */ error) => String(error).split('\n')[0]);
      clearInterval(timer);
      console.log(`  ${(PACKAGES[index]?.name ?? '').padEnd(30)} ${result}${before ? `, ${Math.round(most - before)} MB more memory` : ''}`);
    }
    await close();
  }
  await close();
} finally {
  await Promise.allSettled(visits.map(({ context }) => context.close()));
  server?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
