import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { format } from 'node:util';
import test from 'node:test';
import { transform } from 'esbuild';
import { codeBlocks } from '../scripts/lib/docs.mjs';

// What `npx shadcn add trigger-xyz/recstead/...` installs. The browser behavior of the components is tested in
// tests/site, and an installation with the real command in scripts/check-registry.mjs.

const readText = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
/** The program without its layout, comments and quote style. */
const program = async code => (await transform(code, { loader: 'ts', minify: true })).code;

test('the registry lists every component file, for this version of the package', async () => {
  const { items } = JSON.parse(await readText('registry.json'));
  const { name, version } = JSON.parse(await readText('package.json'));
  const listed = items.flatMap(item => item.files.map(file => file.path));
  assert.deepEqual([...new Set(listed)].sort(), (await readdir('registry')).map(file => `registry/${file}`).sort());
  const [major] = version.split('.');
  for (const item of items) {
    const sources = await Promise.all(item.files.map(file => readText(file.path)));
    const imported = [...new Set(sources.flatMap(source => [...source.matchAll(/(?:from|new URL\() ?"([^"]+)"/g)].map(([, from]) => from)))];
    // The package comes in this version. Every project with shadcn has React already, and assistant-ui is where its adapter goes.
    const packages = [...new Set(imported.filter(from => /^[@\w]/.test(from) && !/^(?:@\/|react$|@assistant-ui\/react$)/.test(from)).map(from => /^(?:@[\w-]+\/)?[\w-]+/.exec(from)[0]))];
    const versions = Object.fromEntries((item.dependencies ?? []).map(dependency => dependency.split(/@(?=\^)/)));
    assert.deepEqual(Object.keys(versions).sort(), packages.sort(), item.name);
    if (name in versions) assert.equal(versions[name], `^${major}.0.0`, item.name);
    assert.deepEqual(item.registryDependencies ?? [], imported.includes('@/components/ui/button') ? ['button'] : [], item.name);
    // Whatever uses another file of ours brings it along, so that every item can be installed alone.
    for (const from of imported) {
      const [, used] = /^(?:\.|@\/(?:components|hooks|lib(?!\/utils$)))\/([\w-]+)$/.exec(from) ?? [];
      if (used) assert(item.files.some(file => file.path.replace(/\.tsx?$/, '') === `registry/${used}`), `${item.name} needs ${used}`);
    }
    // The preview on the site has no packages of its own, and gets this one from a CDN.
    const speech = versions['@huggingface/transformers'];
    if (speech) assert((await readText('site/preview/transformers.js')).includes(`/@huggingface/transformers@${speech.replace('^', '')}/`), 'The preview must use the version that is installed.');
    for (const [link] of item.docs.matchAll(/https:\/\/[^\s]+/g)) assert(link.startsWith('https://trigger-xyz.github.io/recstead/'), link);
  }
});

/** A route handler as Next.js calls it, with what it logs. */
const openRoute = async (t, file, packages = {}) => {
  const folder = await mkdtemp(join(tmpdir(), 'recstead-route-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const [name, code] of Object.entries(packages)) {
    await mkdir(join(folder, 'node_modules', name), { recursive: true });
    await writeFile(join(folder, 'node_modules', name, 'index.mjs'), code);
    await writeFile(join(folder, 'node_modules', name, 'package.json'), '{ "exports": "./index.mjs" }');
  }
  await writeFile(join(folder, 'route.mjs'), (await transform(await readText(file), { loader: 'ts' })).code);
  const { POST } = await import(pathToFileURL(join(folder, 'route.mjs')).href);
  const logged = [], { error } = console;
  // As the console of Node.js writes it.
  console.error = (...parts) => logged.push(format(...parts));
  t.after(() => { console.error = error; });
  const post = async (type, body, { signal = null, length } = {}) => {
    const headers = new Headers({ ...type && { 'content-type': type }, ...length && { 'content-length': String(length) } });
    const response = await POST(new Request('http://localhost/api/transcribe', { method: 'POST', headers, body, signal, duplex: 'half' }));
    return [response.status, await response.json()];
  };
  return { post, logged };
};
/** A body in pieces that does not say how long it is. `read` tells how much of it was asked for. */
const pieces = (count, size) => {
  let sent = 0;
  const body = new ReadableStream({
    pull: controller => { if (sent === count) return controller.close(); sent += 1; controller.enqueue(new Uint8Array(size).fill(sent)); },
  }, { highWaterMark: 0 });
  return { body, read: () => sent * size };
};
const MEBIBYTE = 1024 * 1024;
/** `lastSent` gives what the service got last. */
const refusesBySize = async (post, lastSent) => {
  const firstBytes = async () => { const bytes = new Uint8Array(await lastSent()); return [0, 1, 2, 3].map(piece => bytes[piece * MEBIBYTE]); };
  const refused = [413, { error: 'Empty or too large' }], accepted = [200, { text: 'Hello.' }];
  assert.deepEqual(await post('audio/webm', new Uint8Array(4 * MEBIBYTE)), accepted);
  assert.deepEqual(await post('audio/webm', new Uint8Array(4 * MEBIBYTE + 1)), refused);
  assert.deepEqual(await post('audio/webm', pieces(4, MEBIBYTE).body), accepted);
  assert.deepEqual(await firstBytes(), [1, 2, 3, 4], 'The pieces must stay in their order.');
  const endless = pieces(Infinity, MEBIBYTE);
  assert.deepEqual(await post('audio/webm', endless.body), refused);
  assert.equal(endless.read(), 5 * MEBIBYTE, 'It stops reading as soon as it is too much.');
  const announced = pieces(Infinity, MEBIBYTE);
  assert.deepEqual(await post('audio/webm', announced.body, { length: 4 * MEBIBYTE + 1 }), refused);
  assert.equal(announced.read(), 0, 'It answers at once if it knows before.');
  for (const empty of [new Uint8Array(), null, pieces(0, 1).body]) assert.deepEqual(await post('audio/webm', empty), refused);
};
/** The user cancels while the service works: the request to it ends too, and that is not a failure to log. */
const cancels = async (post, logged, whileWorking) => {
  const user = new AbortController(), seen = [];
  whileWorking(signal => {
    seen.push(signal.aborted);
    user.abort();
    seen.push(signal.aborted);
    signal.throwIfAborted();
  });
  await post('audio/webm', new Uint8Array(4), { signal: user.signal });
  assert.deepEqual(seen, [false, true]);
  assert.deepEqual(logged, []);
};

test('the transcription route names each format, and refuses what it cannot transcribe', async t => {
  const original = { fetch: globalThis.fetch, key: process.env.OPENAI_API_KEY, api: process.env.OPENAI_BASE_URL };
  t.after(() => {
    Object.assign(globalThis, { fetch: original.fetch });
    for (const [name, value] of [['OPENAI_API_KEY', original.key], ['OPENAI_BASE_URL', original.api]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const sent = [];
  let answer = () => Response.json({ text: 'Hello.', usage: {} });
  globalThis.fetch = async (address, init) => { sent.push({ address, ...init }); return answer(); };
  delete process.env.OPENAI_BASE_URL;
  const { post, logged } = await openRoute(t, 'registry/transcribe-route.ts');
  const audio = new Uint8Array([1, 2, 3, 255]);

  delete process.env.OPENAI_API_KEY;
  assert.deepEqual(await post('audio/webm', audio), [500, { error: 'The server has no API key' }]);
  assert.match(logged.pop(), /OPENAI_API_KEY.*\.env\.local/);
  process.env.OPENAI_API_KEY = 'test-key';

  for (const [type, name] of [['audio/webm;codecs=opus', 'recording.webm'], ['audio/ogg; codecs=opus', 'recording.ogg'], ['audio/mp4; codecs=mp4a.40.2', 'recording.m4a']]) {
    assert.deepEqual(await post(type, audio), [200, { text: 'Hello.' }]);
    const { address, method, headers, body } = sent.pop();
    assert.deepEqual([address, method, headers], ['https://api.openai.com/v1/audio/transcriptions', 'POST', { Authorization: 'Bearer test-key' }]);
    const file = body.get('file');
    assert.deepEqual([file.name, file.type, new Uint8Array(await file.arrayBuffer()), body.get('model')], [name, type.split(';')[0], audio, 'gpt-transcribe']);
  }

  await refusesBySize(post, () => sent.at(-1).body.get('file').arrayBuffer());
  for (const type of ['audio/wav', 'text/html', '']) assert.deepEqual(await post(type, audio), [415, { error: 'Unsupported audio format' }]);
  assert.deepEqual(sent.map(({ body }) => body.get('file').size), [4 * MEBIBYTE, 4 * MEBIBYTE], 'Only what is small enough is sent.');

  const failures = [
    [() => new Response('The key is wrong', { status: 401 }), 'Error: 401 The key is wrong'],
    [() => Response.json({ message: 'Hello' }), 'Error: The answer has no text'],
    [() => { throw new TypeError('fetch failed'); }, 'TypeError: fetch failed'],
  ];
  for (const [next, reason] of failures) {
    answer = next;
    assert.deepEqual(await post('audio/webm', audio), [502, { error: 'Transcription failed' }]);
    assert(logged.pop().startsWith(`Transcription failed ${reason}\n`), reason);
  }

  await cancels(post, logged, next => { answer = () => next(sent.at(-1).signal); });
});

test('the route with the AI SDK gives it the recording, and has the same limits', async t => {
  const sent = [];
  let answer = () => ({ text: 'Hello.', segments: [] });
  t.after(() => { delete globalThis.transcribeStandIn; });
  globalThis.transcribeStandIn = async options => { sent.push(options); return answer(options); };
  const { post, logged } = await openRoute(t, 'registry/transcribe-route-ai-sdk.ts', { ai: 'export const transcribe = options => globalThis.transcribeStandIn(options);' });
  const audio = new Uint8Array([1, 2, 3, 255]);

  assert.deepEqual(await post('audio/mp4', audio), [200, { text: 'Hello.' }]);
  const { audio: received, model, abortSignal, ...rest } = sent.pop();
  assert.deepEqual([new Uint8Array(received), model, abortSignal.aborted, rest], [audio, 'openai/gpt-transcribe', false, {}]);

  await refusesBySize(post, () => sent.at(-1).audio);
  assert.deepEqual(sent.map(({ audio }) => audio.byteLength), [4 * MEBIBYTE, 4 * MEBIBYTE], 'Only what is small enough is sent.');

  answer = () => ({ text: '' });
  assert.deepEqual(await post('audio/webm', audio), [200, { text: '' }], 'Silence is no failure.');
  // The SDK's error has the request in it, and with it what the user said.
  answer = ({ audio }) => { throw Object.assign(new Error('The key is wrong'), { requestBodyValues: { audio: Buffer.from(audio).toString('base64') } }); };
  assert.deepEqual(await post('audio/webm', audio), [502, { error: 'Transcription failed' }]);
  assert.equal(logged.pop(), 'Transcription failed Error: The key is wrong');

  await cancels(post, logged, next => { answer = ({ abortSignal }) => next(abortSignal); });
});

test('the starter has the same components as the registry, and this version of the package', async () => {
  const starter = 'templates/voice-notes';
  for (const [copy, source] of [['components/voice-recorder.tsx', 'voice-recorder.tsx'], ['components/live-waveform.tsx', 'live-waveform.tsx'], ['app/api/transcribe/route.ts', 'transcribe-route-ai-sdk.ts']]) {
    assert.equal(await readText(`${starter}/${copy}`), await readText(`registry/${source}`), `Copy registry/${source} to ${starter}/${copy}.`);
  }
  const { dependencies } = JSON.parse(await readText(`${starter}/package.json`));
  assert.equal(dependencies.recstead, `^${JSON.parse(await readText('package.json')).version.split('.')[0]}.0.0`);
});

test('the recipes explain the same code that the registry installs', async () => {
  const block = async (recipe, start) => {
    const found = codeBlocks(await readText(`site/recipes/${recipe}.md`)).find(({ code }) => code.startsWith(start));
    assert(found, `${recipe} has no code that starts with ${start}`);
    return program(found.code);
  };
  assert.equal(await block('transcribe', '// app/api/transcribe/route.ts'), await program(await readText('registry/transcribe-route.ts')));
  const [, watch = ''] = (await readText('registry/use-silence.ts')).split('Returns a function that ends the watch. */\n');
  assert.equal(await block('stop-on-silence', 'export function watchSilence'), await program(watch));
});
