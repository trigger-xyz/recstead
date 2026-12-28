import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { chromium } from '@playwright/test';
import { codeBlocks } from './lib/docs.mjs';
import { registryFiles } from './lib/registry.mjs';

// Follow the component pages as a reader would, with today's shadcn, Next.js, AI SDK and assistant-ui: create an application,
// add the components with the real command, paste the pages' code, build it and speak into it. The same components must
// also compile on every other library that shadcn can build on, and work in shadcn's own chatbot template and in our starter.
// This needs the network and other people's servers, so no release depends on it.
// Usage: check-registry.mjs [--github=<owner>/<repository>#<commit>]
//   Without --github the components come from this folder. The package comes from npm, as it does for everyone who
//   installs them. Only while npm has no version that they accept, before a release, the packed tarball stands in.
const [option = ''] = process.argv.slice(2);
const [, repository, commit] = /^--github=([\w.-]+\/[\w.-]+)#([0-9a-f]{40})$/.exec(option) ?? [];
assert(!option || (repository && commit), 'Usage: check-registry.mjs [--github=<owner>/<repository>#<commit>]');
/** @type {Record<string, unknown> & { version: string }} */
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
/** @type {{ items: import('./lib/registry.mjs').RegistryItem[] }} */
const { items: components } = JSON.parse(await readFile('registry.json', 'utf8'));
const needed = components.flatMap(({ dependencies = [] }) => dependencies)[0] ?? '';
const published = await onNpm(needed);
const tarball = published ? null : await readFile(resolve('.artifacts', `recstead-${manifest.version}.tgz`));
const temp = await realpath(await mkdtemp(join(tmpdir(), 'recstead-registry-')));
const app = join(temp, 'app');

/** @type {{ name: string; type: string; body: Buffer; model: unknown; key: string | undefined }[]} */
const transcriptions = [];
/** What reached the AI Gateway of the AI SDK. @type {{ type: string; audio: string; model: unknown; key: string | undefined }[]} */
const gateway = [];
/** How many requests ended before the speech service had answered. */
let abandoned = 0;
/** Hold the answer back until this settles. */
let patience = Promise.resolve();
/** Whether the speech service refuses. */
let broken = false;
/** Hold the gateway's answer back until this settles. */
let gatewayWaits = Promise.resolve();
let release = () => {};
/** The keys that the gateway refuses. Each application there has one of its own. @type {Set<string | undefined>} */
const refused = new Set();
// One server for what is missing outside the applications. To them it is the speech service, and the AI Gateway. To npm it
// is a registry that already has this version of the package, and that sends every other request on.
const outside = createServer((request, response) => {
  void (async () => {
    if (tarball && request.url === '/recstead') {
      const dist = { tarball: `${address}/recstead.tgz`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`, shasum: createHash('sha1').update(tarball).digest('hex') };
      const published = { ...manifest, scripts: {}, devDependencies: {}, dist };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ name: 'recstead', 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: published } }));
    } else if (tarball && request.url === '/recstead.tgz') response.end(tarball);
    else if (request.url === '/v1/audio/transcriptions') {
      const form = await new Response(await bodyOf(request), { headers: { 'Content-Type': request.headers['content-type'] ?? '' } }).formData();
      const file = form.get('file');
      assert(file instanceof File);
      transcriptions.push({ name: file.name, type: file.type, body: Buffer.from(await file.arrayBuffer()), model: form.get('model'), key: request.headers.authorization });
      response.once('close', () => { if (!response.writableEnded) abandoned += 1; });
      await patience;
      response.writeHead(broken ? 500 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ text: `Recording ${transcriptions.length}.` }));
    } else if (request.url === '/v4/ai/transcription-model') {
      /** @type {{ audio: string; mediaType: string }} */
      const { audio, mediaType } = JSON.parse((await bodyOf(request)).toString());
      const { authorization } = request.headers;
      gateway.push({ type: mediaType, audio, model: request.headers['ai-model-id'], key: authorization });
      if (authorization === 'Bearer notes-key') await gatewayWaits;
      response.writeHead(refused.has(authorization) ? 401 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(refused.has(authorization) ? { error: { message: 'The key is wrong', type: 'authentication_error' } } : { text: `Recording ${sentWith(authorization).length}.`, segments: [], warnings: [] }));
    } else { response.writeHead(302, { Location: `https://registry.npmjs.org${request.url}` }); response.end(); }
  })();
});
/** @param {string | undefined} key */
const sentWith = key => gateway.filter(sent => sent.key === key);
const address = await listen(outside);
/** Next.js runs this file first. The gateway is elsewhere here. */
const GATEWAY = `import { createGateway } from 'ai';
export function register() { globalThis.AI_SDK_DEFAULT_PROVIDER = createGateway({ baseURL: '${address}/v4/ai' }); }
`;
const env = { ...process.env, npm_config_registry: published ? 'https://registry.npmjs.org/' : `${address}/`, npm_config_audit: 'false', npm_config_fund: 'false', npm_config_loglevel: 'error', NEXT_TELEMETRY_DISABLED: '1',
  OPENAI_BASE_URL: `${address}/v1`, OPENAI_API_KEY: 'stand-in-key',
  // Files for a graphics card on a server, which the speech model in the browser cannot use.
  ONNXRUNTIME_NODE_INSTALL: 'skip',
  // The shadcn command commits each new application. Whoever signs their commits would be asked for a passphrase, and nobody answers here.
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false' };
/** @type {import('node:child_process').ChildProcess[]} */
const servers = [];
/** @type {import('@playwright/test').Browser[]} */
const browsers = [];
/** Commands that have not ended yet. @type {Set<import('node:child_process').ChildProcess>} */
const running = new Set();
/** What goes on beside the main application. @type {Promise<unknown>[]} */
const beside = [];
let over = false;
try {
  // npm cannot answer the outside server's requests while this process waits, so every command runs beside it.
  const shadcn = (/** @type {string[]} */ args, cwd = app, settings = {}) => npm(['exec', '--yes', '--', 'shadcn@latest', ...args], cwd, settings);
  const create = async (/** @type {string} */ name, /** @type {string[]} */ ...options) => {
    // It names its temporary folder after the time, so two that start together would want the same one.
    const TMPDIR = join(temp, `${name}-temporary`);
    await mkdir(TMPDIR);
    await shadcn(['init', '--defaults', ...options, '--yes', '--name', name, '--no-monorepo', '--silent'], temp, { TMPDIR });
  };
  const files = await registryFiles(process.cwd());
  /** What the command names: a component on GitHub, or a file. */
  const item = async (/** @type {string} */ name) => {
    if (repository) return `${repository}/${name}#${commit}`;
    const path = join(temp, `${name}.json`);
    await writeFile(path, JSON.stringify(files[name]));
    return path;
  };
  const [voiceInput, voiceRecorder, route, routeForAiSdk, silence, speech, dictation] = await Promise.all(['voice-input', 'voice-recorder', 'transcribe-route', 'transcribe-route-ai-sdk', 'use-silence', 'transcribe-in-browser', 'assistant-ui-dictation'].map(item));
  // The pages' code, with nothing changed.
  const pages = await Promise.all(['components/voice-input', 'components/voice-recorder', 'recipes/shadcn-chat', 'recipes/transcribe', 'recipes/stop-on-silence', 'recipes/transcribe-in-browser', 'recipes/assistant-ui',
    'compare/react-audio-voice-recorder', 'compare/react-media-recorder', 'compare/react-audio-visualize'].map(name => readFile(`site/${name}.md`, 'utf8')));
  const blocks = pages.flatMap(page => codeBlocks(page.replaceAll('\r\n', '\n'))).map(({ code }) => code);
  const block = (/** @type {string} */ part) => {
    // One line can be a block of its own, and also be in others.
    const found = blocks.find(code => code.trim() === part) ?? blocks.find(code => code.includes(part));
    assert(found, `No page has code with ${part}`);
    return found;
  };
  // What a reader of the page for shadcn's chats installs.
  const forChats = await Promise.all([...(pages[2] ?? '').matchAll(/npx shadcn@latest add (?:trigger-xyz\/recstead\/)?([\w-]+)/g)].map(([command, name = '']) => command.includes('/') ? item(name) : name));
  assert.equal(forChats.length, 3);
  // Each library has a button of its own, with props of its own.
  const variants = Promise.all(['radix', 'aria', 'ui-sdk'].map(async base => {
    await create(base, '--base', base);
    const folder = join(temp, base);
    await shadcn(['add', ...forChats, voiceRecorder ?? '', '--yes'], folder);
    const promptInput = block('export function PromptInput(');
    await writeFile(join(folder, 'components/prompt-input.tsx'), base === 'aria' ? promptInput.replace(' disabled=', ' isDisabled=') : promptInput);
    await npm(['exec', '--', 'tsc', '--noEmit'], folder);
  }));
  const template = useChatbotTemplate();
  const starter = useStarter();
  beside.push(variants, template, starter);
  // A failure of these is reported below, also when something else has failed first.
  for (const other of beside) other.catch(() => {});

  /** shadcn's own chatbot, with the change that its page describes. */
  async function useChatbotTemplate() {
    const folder = join(temp, 'chatbot');
    await run('git', ['clone', '--quiet', '--depth', '1', 'https://github.com/shadcn-ui/chatbot-template.git', folder], temp);
    // Whoever has no pnpm gets the same with npm.
    await Promise.all(['pnpm-lock.yaml', 'pnpm-workspace.yaml'].map(file => rm(join(folder, file), { force: true })));
    await npm(['install'], folder);
    // shadcn wants to replace the template's own button. The page says no to that, and nobody can answer here.
    await shadcn(['add', voiceInput ?? '', routeForAiSdk ?? '', '--yes', '--overwrite'], folder);
    await run('git', ['checkout', '--quiet', '--', 'components/ui/button.tsx'], folder);
    const form = join(folder, 'components/prompt-form.tsx');
    const original = await readFile(form, 'utf8');
    const [before = ''] = /<InputGroupAddon align="block-end"[^]*?<\/InputGroupAddon>/.exec(original) ?? [];
    const row = block('<ModelSelect');
    /** The lines of the row, without the ones that differ on purpose. @param {string} code */
    const rest = code => code.split('\n').map(line => line.trim()).filter(line => line && !/^className="ml-auto"$/.test(line));
    const [addition = ''] = /<div className="flex[^]*?<VoiceInput[^]*?\/>\n/.exec(row) ?? [];
    assert.deepEqual(rest(row.replace(addition, '').replace(' className="flex-wrap"', '').replace(/<\/div>\n(?=<\/InputGroupAddon>)/, '')), rest(before), 'The template has changed. The page has to replace its new code.');
    await writeFile(form, original.replace(before, () => row).replace(/^import /m, `${block("import { VoiceInput } from '@/components/voice-input';")}import `));
    // The gateway is elsewhere here. Its key comes from the variable that the command has added.
    const settings = join(folder, '.env.local');
    const added = await readFile(settings, 'utf8');
    assert.match(added, /^AI_GATEWAY_API_KEY=/m);
    await writeFile(settings, added.replace(/^AI_GATEWAY_API_KEY=.*$/m, 'AI_GATEWAY_API_KEY=stand-in-key'));
    await writeFile(join(folder, 'instrumentation.ts'), GATEWAY);
    await npm(['run', 'typecheck'], folder);
    await npm(['run', 'lint', '--', '--max-warnings', '0'], folder);
    await npm(['run', 'build'], folder);
    const { origin, log } = await serve(folder);
    const key = 'Bearer stand-in-key';
    const browser = await openBrowser();
    const page = await browser.newPage();
    /** @type {string[]} */
    const problems = [];
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
    await page.goto(origin);
    const field = page.getByPlaceholder('Send a message');
    const button = (/** @type {string} */ name) => page.getByRole('button', { name, exact: true });
    const speak = async () => {
      await button('Start voice input').click();
      await button('Insert as text').waitFor();
      await page.waitForTimeout(600);
    };
    await field.fill('Dear assistant,');
    // On a phone the row is so full that the voice input and the send button get a line of their own.
    for (const { width, ownLine, text } of [{ width: 1280, ownLine: false, text: 'Dear assistant, Recording 1.' }, { width: 360, ownLine: true, text: 'Dear assistant, Recording 1. Recording 2.' }]) {
      await page.setViewportSize({ width, height: 720 });
      await speak();
      const [box, menu, ...controls] = await Promise.all([page.locator('form'), page.locator('form button').first(), button('Cancel voice input'), button('Insert as text'), button('Send message')].map(async part => {
        const { x, y, width, height } = await part.boundingBox() ?? assert.fail('A part of the chat box is not visible.');
        return { left: x, right: x + width, top: y, bottom: y + height, middle: Math.round(y + height / 2) };
      }));
      assert(box && menu);
      const places = [menu, ...controls];
      assert(places.every((one, index) => places.slice(index + 1).every(other => one.right <= other.left || one.bottom <= other.top)), `At ${width} pixels nothing may cover anything.`);
      assert(controls.every(({ left, right }) => left >= box.left && right <= box.right), `At ${width} pixels everything must be inside the chat box.`);
      assert(box.right - (controls.at(-1)?.right ?? 0) < 16, `At ${width} pixels the send button must stay on the right.`);
      assert.deepEqual(controls.map(({ middle }) => middle === controls[0]?.middle), [true, true, true], `At ${width} pixels the buttons must be in one line.`);
      assert.equal(controls.every(({ top }) => top >= menu.bottom), ownLine, `At ${width} pixels the buttons must be ${ownLine ? 'below' : 'beside'} the menu.`);
      await button('Insert as text').click();
      await waitFor(async () => await field.inputValue() === text, `The chatbot's text field must hold "${text}".`);
    }
    // Without a Content-Length, as after some proxies, and what the other engines record.
    for (const file of ['chromium-sound.webm', 'firefox-sound.ogg', 'webkit-sound.m4a']) {
      const pieces = Readable.toWeb(Readable.from([await readFile(`tests/fixtures/recordings/${file}`)]));
      const answered = await fetch(`${origin}/api/transcribe`, Object.assign({ method: 'POST', body: /** @type {ReadableStream} */ (pieces) }, { duplex: 'half' }));
      assert.deepEqual([answered.status, await answered.json()], [200, { text: `Recording ${sentWith(key).length}.` }]);
    }
    assert.deepEqual(sentWith(key).map(({ type }) => type), ['audio/webm', 'audio/webm', 'audio/webm', 'audio/ogg', 'audio/mp4'], 'The AI SDK must recognize what each engine records.');
    for (const { audio, model } of sentWith(key)) assert.deepEqual([audio.length > 500, model], [true, 'openai/gpt-transcribe']);
    assert.deepEqual(problems, [], 'The chatbot must not report errors.');

    // The gateway refuses. The log says why, and does not say what the user said.
    refused.add(key);
    await speak();
    await button('Insert as text').click();
    await button('Try again').waitFor();
    await waitFor(async () => /Transcription failed GatewayAuthenticationError 401$/m.test(log()), 'The server must log why.');
    const spoken = sentWith(key).at(-1)?.audio ?? '';
    assert(spoken.length > 500 && !log().includes(spoken.slice(100, 140)), 'The recording must not be in the log.');
    await browser.close();
  }

  /** The starter, as somebody has it who copies its folder. */
  async function useStarter() {
    const folder = join(temp, 'voice-notes');
    await cp('templates/voice-notes', folder, { recursive: true });
    await npm(['install'], folder);
    await writeFile(join(folder, 'instrumentation.ts'), GATEWAY);
    await npm(['run', 'typecheck'], folder);
    await npm(['run', 'build'], folder);
    const [password, key] = ['a stand-in: pässword', 'Bearer notes-key'];
    const { origin } = await serve(folder, { NOTES_PASSWORD: password, AI_GATEWAY_API_KEY: 'notes-key' });
    // Nobody without the password gets in, and least of all to the route that costs money.
    for (const path of ['/', '/api/transcribe', '/icon.svg/anything']) for (const credentials of ['', 'me:wrong', `me:${password} `, password]) {
      const headers = new Headers(credentials ? [['Authorization', `Basic ${Buffer.from(credentials).toString('base64')}`]] : []);
      assert.equal((await fetch(origin + path, { method: path.startsWith('/api') ? 'POST' : 'GET', headers })).status, 401, `${path} with "${credentials}"`);
    }
    for (const path of ['/manifest.webmanifest', '/icon.svg', '/apple-icon.png']) assert.equal((await fetch(origin + path)).status, 200, path);
    // A browser adds the password also to what another site sends. During development there is none, and other sites are still refused.
    const { origin: inDevelopment } = await serve(folder, { NOTES_PASSWORD: '' }, 'dev');
    for (const [at, own] of /** @type {const} */ ([[origin, { Authorization: `Basic ${Buffer.from(`me:${password}`).toString('base64')}` }], [inDevelopment, {}]]))
      for (const [from, status] of /** @type {const} */ ([['cross-site', 403], ['same-site', 403], ['', 403], ['same-origin', 413]]))
        assert.equal((await fetch(`${at}/api/transcribe`, { method: 'POST', headers: { ...own, ...from && { 'Sec-Fetch-Site': from } } })).status, status, `A request from "${from}"`);
    const browser = await openBrowser();
    const context = await browser.newContext({ httpCredentials: { username: 'me', password }, permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    /** @type {string[]} */
    const problems = [];
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
    page.on('dialog', dialog => dialog.accept());
    const button = (/** @type {string} */ name) => page.getByRole('button', { name, exact: true });
    const [copy, remove] = [/^Copy the text of /, /^Delete the note of /].map(name => page.getByRole('button', { name }).first());
    const notes = page.getByRole('listitem');
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    const said = (/** @type {RegExp} */ words, tab = page) => tab.getByRole('status').filter({ hasText: words });
    /** One for each deleted note, because two of them can be from the same minute. */
    const deletions = page.getByRole('log').getByText(/^The note of .+ is deleted\.$/);
    const record = async () => {
      await button('Record').click();
      await button('Stop recording').waitFor();
      await page.waitForTimeout(1_000);
      await button('Save').click();
    };
    await page.goto(origin);
    await page.getByText('No notes yet.').waitFor();
    await record();
    await page.getByText('Recording 1.').waitFor();
    await copy?.click();
    await waitFor(async () => await page.evaluate(() => navigator.clipboard.readText()) === 'Recording 1.', 'The text must be copied.');
    // The note is there after a visit, and plays.
    await page.reload();
    await page.getByText('Recording 1.').waitFor();
    assert.equal(sentWith(key).length, 1);
    await waitFor(() => page.locator('li audio').evaluate(async player => {
      const audio = /** @type {HTMLAudioElement} */ (player);
      if (audio.paused) { audio.muted = true; await audio.play(); }
      return audio.currentTime > 0.1;
    }), 'The note must play.');
    assert.deepEqual(problems, [], 'The starter must not report errors.');
    // If the gateway refuses, the note is kept and can be written down later.
    refused.add(key);
    await record();
    await button('Write it down').waitFor();
    await page.reload();
    refused.delete(key);
    await button('Write it down').click();
    await page.getByText('Recording 3.').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.closest('li')?.innerText.includes('Recording 3.')), true, 'The keyboard must stay with the note.');
    for (const { audio, model } of sentWith(key)) assert.deepEqual([audio.length > 500, model], [true, 'openai/gpt-transcribe']);
    for (const left of [1, 0]) {
      const address = await notes.first().locator('audio').getAttribute('src') ?? '';
      await remove?.click();
      await waitFor(async () => await notes.count() === left, 'The note must go.');
      assert.equal(await page.evaluate(address => fetch(address).then(() => 'kept', () => 'released'), address), 'released', 'The sound of a deleted note must be released.');
      assert.equal(await focused(), 'Notes', 'The keyboard must keep its place.');
    }
    // Deleted in another tab while the text is on its way, it does not come back.
    gatewayWaits = new Promise(done => { release = () => done(undefined); });
    await record();
    await waitFor(async () => sentWith(key).length === 4, 'The recording must be sent.');
    /** @param {'clear' | 'count'} work */
    const inStorage = work => page.evaluate(work => new Promise(done => {
      const opening = indexedDB.open('voice-notes', 1);
      opening.onsuccess = () => {
        const transaction = opening.result.transaction('notes', 'readwrite');
        const request = transaction.objectStore('notes')[work]();
        transaction.oncomplete = () => { opening.result.close(); done(request.result); };
      };
    }), work);
    await inStorage('clear');
    await remove?.focus();
    release();
    await page.getByText('No notes yet.').waitFor();
    assert.equal(await inStorage('count'), 0, 'A deleted note must not come back.');
    assert.deepEqual([await focused(), await deletions.count()], ['Notes', 3], 'Nobody may lose their place because of another tab, and people hear of it.');
    // A text that cannot be stored is not shown as if it were, and people can try again.
    /** @param {'put' | 'delete'} method What the storage refuses until the function that this returns is called. */
    const refuse = async method => {
      const native = await page.evaluateHandle(method => {
        const native = IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method] = () => { throw new DOMException('The storage refuses', 'UnknownError'); };
        return native;
      }, method);
      return () => native.evaluate((native, method) => { Object.assign(IDBObjectStore.prototype, { [method]: native }); }, method);
    };
    gatewayWaits = new Promise(done => { release = () => done(undefined); });
    await record();
    await waitFor(async () => sentWith(key).length === 5, 'The recording must be sent.');
    const allowText = await refuse('put');
    release();
    await button('Write it down').waitFor();
    assert.equal(await said(/^The note of .+ could not be written down\.$/).count(), 1);
    await allowText();
    await button('Write it down').click();
    await page.getByText('Recording 6.').waitFor();
    await remove?.click();
    await page.getByText('No notes yet.').waitFor();
    // Two tabs write down the same note. The first words stay, also when the later answer has none. Spaces are no words.
    for (const [first, second, kept] of [['Words from the other tab.', '', 'Words from the other tab.'], ['  \n', ' Late words.\n', 'Late words.']]) {
      let answerLate = () => {};
      /** @type {Promise<void>} */
      const later = new Promise(done => { answerLate = done; });
      await page.route('**/api/transcribe', async route => { await later; await route.fulfill({ json: { text: second } }); });
      await record();
      await page.getByText('Writing it down…').waitFor();
      const other = await context.newPage();
      await other.route('**/api/transcribe', route => route.fulfill({ json: { text: first } }));
      await other.goto(origin);
      await other.getByRole('button', { name: 'Write it down' }).click();
      await other.getByText(first?.trim() || 'Nothing was said.', { exact: true }).waitFor();
      assert.equal(await said(first?.trim() ? /^The note of .+ is written down\.$/ : /^The note of .+ has no words\.$/, other).count(), 1);
      answerLate();
      await page.getByText(kept ?? '', { exact: true }).waitFor();
      await other.reload();
      await other.getByText(kept ?? '', { exact: true }).waitFor();
      await other.close();
      await page.unroute('**/api/transcribe');
      await remove?.click();
      await page.getByText('No notes yet.').waitFor();
    }
    // What another tab has done in the meantime is seen before the recording is sent again.
    let sent = 0;
    await page.route('**/api/transcribe', async route => { sent += 1; await route.fulfill({ status: 502, json: {} }); });
    const other = await context.newPage();
    await other.route('**/api/transcribe', route => route.fulfill({ json: { text: 'Words from the other tab.' } }));
    for (const left of [1, 0]) {
      await record();
      await button('Write it down').waitFor();
      if (left === 1) {
        await other.goto(origin);
        await other.getByRole('button', { name: 'Write it down' }).click();
        await other.getByText('Words from the other tab.', { exact: true }).waitFor();
      } else await inStorage('clear');
      const gone = await deletions.count();
      await button('Write it down').click();
      await (left === 1 ? page.getByText('Words from the other tab.', { exact: true }) : page.getByText('No notes yet.')).waitFor();
      assert.deepEqual([await notes.count(), await deletions.count() - gone, sent], [left, 1 - left, 2 - left]);
      if (left === 1) { await remove?.click(); await page.getByText('No notes yet.').waitFor(); }
      assert.equal(await focused(), 'Notes');
    }
    await other.close();
    await page.unroute('**/api/transcribe');
    // A server that never answers. After two minutes each note offers to try again, and then says for itself how that went.
    await page.evaluate(() => {
      const { timeout } = AbortSignal;
      /** @type {(() => void)[]} */
      const waiting = [];
      AbortSignal.timeout = milliseconds => {
        if (milliseconds !== 120_000) return timeout.call(AbortSignal, milliseconds);
        const controller = new AbortController();
        waiting.push(() => controller.abort(new DOMException('Too late', 'TimeoutError')));
        return controller.signal;
      };
      Object.assign(window, { giveUp: () => { for (const end of waiting.splice(0)) end(); AbortSignal.timeout = timeout; } });
    });
    await page.route('**/api/transcribe', () => {});
    await record();
    await button('Record').waitFor();
    await record();
    await waitFor(async () => await page.getByText('Writing it down…').count() === 2, 'Both notes must be sent.');
    await page.evaluate(() => /** @type {{ giveUp: () => void }} */ (/** @type {unknown} */ (window)).giveUp());
    await waitFor(async () => await button('Write it down').count() === 2, 'Both notes must offer to try again.');
    assert.equal(await said(/could not be written down\.$/).count(), 2);
    await page.unroute('**/api/transcribe');
    await page.route('**/api/transcribe', route => route.fulfill({ json: { text: 'At last.' } }));
    for (const left of [1, 0]) {
      await button('Write it down').first().click();
      await waitFor(async () => await button('Write it down').count() === left && await page.getByText('At last.').count() === 2 - left, 'The note must be written down.');
      assert.equal(await said(/^The note of .+ is written down\.$/).count(), 2 - left);
    }
    await page.unroute('**/api/transcribe');
    for (const left of [1, 0]) {
      await remove?.click();
      await waitFor(async () => await notes.count() === left, 'The note must go.');
    }
    // Discarded while it is being stored, a note is neither kept nor sent.
    await page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = function (...given) {
        // As long as somebody asks for something, a transaction stays open.
        const end = performance.now() + 1_000;
        const ask = () => { if (performance.now() < end) this.count().onsuccess = ask; };
        ask();
        document.body.dataset.storage = 'busy';
        this.transaction.addEventListener('complete', () => { document.body.dataset.storage = 'done'; });
        return put.apply(this, given);
      };
    });
    const discard = async () => {
      await record();
      await page.locator('body[data-storage=busy]').waitFor();
      await button('Discard recording').click();
      await button('Record').waitFor();
      await page.locator('body[data-storage=done]').waitFor();
    };
    await discard();
    await waitFor(async () => await inStorage('count') === 0, 'What was discarded must not be kept.');
    await page.getByText('No notes yet.').waitFor();
    // If it cannot be deleted again, it is there for everyone to see.
    const allowDeleting = await refuse('delete');
    await discard();
    const alert = page.getByRole('alert').filter({ hasText: 'The note could not be deleted.' });
    await alert.waitFor();
    assert.deepEqual([await notes.count(), await inStorage('count')], [1, 1]);
    await allowDeleting();
    await remove?.click();
    await page.getByText('No notes yet.').waitFor();
    assert.deepEqual([await alert.count(), await inStorage('count')], [0, 0]);
    assert.equal(sentWith(key).length, 6, 'What was discarded must not be sent.');
    await browser.close();
  }

  /** The speech model in the browser, the real one, with somebody who really speaks into the microphone. @param {string} origin */
  async function useSpeechModel(origin) {
    const speaker = join(temp, 'hurry.wav');
    await copyFile('tests/fixtures/speech/hurry.wav', speaker);
    const listener = await (await openBrowser(`--use-file-for-fake-audio-capture=${speaker}%noloop`)).newPage();
    /** @type {string[]} */
    const failures = [];
    listener.on('pageerror', error => failures.push(error.message));
    /** @type {Set<string>} */
    const others = new Set();
    /** @type {string[]} */
    const posted = [];
    listener.on('request', request => {
      const { origin: from, hostname } = new URL(request.url());
      if (from !== origin && hostname) others.add(hostname);
      if (request.method() !== 'GET') posted.push(request.url());
    });
    await listener.goto(`${origin}/private`);
    const download = listener.getByRole('button', { name: 'Turn on voice input (85 MB)' });
    const begin = listener.getByRole('button', { name: 'Start voice input' });
    const insert = listener.getByRole('button', { name: 'Insert as text' });
    // A visitor who leaves in the middle of the download does not have the model, and one who has waited is not asked again.
    await listener.route('**/decoder_model_merged_quantized.onnx', route => route.request().headers().range ? route.continue() : route.abort());
    await download.click();
    await listener.getByRole('button', { name: 'The download failed. Try again' }).waitFor({ timeout: 300_000 });
    await listener.unroute('**/decoder_model_merged_quantized.onnx');
    await listener.reload();
    await download.click();
    await begin.waitFor({ timeout: 300_000 });
    await listener.reload();
    await begin.click();
    await insert.waitFor();
    await listener.waitForTimeout(6_000);
    await insert.click();
    const written = listener.getByRole('textbox', { name: 'Message' });
    await waitFor(async () => await written.inputValue() !== '', 'The speech model must write what it has heard.', 60_000);
    assert.match(await written.inputValue(), /in such a hurry to come to you.+left your door open/i);
    assert.deepEqual(posted, [], 'The recording must not go to the server.');
    assert.deepEqual([...others].filter(host => !/^(?:huggingface\.co|(?:[\w.-]+\.)?hf\.co)$/.test(host)), [], 'Only the model may come from elsewhere.');
    assert(others.size > 0);
    assert.deepEqual(failures, [], 'The application must not report errors.');
  }

  await create('app');
  const read = (/** @type {string} */ path) => readFile(join(app, path), 'utf8');
  // What assistant-ui's own guide asks for.
  await writeFile(join(app, 'components.json'), JSON.stringify({ ...JSON.parse(await read('components.json')), registries: { '@assistant-ui': 'https://r.assistant-ui.com/styles/{style}/{name}.json' } }));
  // As on the pages: one command after the other.
  for (const name of [voiceInput, route, voiceRecorder, silence, speech, 'input-group', '@assistant-ui/thread', dictation]) await shadcn(['add', name ?? '', '--yes']);
  for (const [installed, source] of [['components/voice-input.tsx', 'voice-input.tsx'], ['components/voice-recorder.tsx', 'voice-recorder.tsx'], ['components/live-waveform.tsx', 'live-waveform.tsx'], ['hooks/use-silence.ts', 'use-silence.ts'],
    ['lib/transcribe-in-browser.ts', 'transcribe-in-browser.ts'], ['lib/speech-worker.ts', 'speech-worker.ts'], ['lib/dictation-adapter.ts', 'dictation-adapter.ts'],
    ['app/api/transcribe/route.ts', 'transcribe-route.ts']]) {
    assert.equal((await read(installed ?? '')).trim(), (await readFile(`registry/${source}`, 'utf8')).replaceAll('\r\n', '\n').trim(), `${installed} must arrive as it is in registry/.`);
  }
  assert.match(await read('.env.local'), /^OPENAI_API_KEY=/m);
  /** @type {{ dependencies: Record<string, string> }} */
  const { dependencies } = JSON.parse(await read('package.json'));
  assert.equal(`recstead@${dependencies.recstead}`, needed);

  // The change that a page suggests for the voice input, in a second copy of it.
  const handsFree = (await read('components/voice-input.tsx')).replace('import { cn }', "import { useSilence } from '@/hooks/use-silence';\nimport { cn }")
    .replace('  function cancel() {', `  ${block('void send()')};\n\n  function cancel() {`);
  assert.match(handsFree, /import \{ useSilence \}[\s\S]*\n {2}useSilence\(recorder/);
  // assistant-ui with the adapter, the message for a failure, and other threads to go to.
  const assistant = block('export default function Assistant').replace("from 'react';", "from 'react';\nimport { Suspense } from 'react';\nimport { DictationProblem } from '@/components/dictation-problem';\nimport { History, Threads } from '@/components/threads';")
    .replace('<Thread />', '<Suspense fallback="Loading the thread">\n        <History />\n        <Thread />\n        <DictationProblem />\n      </Suspense>\n      <Threads />');
  for (const [path, code] of Object.entries({
    'components/hands-free-input.tsx': handsFree,
    'app/page.tsx': block('export default function Composer'),
    'app/chat/page.tsx': block('export default function Chat'),
    'components/prompt-input.tsx': block('export function PromptInput('),
    'app/prompt/page.tsx': `'use client';
import { useState } from 'react';
import { PromptInput } from '@/components/prompt-input';

export default function Page() {
  const [sent, setSent] = useState('');
  return <><p>Sent: {sent}</p><PromptInput onSend={setSent} /></>;
}
`,
    'app/waveform/page.tsx': block('export default function Recorder'),
    'app/notes/page.tsx': block('export default function VoiceNotes'),
    'app/hands-free/page.tsx': block('export default function HandsFree'),
    'app/private/page.tsx': block('export default function PrivateComposer'),
    'app/assistant/page.tsx': assistant,
    'components/dictation-problem.tsx': block('export function DictationProblem'),
    'components/composer-voice-input.tsx': block('export function ComposerVoiceInput'),
    'components/threads.tsx': `'use client';
import { use } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';

export function Threads() {
  const aui = useAui();
  const threads = useAuiState(state => state.threads.threadIds);
  return (
    <nav>
      <button onClick={() => {
        const { id } = aui.threadListItem.getState();
        // The check deletes the thread that is left here, when it wants to.
        Object.assign(window, { deleteThread: () => { aui.threads.item({ id }).delete(); } });
        aui.threads.switchToNewThread();
      }}>Open a new thread</button>
      {threads.map((id, index) => <button key={id} onClick={() => aui.threads.switchToThread(id)}>Open thread {index + 1}</button>)}
      <button onClick={() => aui.threadListItem.delete()}>Delete this thread</button>
    </nav>
  );
}

/** What an application may have to fetch for a thread that it has not shown yet. The check decides how long that takes. */
const histories = new Map<string, Promise<void> | undefined>();
function historyOf(thread: string) {
  if (!histories.has(thread)) histories.set(thread, (globalThis as { slow?: Promise<void> }).slow);
  return histories.get(thread);
}
export function History() {
  const history = historyOf(useAuiState(state => state.threadListItem.id));
  if (history) use(history);
  return null;
}
`,
    // The other way to speak to assistant-ui: our voice input beside its chat box.
    'app/threads/page.tsx': `'use client';
import { Suspense } from 'react';
import { AssistantRuntimeProvider } from '@assistant-ui/react';
import { useChatRuntime } from '@assistant-ui/ai-sdk';
import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import { ComposerVoiceInput } from '@/components/composer-voice-input';
import { History, Threads } from '@/components/threads';

export default function Page() {
  const runtime = useChatRuntime();
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread />
      <Suspense fallback="Loading the thread">
        <History />
        <ComposerVoiceInput />
      </Suspense>
      <Threads />
    </AssistantRuntimeProvider>
  );
}
`,
    // A model that always says the same.
    'app/api/chat/route.ts': `import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';

export function POST() {
  return createUIMessageStreamResponse({
    stream: createUIMessageStream({
      execute({ writer }) {
        writer.write({ type: 'text-start', id: 'answer' });
        writer.write({ type: 'text-delta', id: 'answer', delta: 'I am listening.' });
        writer.write({ type: 'text-end', id: 'answer' });
      },
    }),
  });
}
`,
    // The route for the AI SDK, with the model of a provider's own package.
    'app/api/ai-sdk/route.ts': (await readFile('registry/transcribe-route-ai-sdk.ts', 'utf8')).replace(/^const MODEL = .+$/m, block("from '@ai-sdk/openai'")),
    // What replaces other libraries. Two of those fail as soon as Next.js renders their page on the server.
    'components/audio-recorder.tsx': block('export function AudioRecorder('),
    'components/media-recorder.tsx': block('export function ReactMediaRecorder('),
    'components/audio-visualizer.tsx': block('export function AudioVisualizer('),
    'components/live-audio-visualizer.tsx': block('export function LiveAudioVisualizer('),
    'app/others/page.tsx': `'use client';
import { useState } from 'react';
import { AudioRecorder } from '@/components/audio-recorder';
import { AudioVisualizer } from '@/components/audio-visualizer';
import { LiveAudioVisualizer } from '@/components/live-audio-visualizer';
import { ReactMediaRecorder } from '@/components/media-recorder';

export default function Others() {
  const [blob, setBlob] = useState<Blob>();
  const [live, setLive] = useState<MediaRecorder>();
  const start = async () => {
    const recorder = new MediaRecorder(await navigator.mediaDevices.getUserMedia({ audio: true }));
    recorder.start();
    setLive(recorder);
  };
  return (
    <>
      <AudioRecorder onRecordingComplete={setBlob} onNotAllowedOrFound={error => console.error(error.name)} />
      <ReactMediaRecorder audio onStop={(_url, blob) => setBlob(blob)} render={({ status }) => <p>{status}</p>} />
      {blob && <AudioVisualizer blob={blob} width={300} height={40} />}
      {live ? <LiveAudioVisualizer mediaRecorder={live} /> : <button onClick={() => void start()}>Listen</button>}
    </>
  );
}
`,
    // With this, Next.js hides a page that the user leaves, and shows the same page again when they return.
    'next.config.ts': 'const nextConfig = { cacheComponents: true, partialPrefetching: true };\nexport default nextConfig;\n',
  })) {
    await mkdir(dirname(join(app, path)), { recursive: true });
    await writeFile(join(app, path), code);
  }
  await npm(['install', 'ai@latest', '@ai-sdk/react@latest', '@ai-sdk/openai@latest', '@assistant-ui/ai-sdk@latest'], app);
  await npm(['exec', '--', 'eslint', '.', '--max-warnings', '0'], app);
  await npm(['exec', '--', 'next', 'build'], app);

  const { origin } = await serve(app);
  const model = useSpeechModel(origin);
  beside.push(model);
  model.catch(() => {});
  const browser = await openBrowser();
  const page = await browser.newPage();
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  await page.addInitScript(() => {
    const acquire = MediaDevices.prototype.getUserMedia;
    /** @type {MediaStreamTrack[]} */
    const tracks = [];
    Object.assign(window, { capturedTracks: tracks });
    MediaDevices.prototype.getUserMedia = async function (/** @type {MediaStreamConstraints | undefined} */ constraints) {
      const stream = await acquire.call(this, constraints); tracks.push(...stream.getTracks()); return stream;
    };
  });
  const live = () => page.evaluate(() => /** @type {{ capturedTracks: MediaStreamTrack[] }} */ (/** @type {unknown} */ (window)).capturedTracks.filter(track => track.readyState === 'live').length);
  const button = (/** @type {string} */ name) => page.getByRole('button', { name, exact: true });
  const field = page.getByRole('textbox', { name: 'Message' });
  const speak = async () => {
    await button('Start voice input').click();
    await button('Insert as text').waitFor();
    await page.waitForTimeout(600);
  };
  const shows = (/** @type {string} */ text) => waitFor(async () => await field.inputValue() === text, `The text field must hold "${text}".`);
  /** Go to another page as a link does, without loading a new document. */
  const visit = async (/** @type {string} */ path) => {
    await page.evaluate(path => { /** @type {{ next: { router: { push: (path: string) => void } } }} */ (/** @type {unknown} */ (window)).next.router.push(path); }, path);
    await page.waitForURL(origin + path);
  };

  await page.goto(origin);
  await field.fill('Dear team,');
  await speak();
  await button('Insert as text').click();
  await shows('Dear team, Recording 1.');
  const [first] = transcriptions;
  assert(first && first.body.length > 500);
  assert.deepEqual([first.name, first.type, first.model, first.key], ['recording.webm', 'audio/webm', 'gpt-transcribe', 'Bearer stand-in-key']);
  assert.equal(await live(), 0, 'The microphone must be released.');

  // Leave the page while it records, then while it transcribes. It comes back with its text and ready to record.
  await speak();
  await visit('/chat');
  await waitFor(async () => await live() === 0, 'Leaving the page must release the microphone.');
  await visit('/');
  await button('Start voice input').waitFor();
  await speak();
  /** @type {() => void} */
  let answer = () => {};
  patience = new Promise(done => { answer = () => done(undefined); });
  await button('Insert as text').click();
  await waitFor(async () => transcriptions.length === 2, 'The second recording must be sent.');
  assert.equal(abandoned, 0);
  await visit('/chat');
  await waitFor(async () => abandoned === 1, 'Leaving the page must end the request to the speech service.');
  answer();
  await visit('/');
  await button('Start voice input').waitFor();
  await shows('Dear team, Recording 1.');

  // The chat of the AI SDK, and the route that uses its transcribe().
  await visit('/chat');
  await speak();
  await button('Insert as text').click();
  await shows('Recording 3.');
  const answered = await fetch(`${origin}/api/ai-sdk`, { method: 'POST', body: new Uint8Array(first.body) });
  assert.deepEqual([answered.status, await answered.json()], [200, { text: 'Recording 4.' }]);
  assert(transcriptions[3]?.body.equals(first.body));
  // A browser gets its answer, although it cannot send all of this.
  for (const route of ['transcribe', 'ai-sdk']) {
    const status = await page.evaluate(async route => (await fetch(`/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: new Blob([new Uint8Array(12 * 1024 * 1024)]), signal: AbortSignal.timeout(10_000) })).status, route);
    assert.equal(status, 413, `${route} must refuse what is too large.`);
  }
  assert.match(problems.splice(0).join('\n'), /^(?:Failed to load resource: .*413.*\n?){2}$/);

  // The Prompt Input of shadcn. What was spoken and typed is sent with the Enter key.
  await visit('/prompt');
  await speak();
  await button('Insert as text').click();
  await shows('Recording 5.');
  await field.press('End');
  await page.keyboard.type(' Thanks!');
  await field.press('Enter');
  await page.getByText('Sent: Recording 5. Thanks!').waitFor();
  await shows('');

  // assistant-ui: its own chat box now has its microphone button, and the message says what went wrong.
  await visit('/assistant');
  const message = page.getByRole('textbox', { name: 'Message input' });
  await message.fill('Dear assistant,');
  /** @param {number} count */
  const dictate = async count => {
    await button('Start voice input').click();
    await waitFor(async () => await live() === 1, 'The microphone must be on.');
    await page.waitForTimeout(600);
    await button('Stop voice input').click();
    await waitFor(async () => transcriptions.length === count, 'The recording must be sent.');
    await button('Start voice input').waitFor();
  };
  await dictate(6);
  assert.equal(await message.inputValue(), 'Dear assistant, Recording 6.');
  assert.equal(await live(), 0, 'assistant-ui must leave the microphone off.');
  assert.deepEqual(problems, []);
  broken = true;
  await dictate(7);
  broken = false;
  await page.getByText('The recording could not be transcribed.').waitFor();
  assert.equal(await message.inputValue(), 'Dear assistant, Recording 6.');
  assert.match(problems.splice(0).join('\n'), /Dictation error: network/);
  await button('Start voice input').click();
  await waitFor(async () => await live() === 1, 'The microphone must be on.');
  await page.waitForTimeout(600);
  await visit('/chat');
  await waitFor(async () => await live() === 0, 'Leaving assistant-ui must release the microphone.');
  await visit('/assistant');
  await waitFor(async () => await message.inputValue() === 'Dear assistant, Recording 6. Recording 8.', 'What was said before must be there afterwards.');

  // Several threads. The microphone goes off with its thread, and a text that comes later goes where it was spoken.
  const hold = () => { patience = new Promise(done => { answer = () => done(undefined); }); };
  const holds = (/** @type {string} */ text, /** @type {string} */ reason) => waitFor(async () => await message.inputValue() === text, reason);
  /** Only a thread with a message stays in the list. */
  const send = async (/** @type {string} */ draft) => {
    await message.fill('Hello');
    await message.press('Enter');
    await page.getByText('I am listening.').waitFor();
    await message.fill(draft);
  };
  const record = async () => {
    await button('Start voice input').click();
    await waitFor(async () => await live() === 1, 'The microphone must be on.');
    await page.waitForTimeout(600);
  };
  const isOff = (/** @type {string} */ reason) => waitFor(async () => await live() === 0, reason);
  const leave = async (/** @type {string} */ draft) => {
    await button('Open a new thread').click();
    await holds('', 'A new thread must be open.');
    await isOff('Opening another thread must release the microphone.');
    await message.fill(draft);
  };
  /** Open a new thread that is not there at once. React shows the fallback, and keeps what was there before out of sight. */
  const leaveForSlowThread = async () => {
    await page.evaluate(() => { Object.assign(window, { slow: new Promise(done => { Object.assign(window, { arrive: done }); }) }); });
    await button('Open a new thread').click();
    await page.getByText('Loading the thread').waitFor();
  };
  const arrive = async () => {
    assert(await page.getByText('Loading the thread').isVisible());
    await page.evaluate(() => { /** @type {{ arrive: () => void }} */ (/** @type {unknown} */ (window)).arrive(); });
    await page.getByText('Loading the thread').waitFor({ state: 'hidden' });
  };
  await send('The first thread:');
  hold();
  await record();
  await leave('The second thread:');
  await waitFor(async () => transcriptions.length === 9, 'What was said in the first thread must be sent.');
  answer();
  await button('Open thread 1').click();
  await holds('The first thread: Recording 9.', 'The text must be in the thread where it was spoken.');
  await button('Open a new thread').click();
  await holds('The second thread:', 'The other thread must stay as it was.');
  await send('The second thread:');
  await record();
  await leaveForSlowThread();
  await isOff('A thread that is still loading must release the microphone too.');
  await waitFor(async () => transcriptions.length === 10, 'What was said in the second thread must be sent.');
  // assistant-ui itself complains about messages that React keeps out of sight.
  assert.deepEqual(problems.splice(0).filter(problem => !/^MessageByIndexProvider/.test(problem)), []);
  await arrive();
  await button('Open thread 1').click();
  await holds('The second thread: Recording 10.', 'The text must be in the second thread, which is now the first in the list.');
  // Nobody asks for the text of a thread that is gone.
  await record();
  await button('Delete this thread').click();
  await isOff('Deleting the thread must release the microphone.');
  await page.waitForTimeout(1_000);
  assert.equal(transcriptions.length, 10, 'What was said in a deleted thread must not be sent.');
  // Nor does anybody wait for it when the thread goes later, and React hides the page by then.
  await send('The next thread:');
  hold();
  await record();
  await leave('');
  await waitFor(async () => transcriptions.length === 11, 'What was said in the next thread must be sent.');
  await visit('/chat');
  const before = abandoned;
  await page.evaluate(() => { /** @type {{ deleteThread: () => void }} */ (/** @type {unknown} */ (window)).deleteThread(); });
  await waitFor(async () => abandoned === before + 1, 'Deleting a thread must end its request, also while React hides the page.');
  answer();
  assert.deepEqual(problems.splice(0).filter(problem => !/^MessageByIndexProvider/.test(problem)), []);

  // Our own voice input in its place.
  await visit('/threads');
  await send('The first thread:');
  await speak();
  await leave('The second thread:');
  await send('The second thread:');
  hold();
  await speak();
  await button('Insert as text').click();
  await waitFor(async () => transcriptions.length === 12, 'The recording must be sent.');
  await leaveForSlowThread();
  await holds('', 'A new thread must be open.');
  await message.fill('The third thread:');
  // The text arrives while the voice input still belongs to the thread before.
  const late = page.waitForResponse('**/api/transcribe');
  answer();
  await (await late).finished();
  await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => { setTimeout(done); }); }));
  assert.equal(await message.inputValue(), 'The third thread:', 'A text must not end up in another thread.');
  await arrive();
  await speak();
  await button('Insert as text').click();
  await holds('The third thread: Recording 13.', 'The voice input must go on in the third thread.');
  // React keeps the voice input of the thread before out of sight until the next one is there. Nobody would see that it records.
  await send('The third thread:');
  await speak();
  await leaveForSlowThread();
  await isOff('A thread that is still loading must release the microphone here too.');
  await arrive();
  await button('Start voice input').waitFor();

  // The waveform without the rest.
  await visit('/waveform');
  await button('Record').click();
  await button('Stop').waitFor();
  await waitFor(() => page.locator('canvas:visible').evaluate(canvas => {
    const { width, height } = /** @type {HTMLCanvasElement} */ (canvas);
    // A bar that reaches into the upper third: something was heard.
    const upper = /** @type {HTMLCanvasElement} */ (canvas).getContext('2d')?.getImageData(0, 0, width, Math.round(height / 3));
    return upper?.data.some(value => value > 0) ?? false;
  }), 'The waveform must show the sound.');
  await button('Stop').click();
  await waitFor(async () => await live() === 0, 'Stop must release the microphone.');

  // What replaces other libraries: record, and see the recording.
  await visit('/others');
  await button('Record').click();
  await button('Save').waitFor();
  await page.waitForTimeout(600);
  await button('Save').click();
  await page.locator('svg[width="300"] rect').first().waitFor();
  await waitFor(async () => await live() === 0, 'The recorder must release the microphone.');

  // The recorder. Leaving the page while it plays must end the sound too, although Next.js keeps the page.
  await visit('/notes');
  const review = async () => {
    await button('Record').click();
    await button('Stop recording').waitFor();
    await page.waitForTimeout(1_500);
    await button('Stop recording').click();
    await page.getByRole('slider', { name: 'Position' }).waitFor();
  };
  await review();
  await button('Save').click();
  await button('Record').waitFor();
  assert.equal(await page.locator('audio[controls]').count(), 1, 'The saved note must be on the page.');
  await review();
  await button('Play').click();
  await button('Pause').waitFor();
  const sound = await page.locator('audio:not([controls])').elementHandle();
  await visit('/chat');
  assert.equal(await sound?.evaluate(audio => /** @type {HTMLAudioElement} */ (audio).paused), true, 'Leaving the page must end the sound.');
  await visit('/notes');
  await button('Record').waitFor();
  assert.deepEqual(problems, [], 'The application must not report errors.');
  await browser.close();

  await Promise.all([variants, template, starter, model]);
  const { version: next } = JSON.parse(await read('node_modules/next/package.json'));
  const { version: ai } = JSON.parse(await read('node_modules/ai/package.json'));
  const { version: assistantUi } = JSON.parse(await read('node_modules/@assistant-ui/react/package.json'));
  const { version } = JSON.parse(await read('node_modules/recstead/package.json'));
  console.log(`Components installed from ${repository ? option.slice('--github='.length) : 'this folder'} with recstead ${version} from ${published ? 'npm' : 'the packed tarball'}, built with Next.js ${next}, AI SDK ${ai} and assistant-ui ${assistantUi}, and used in Chromium ${browser.version()}.`);
} finally {
  // After a failure the others may still build or test. Nothing may be deleted under their feet.
  over = true;
  for (const child of running) child.kill();
  await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
  await Promise.allSettled(beside);
  for (const server of servers.filter(({ exitCode }) => exitCode === null)) { const exited = new Promise(done => { server.once('exit', done); }); server.kill(); await exited; }
  outside.closeAllConnections();
  outside.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Whether npm has a version for a range such as recstead@^1.0.0. @param {string} dependency */
async function onNpm(dependency) {
  const [, name, ...lowest] = /^([\w-]+)@\^(\d+)\.(\d+)\.(\d+)$/.exec(dependency) ?? [];
  assert(name, `Cannot read the range in ${dependency}.`);
  const [major = 0, minor = 0, patch = 0] = lowest.map(Number);
  const response = await fetch(`https://registry.npmjs.org/${name}`);
  assert(response.ok, `npm answered ${response.status}.`);
  /** @type {{ versions: Record<string, unknown> }} */
  const { versions } = await response.json();
  // A prerelease does not satisfy the range.
  return Object.keys(versions).filter(version => !version.includes('-')).some(version => {
    const [a = 0, b = 0, c = 0] = version.split('.').map(Number);
    return a === major && (b > minor || (b === minor && c >= patch));
  });
}

/** @param {string[]} args @param {string} cwd @param {Record<string, string>} [settings] */
async function npm(args, cwd, settings) {
  const cli = process.env.npm_execpath;
  assert(cli, 'Run this command through its npm script so npm_execpath is available.');
  await run(process.execPath, [cli, ...args], cwd, settings);
}

/** @param {string} command @param {string[]} args @param {string} cwd @param {Record<string, string>} [settings] */
async function run(command, args, cwd, settings) {
  assert(!over, 'Another part has failed.');
  // Several commands run at once, so each one's output is kept together and shown if it fails.
  const child = spawn(command, args, { cwd, env: { ...env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(child);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output += text; });
  const code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done); }).finally(() => { running.delete(child); });
  assert.equal(code, 0, `${[command, ...args].join(' ')} failed in ${cwd}:\n${output}`);
}

/** Start a Next.js application that has been built, and wait until it answers. `log` is what it has written. @param {string} folder @param {Record<string, string>} settings */
async function serve(folder, settings = {}, command = 'start') {
  assert(!over, 'Another part has failed.');
  const origin = `http://127.0.0.1:${await freePort()}`;
  const server = spawn(process.execPath, [join(folder, 'node_modules/next/dist/bin/next'), command, '-H', '127.0.0.1', '-p', new URL(origin).port], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...settings } });
  servers.push(server);
  let written = '';
  for (const stream of [server.stdout, server.stderr]) stream.setEncoding('utf8').on('data', text => { written += text; process.stdout.write(text); });
  await waitFor(async () => await fetch(origin).catch(() => null) !== null, 'The Next.js server did not start.', 60_000);
  return { origin, log: () => written };
}

/** Chromium with a microphone that beeps, and that nobody has to allow. @param {string[]} options */
async function openBrowser(...options) {
  assert(!over, 'Another part has failed.');
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...options] });
  browsers.push(browser);
  return browser;
}

/** @param {import('node:http').IncomingMessage} request */
async function bodyOf(request) {
  /** @type {Buffer<ArrayBuffer>[]} */
  const parts = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts);
}

/** @param {import('node:http').Server} server */
async function listen(server) {
  await new Promise(done => { server.listen(0, '127.0.0.1', () => done(undefined)); });
  const bound = server.address();
  assert(bound && typeof bound === 'object');
  return `http://127.0.0.1:${bound.port}`;
}

async function freePort() {
  const probe = createServer();
  const { port } = new URL(await listen(probe));
  await new Promise(done => { probe.close(done); });
  return port;
}

/** @param {() => Promise<boolean>} condition @param {string} message @param {number} [ms] */
async function waitFor(condition, message, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await condition()) return;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(message);
}
