import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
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

test('the transcription route names each format, and refuses what it cannot transcribe', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'recstead-route-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const original = { fetch: globalThis.fetch, error: console.error, key: process.env.OPENAI_API_KEY, api: process.env.OPENAI_BASE_URL };
  t.after(() => {
    Object.assign(globalThis, { fetch: original.fetch }); console.error = original.error;
    for (const [name, value] of [['OPENAI_API_KEY', original.key], ['OPENAI_BASE_URL', original.api]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const logged = [], sent = [];
  console.error = (...parts) => logged.push(parts.join(' '));
  let answer = () => Response.json({ text: 'Hello.', usage: {} });
  globalThis.fetch = async (address, init) => { sent.push({ address, ...init }); return answer(); };
  delete process.env.OPENAI_BASE_URL;
  await writeFile(join(folder, 'route.mjs'), (await transform(await readText('registry/transcribe-route.ts'), { loader: 'ts' })).code);
  const { POST } = await import(pathToFileURL(join(folder, 'route.mjs')).href);
  const audio = new Uint8Array([1, 2, 3, 255]);
  const post = async (type, body = audio, length = String(body.length), signal = null) => {
    const headers = new Headers();
    if (type) headers.set('content-type', type);
    if (length) headers.set('content-length', length);
    const response = await POST(new Request('http://localhost/api/transcribe', { method: 'POST', headers, body: new Blob([body]), signal }));
    return [response.status, await response.json()];
  };

  delete process.env.OPENAI_API_KEY;
  assert.deepEqual(await post('audio/webm'), [500, { error: 'The server has no API key' }]);
  assert.match(logged.pop(), /OPENAI_API_KEY.*\.env\.local/);
  process.env.OPENAI_API_KEY = 'test-key';

  for (const [type, name] of [['audio/webm;codecs=opus', 'recording.webm'], ['audio/ogg; codecs=opus', 'recording.ogg'], ['audio/mp4; codecs=mp4a.40.2', 'recording.m4a']]) {
    assert.deepEqual(await post(type), [200, { text: 'Hello.' }]);
    const { address, method, headers, body } = sent.pop();
    assert.deepEqual([address, method, headers], ['https://api.openai.com/v1/audio/transcriptions', 'POST', { Authorization: 'Bearer test-key' }]);
    const file = body.get('file');
    assert.deepEqual([file.name, file.type, new Uint8Array(await file.arrayBuffer()), body.get('model')], [name, type.split(';')[0], audio, 'gpt-transcribe']);
  }

  const limit = 4 * 1024 * 1024;
  assert.deepEqual(await post('audio/webm', audio, String(limit)), [200, { text: 'Hello.' }]);
  sent.pop();
  for (const length of [String(limit + 1), '0', 'many']) assert.deepEqual(await post('audio/webm', audio, length), [413, { error: 'Empty or too large' }]);
  assert.deepEqual(await post('audio/webm', audio, ''), [411, { error: 'The request does not say how long it is' }]);
  for (const type of ['audio/wav', 'text/html', '']) assert.deepEqual(await post(type), [415, { error: 'Unsupported audio format' }]);
  assert.equal(sent.length, 0);

  const failures = [
    [() => new Response('The key is wrong', { status: 401 }), 'Error: 401 The key is wrong'],
    [() => Response.json({ message: 'Hello' }), 'Error: The answer has no text'],
    [() => { throw new TypeError('fetch failed'); }, 'TypeError: fetch failed'],
  ];
  for (const [next, reason] of failures) {
    answer = next;
    assert.deepEqual(await post('audio/webm'), [502, { error: 'Transcription failed' }]);
    assert.equal(logged.pop(), `Transcription failed ${reason}`);
  }

  // The user cancels: the request to the API ends too, and that is not a failure to log.
  const user = new AbortController();
  answer = () => { user.abort(); sent.at(-1).signal.throwIfAborted(); };
  await post('audio/webm', audio, '4', user.signal);
  assert.deepEqual(logged, []);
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
