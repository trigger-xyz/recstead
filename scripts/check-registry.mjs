import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { codeBlocks } from './lib/docs.mjs';
import { registryFiles } from './lib/registry.mjs';

// Follow the component pages as a reader would, with today's shadcn, Next.js, AI SDK and assistant-ui: create an application,
// add the components with the real command, paste the pages' code, build it and speak into it. The same components must
// also compile on every other library that shadcn can build on, and in the prompt box of AI Elements.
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
/** Hold the answer back until this settles. */
let patience = Promise.resolve();
/** Whether the speech service refuses. */
let broken = false;
// One server for what is missing outside the application. To the application it is the speech service. To npm it is a
// registry that already has this version of the package, and that sends every other request on.
const outside = createServer((request, response) => {
  void (async () => {
    if (tarball && request.url === '/recstead') {
      const dist = { tarball: `${address}/recstead.tgz`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`, shasum: createHash('sha1').update(tarball).digest('hex') };
      const published = { ...manifest, scripts: {}, devDependencies: {}, dist };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ name: 'recstead', 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: published } }));
    } else if (tarball && request.url === '/recstead.tgz') response.end(tarball);
    else if (request.url === '/v1/audio/transcriptions') {
      /** @type {Buffer[]} */
      const parts = [];
      for await (const part of request) parts.push(part);
      const form = await new Response(Buffer.concat(parts), { headers: { 'Content-Type': request.headers['content-type'] ?? '' } }).formData();
      const file = form.get('file');
      assert(file instanceof File);
      transcriptions.push({ name: file.name, type: file.type, body: Buffer.from(await file.arrayBuffer()), model: form.get('model'), key: request.headers.authorization });
      await patience;
      response.writeHead(broken ? 500 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ text: `Recording ${transcriptions.length}.` }));
    } else { response.writeHead(302, { Location: `https://registry.npmjs.org${request.url}` }); response.end(); }
  })();
});
const address = await listen(outside);
const env = { ...process.env, npm_config_registry: published ? 'https://registry.npmjs.org/' : `${address}/`, npm_config_audit: 'false', npm_config_fund: 'false', NEXT_TELEMETRY_DISABLED: '1',
  OPENAI_BASE_URL: `${address}/v1`, OPENAI_API_KEY: 'stand-in-key',
  // Files for a graphics card on a server, which the speech model in the browser cannot use.
  ONNXRUNTIME_NODE_INSTALL: 'skip',
  // The shadcn command commits each new application. Whoever signs their commits would be asked for a passphrase, and nobody answers here.
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false' };
/** @type {import('node:child_process').ChildProcess | undefined} */
let server;
/** @type {import('@playwright/test').Browser | undefined} */
let browser;
try {
  // npm cannot answer the outside server's requests while this process waits, so every command runs beside it.
  const shadcn = (/** @type {string[]} */ args, cwd = app) => npm(['exec', '--yes', '--', 'shadcn@latest', ...args], cwd);
  const create = (/** @type {string} */ name, /** @type {string[]} */ ...options) =>
    shadcn(['init', '--defaults', ...options, '--yes', '--name', name, '--no-monorepo', '--silent'], temp);
  const files = await registryFiles(process.cwd());
  /** What the command names: a component on GitHub, or a file. */
  const item = async (/** @type {string} */ name) => {
    if (repository) return `${repository}/${name}#${commit}`;
    const path = join(temp, `${name}.json`);
    await writeFile(path, JSON.stringify(files[name]));
    return path;
  };
  const [voiceInput, voiceRecorder, route, silence, speech, dictation] = await Promise.all(['voice-input', 'voice-recorder', 'transcribe-route', 'use-silence', 'transcribe-in-browser', 'assistant-ui-dictation'].map(item));
  // The pages' code, with nothing changed.
  const pages = await Promise.all(['components/voice-input', 'components/voice-recorder', 'recipes/stop-on-silence', 'recipes/transcribe-in-browser', 'recipes/assistant-ui', 'compare/react-audio-voice-recorder', 'compare/react-media-recorder',
    'compare/react-audio-visualize'].map(name => readFile(`site/${name}.md`, 'utf8')));
  const blocks = pages.flatMap(page => codeBlocks(page.replaceAll('\r\n', '\n'))).map(({ code }) => code);
  const block = (/** @type {string} */ part) => {
    const found = blocks.find(code => code.includes(part));
    assert(found, `No page has code with ${part}`);
    return found;
  };
  // Each library has a button of its own, with props of its own.
  const variants = Promise.all(['radix', 'aria', 'ui-sdk'].map(async base => {
    await create(base, '--base', base);
    const folder = join(temp, base);
    await shadcn(['add', voiceInput ?? '', voiceRecorder ?? '', '--yes'], folder);
    // AI Elements itself compiles only on this one.
    if (base === 'radix') {
      await shadcn(['add', 'https://elements.ai-sdk.dev/api/registry/prompt-input.json', '--yes'], folder);
      await writeFile(join(folder, 'app/page.tsx'), `'use client';
import { useState } from 'react';
import { PromptInput, PromptInputBody, PromptInputFooter, PromptInputSubmit, PromptInputTextarea } from '@/components/ai-elements/prompt-input';
import { VoiceInput } from '@/components/voice-input';

export default function Page() {
  const [input, setInput] = useState('');
  const insert = (text: string) => setInput(text);
  const send = () => setInput('');
  return (${block('<PromptInputFooter>')});
}
`);
    }
    await npm(['exec', '--', 'tsc', '--noEmit'], folder);
  }));
  // Its failure is reported below, also when something else has failed first.
  variants.catch(() => {});

  await create('app');
  const read = (/** @type {string} */ path) => readFile(join(app, path), 'utf8');
  // What assistant-ui's own guide asks for.
  await writeFile(join(app, 'components.json'), JSON.stringify({ ...JSON.parse(await read('components.json')), registries: { '@assistant-ui': 'https://r.assistant-ui.com/styles/{style}/{name}.json' } }));
  // As on the pages: one command after the other.
  for (const name of [voiceInput, route, voiceRecorder, silence, speech, '@assistant-ui/thread', dictation]) await shadcn(['add', name ?? '', '--yes']);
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
      <button onClick={() => aui.threads.switchToNewThread()}>Open a new thread</button>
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
    'app/api/ai-sdk/route.ts': block("from '@ai-sdk/openai'"),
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

  const origin = `http://127.0.0.1:${await freePort()}`;
  server = spawn(process.execPath, [join(app, 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', new URL(origin).port], { cwd: app, stdio: 'inherit', env });
  await waitFor(async () => (await fetch(origin).catch(() => null))?.ok === true, 'The Next.js server did not start.');
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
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
  await visit('/chat');
  answer();
  await visit('/');
  await button('Start voice input').waitFor();
  await shows('Dear team, Recording 1.');

  // The chat of the AI SDK, and its transcribe() in the other route on the page.
  await visit('/chat');
  await speak();
  await button('Insert as text').click();
  await shows('Recording 3.');
  const answered = await fetch(`${origin}/api/ai-sdk`, { method: 'POST', body: new Uint8Array(first.body) });
  assert.deepEqual([answered.status, await answered.json()], [200, { text: 'Recording 4.' }]);
  assert(transcriptions[3]?.body.equals(first.body));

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
  await dictate(5);
  assert.equal(await message.inputValue(), 'Dear assistant, Recording 5.');
  assert.equal(await live(), 0, 'assistant-ui must leave the microphone off.');
  assert.deepEqual(problems, []);
  broken = true;
  await dictate(6);
  broken = false;
  await page.getByText('The recording could not be transcribed.').waitFor();
  assert.equal(await message.inputValue(), 'Dear assistant, Recording 5.');
  assert.match(problems.splice(0).join('\n'), /Dictation error: network/);
  await button('Start voice input').click();
  await waitFor(async () => await live() === 1, 'The microphone must be on.');
  await page.waitForTimeout(600);
  await visit('/chat');
  await waitFor(async () => await live() === 0, 'Leaving assistant-ui must release the microphone.');
  await visit('/assistant');
  await waitFor(async () => await message.inputValue() === 'Dear assistant, Recording 5. Recording 7.', 'What was said before must be there afterwards.');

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
  await waitFor(async () => transcriptions.length === 8, 'What was said in the first thread must be sent.');
  answer();
  await button('Open thread 1').click();
  await holds('The first thread: Recording 8.', 'The text must be in the thread where it was spoken.');
  await button('Open a new thread').click();
  await holds('The second thread:', 'The other thread must stay as it was.');
  await send('The second thread:');
  await record();
  await leaveForSlowThread();
  await isOff('A thread that is still loading must release the microphone too.');
  await waitFor(async () => transcriptions.length === 9, 'What was said in the second thread must be sent.');
  // assistant-ui itself complains about messages that React keeps out of sight.
  assert.deepEqual(problems.splice(0).filter(problem => !/^MessageByIndexProvider/.test(problem)), []);
  await arrive();
  await button('Open thread 1').click();
  await holds('The second thread: Recording 9.', 'The text must be in the second thread, which is now the first in the list.');
  // Nobody asks for the text of a thread that is gone.
  await record();
  await button('Delete this thread').click();
  await isOff('Deleting the thread must release the microphone.');
  await page.waitForTimeout(1_000);
  assert.equal(transcriptions.length, 9, 'What was said in a deleted thread must not be sent.');

  // Our own voice input in its place.
  await visit('/threads');
  await send('The first thread:');
  await speak();
  await leave('The second thread:');
  await send('The second thread:');
  hold();
  await speak();
  await button('Insert as text').click();
  await waitFor(async () => transcriptions.length === 10, 'The recording must be sent.');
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
  await holds('The third thread: Recording 11.', 'The voice input must go on in the third thread.');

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

  // The speech model in the browser, the real one, with somebody who really speaks into the microphone.
  const speaker = join(temp, 'hurry.wav');
  await copyFile('tests/fixtures/speech/hurry.wav', speaker);
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${speaker}%noloop`] });
  const listener = await browser.newPage();
  /** @type {string[]} */
  const failures = [];
  listener.on('pageerror', error => failures.push(error.message));
  /** @type {Set<string>} */
  const others = new Set();
  listener.on('request', request => { const { origin: from, hostname } = new URL(request.url()); if (from !== origin && hostname) others.add(hostname); });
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
  assert.equal(transcriptions.length, 11, 'The recording must not go to the server.');
  assert.deepEqual([...others].filter(host => !/^(?:huggingface\.co|(?:[\w.-]+\.)?hf\.co)$/.test(host)), [], 'Only the model may come from elsewhere.');
  assert(others.size > 0);
  assert.deepEqual(failures, [], 'The application must not report errors.');
  await variants;
  const { version: next } = JSON.parse(await read('node_modules/next/package.json'));
  const { version: ai } = JSON.parse(await read('node_modules/ai/package.json'));
  const { version: assistantUi } = JSON.parse(await read('node_modules/@assistant-ui/react/package.json'));
  const { version } = JSON.parse(await read('node_modules/recstead/package.json'));
  console.log(`Components installed from ${repository ? option.slice('--github='.length) : 'this folder'} with recstead ${version} from ${published ? 'npm' : 'the packed tarball'}, built with Next.js ${next}, AI SDK ${ai} and assistant-ui ${assistantUi}, and used in Chromium ${browser.version()}.`);
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) { const exited = new Promise(done => server?.once('exit', done)); server.kill(); await exited; }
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

/** @param {string[]} args @param {string} cwd */
async function npm(args, cwd) {
  const cli = process.env.npm_execpath;
  assert(cli, 'Run this command through its npm script so npm_execpath is available.');
  // Several commands run at once, so each one's output is kept together and shown if it fails.
  const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output += text; });
  const code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done); });
  assert.equal(code, 0, `npm ${args.join(' ')} failed in ${cwd}:\n${output}`);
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
