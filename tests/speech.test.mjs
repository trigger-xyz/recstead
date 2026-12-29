import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';

// Speech to text in the browser: the function on the page, with a stand-in for its worker, and the worker, with a
// stand-in for the model. tests/site has both in browsers, and scripts/check-registry.mjs has the real model.

const RATE = 16_000;
const samples = seconds => new Float32Array(Math.round(seconds * RATE));
const settle = () => new Promise(done => setImmediate(done));

/** Run one file of registry/, with stand-ins for what it imports, and with constants that a user of it has changed. */
async function load(file, packages, constants = {}) {
  let contents = await readFile(`registry/${file}.ts`, 'utf8');
  for (const [name, value] of Object.entries(constants)) {
    const changed = contents.replace(new RegExp(`(?<=^const ${name}\\b[^=\\n]*= ).*$`, 'm'), JSON.stringify(value));
    assert.notEqual(changed, contents, name);
    contents = changed;
  }
  const { outputFiles: [bundle] } = await build({ stdin: { contents, loader: 'ts', resolveDir: 'registry' }, bundle: true, write: false, format: 'cjs', packages: 'external',
    define: { 'import.meta.url': '"https://example.com/app/page.js"' } });
  const module = { exports: {} };
  new Function('require', 'module', bundle.text)(name => packages[name], module);
  return module.exports;
}

/** Put values into the global scope until the test ends. */
function provide(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => { if (before) Object.defineProperty(globalThis, name, before); else delete globalThis[name]; });
  }
}

const WHISPER = 'https://huggingface.co/onnx-community/whisper-base/resolve/main/';

/** The functions of the page. Each worker keeps its questions, and the test answers them. Time stands still. */
async function page(t, constants) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const workers = [], decoded = [], patience = new Map(), timers = new Set(), { setTimeout, clearTimeout } = globalThis;
  provide(t, { location: { href: 'https://example.com/app/notes?new#top' }, Worker: class {
    questions = [];
    ended = false;
    constructor(address, options) { Object.assign(this, { address: address.href, options }); workers.push(this); }
    postMessage(question, transfer) { assert.equal(this.ended, false); this.questions.push(question); assert.deepEqual(transfer, question.samples ? [question.samples.buffer] : []); }
    terminate() { this.ended = true; }
    answer(data) { this.onmessage({ data }); }
    /** How many seconds of sound each question had. */
    get asked() { return this.questions.map(({ samples }) => samples && samples.length / RATE); }
  },
  setTimeout: (work, delay) => { const timer = setTimeout(() => { timers.delete(timer); work(); }, delay); timers.add(timer); return timer; },
  clearTimeout: timer => { timers.delete(timer); clearTimeout(timer); } });
  const toSamples = async (blob, rate) => {
    assert.equal(rate, RATE);
    decoded.push(blob.size);
    await patience.get(blob.size);
    return samples(blob.size);
  };
  const functions = await load('transcribe-in-browser', { 'recstead/wav': { toSamples } }, constants);
  /** A recording that lasts as many seconds as its file has bytes. */
  const speak = (seconds, signal) => functions.transcribeInBrowser({ blob: new Blob(['x'.repeat(seconds)]) }, signal);
  return { ...functions, workers, decoded, patience, timers, speak };
}

test('one worker answers one recording after the other', async t => {
  const { workers, speak } = await page(t);
  const first = speak(1), second = speak(2);
  await settle();
  const [worker] = workers;
  assert.deepEqual([worker.address, worker.options], ['https://example.com/app/speech-worker', { type: 'module' }]);
  assert.deepEqual(worker.questions, [{ model: WHISPER, listOfFiles: `${WHISPER}?webgpu=false`, language: undefined, webgpu: false, samples: samples(1) }]);
  worker.answer({ text: ' The first one. ' });
  assert.equal(await first, 'The first one.');
  await settle();
  assert.deepEqual(worker.asked, [1, 2]);
  worker.answer({ text: '' });
  assert.equal(await second, '');
  assert.equal(workers.length, 1);
});

test('the model, the language and the graphics card are named in one place', async t => {
  // A path belongs to the page, with or without the slash at its end.
  for (const [MODEL, address] of [['/models/whisper-base/', 'https://example.com/models/whisper-base/'], ['/models/whisper-base', 'https://example.com/models/whisper-base/'], ['https://models.example.com', 'https://models.example.com/']]) {
    const { workers, speak } = await page(t, { MODEL, LANGUAGE: 'fr', WEBGPU: true });
    void speak(1);
    await settle();
    assert.deepEqual(workers[0].questions, [{ model: address, listOfFiles: `${address}?webgpu=true`, language: 'fr', webgpu: true, samples: samples(1) }]);
    t.mock.timers.reset();
  }
});

test('the order is that of the calls, and only one recording is decoded at a time', async t => {
  const { workers, decoded, patience, speak } = await page(t);
  let ready;
  patience.set(1, new Promise(done => { ready = done; }));
  const texts = [speak(1), speak(2)];
  await settle();
  assert.deepEqual([decoded, workers.length], [[1], 0]);
  ready();
  await settle();
  assert.deepEqual([decoded, workers[0].asked], [[1], [1]]);
  workers[0].answer({ text: 'One.' });
  await settle();
  assert.deepEqual([decoded, workers[0].asked], [[1, 2], [1, 2]]);
  workers[0].answer({ text: 'Two.' });
  assert.deepEqual(await Promise.all(texts), ['One.', 'Two.']);
});

test('the model can be loaded ahead, and says how far it is', async t => {
  const { workers, speak, loadSpeechModel } = await page(t);
  const seen = [];
  const loaded = loadSpeechModel(part => seen.push(part));
  await settle();
  assert.deepEqual(workers[0].asked, [null]);
  for (const progress of [0, 0.5, 1]) workers[0].answer({ progress });
  workers[0].answer({ text: '' });
  assert.equal(await loaded, undefined);
  assert.deepEqual(seen, [0, 0.5, 1]);
  // Whoever has not asked for the progress is not bothered with it.
  const text = speak(1);
  await settle();
  workers[0].answer({ progress: 0.5 });
  workers[0].answer({ text: 'Hello.' });
  assert.equal(await text, 'Hello.');
  assert.equal(workers.length, 1);
});

/** The browser's cache, as far as the page and the worker use it. */
function cache(t) {
  const files = new Map();
  const open = async name => {
    assert.equal(name, 'transformers-cache');
    return {
      match: async (address, { ignoreSearch = false } = {}) => {
        const plain = name => ignoreSearch ? name.split('?')[0] : name;
        return [...files].find(([name]) => plain(name) === plain(address))?.[1].clone();
      },
      put: async (address, response) => { files.set(address, response); },
    };
  };
  provide(t, { caches: { open } });
  return files;
}

test('a page knows whether the browser has kept the model', async t => {
  const files = cache(t), found = async constants => {
    const { hasSpeechModel } = await page(t, constants);
    t.mock.timers.reset();
    return hasSpeechModel();
  };
  assert.equal(await found(), false);
  // The worker loads the model, and the library keeps its files.
  const loadIn = async (settings, ...names) => {
    const { ask, answers } = await worker(t, { names, ...settings });
    await ask(null);
    assert.deepEqual(answers.at(-1), { text: '' });
  };
  const model = ['config.json', 'tokenizer.json', 'onnx/encoder.onnx', 'onnx/decoder.onnx'], keep = names => { for (const name of names) files.set(WHISPER + name, new Response('')); };
  keep(model);
  assert.equal(await found(), false, 'A download can still break off, or go on in another tab.');
  await loadIn({}, ...model);
  assert.equal(await found(), true);
  // Something is missing, whether it was small or large.
  for (const name of model) {
    files.delete(WHISPER + name);
    assert.equal(await found(), false, name);
    // Since 4.4 the library puts a version behind the address of some files.
    keep([`${name}?__transformersjs_cache_version=1`]);
    assert.equal(await found(), true, name);
    files.delete(`${WHISPER}${name}?__transformersjs_cache_version=1`);
    keep([name]);
  }
  // Another model is another download, and so may be the one for a graphics card.
  for (const constants of [{ MODEL: WHISPER.replace('base', 'small') }, { MODEL: '/models/whisper-base' }, { WEBGPU: true }]) assert.equal(await found(constants), false);
  const listOfFiles = `${WHISPER}?webgpu=true`;
  await loadIn({ listOfFiles, webgpu: true }, 'config.json', 'onnx/encoder_fp16.onnx');
  assert.equal(await found({ WEBGPU: true }), false, 'The browser had no room for the last file.');
  keep(['onnx/encoder_fp16.onnx']);
  assert.deepEqual([await found({ WEBGPU: true }), await found()], [true, true]);

  // Some browsers have no cache, or refuse it in this window. The model works all the same.
  for (const caches of [undefined, { open: async () => { throw new DOMException('Refused', 'SecurityError'); } }]) {
    provide(t, { caches });
    await loadIn({}, ...model);
    assert.equal(await found(), false);
  }
});

test('cancelling ends the work at once, and the next recording has a new worker', async t => {
  const { workers, timers, speak } = await page(t);
  const user = new AbortController();
  const cancelled = speak(1, user.signal), next = speak(3);
  await settle();
  user.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(workers[0].ended, true);
  await settle();
  assert.deepEqual(workers[1].asked, [3]);
  workers[1].answer({ text: 'The next one.' });
  assert.equal(await next, 'The next one.');

  // A signal that comes after its answer must not end the work of somebody else.
  const late = new AbortController(), done = speak(1, late.signal);
  await settle();
  workers[1].answer({ text: 'Done.' });
  await done;
  assert.deepEqual(getEventListeners(late.signal, 'abort'), []);
  const running = speak(1);
  await settle();
  late.abort();
  workers[1].answer({ text: 'Still here.' });
  assert.equal(await running, 'Still here.');
  assert.deepEqual(workers.map(worker => worker.ended), [true, false]);

  // Without a worker there is nothing to wait for.
  const last = new AbortController(), given = speak(1, last.signal);
  await settle();
  assert.equal(timers.size, 1);
  last.abort();
  await assert.rejects(given, { name: 'AbortError' });
  await settle();
  assert.deepEqual([workers.at(-1).ended, timers.size], [true, 0]);
});

test('whoever cancels before their turn waits for nobody, and disturbs nobody', async t => {
  const { workers, decoded, patience, speak } = await page(t);
  const first = speak(1), user = new AbortController(), waiting = speak(2, user.signal), last = speak(3);
  await settle();
  user.abort(new Error('Not needed any more'));
  await assert.rejects(waiting, /Not needed any more/);
  await assert.rejects(speak(4, AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual([workers[0].ended, workers[0].asked], [false, [1]]);
  workers[0].answer({ text: 'One.' });
  assert.equal(await first, 'One.');
  await settle();
  workers[0].answer({ text: 'Three.' });
  assert.equal(await last, 'Three.');
  assert.deepEqual([decoded, workers[0].asked], [[1, 3], [1, 3]]);

  // While the browser decodes the file.
  const slow = new AbortController();
  patience.set(5, new Promise(() => {}));
  const decoding = speak(5, slow.signal), after = speak(6);
  await settle();
  slow.abort();
  await assert.rejects(decoding, { name: 'AbortError' });
  await settle();
  workers[0].answer({ text: 'Six.' });
  assert.equal(await after, 'Six.');
  assert.deepEqual([decoded, workers.length, workers[0].asked], [[1, 3, 5, 6], 1, [1, 3, 6]]);
});

test('after a failure the next recording starts again', async t => {
  const { workers, patience, speak, loadSpeechModel } = await page(t);
  const download = loadSpeechModel();
  await settle();
  workers[0].answer({ error: 'TypeError: Failed to fetch' });
  await assert.rejects(download, /Failed to fetch/);
  const blocked = speak(1);
  await settle();
  workers[1].onerror();
  await assert.rejects(blocked, /cannot start/);
  const text = speak(1);
  await settle();
  workers[2].answer({ text: 'Hello.' });
  assert.equal(await text, 'Hello.');
  // A file that is no recording does not cost the others their worker.
  patience.set(7, Promise.reject(new DOMException('Unable to decode', 'EncodingError')));
  await assert.rejects(speak(7), { name: 'EncodingError' });
  const next = speak(1);
  await settle();
  workers[2].answer({ text: 'Goodbye.' });
  assert.equal(await next, 'Goodbye.');
  assert.deepEqual(workers.map(worker => worker.ended), [true, true, false]);
});

const MINUTE = 60_000;

test('the worker and its memory go after five minutes without work', async t => {
  const { workers, speak } = await page(t);
  const say = async (parts = 1) => {
    const text = speak(1);
    await settle();
    // A long recording is work, however long it takes. The worker says so before each part.
    for (let part = 1; part < parts; part++) { t.mock.timers.tick(4 * MINUTE); workers.at(-1).answer({ progress: 1 }); }
    workers.at(-1).answer({ text: 'Hello.' });
    assert.equal(await text, 'Hello.');
  };
  await say();
  t.mock.timers.tick(4 * MINUTE);
  await say(3);
  t.mock.timers.tick(5 * MINUTE - 1);
  assert.deepEqual(workers.map(worker => worker.ended), [false]);
  t.mock.timers.tick(1);
  assert.deepEqual(workers.map(worker => worker.ended), [true]);
  await say();
  assert.equal(workers.length, 2);
});

test('a worker that falls silent does not hold up the others', async t => {
  const { workers, patience, speak, loadSpeechModel } = await page(t);
  // Such as a download that stands still, or a worker that the browser has ended.
  const stuck = loadSpeechModel(), next = speak(1);
  await settle();
  t.mock.timers.tick(4 * MINUTE);
  workers[0].answer({ progress: 0.5 });
  t.mock.timers.tick(5 * MINUTE - 1);
  await settle();
  assert.deepEqual(workers.map(worker => worker.ended), [false]);
  t.mock.timers.tick(1);
  await assert.rejects(stuck, /stood still/);
  await settle();
  assert.deepEqual([workers.map(worker => worker.ended), workers[1].asked], [[true, false], [1]]);
  workers[1].answer({ text: 'Hello.' });
  assert.equal(await next, 'Hello.');
  // The end of the first one is no end for the second.
  t.mock.timers.tick(MINUTE);
  assert.equal(workers[1].ended, false);

  // A file can stand still as well, before it reaches the worker.
  patience.set(5, new Promise(() => {}));
  const slow = speak(5), last = speak(2);
  await settle();
  t.mock.timers.tick(5 * MINUTE - 1);
  await settle();
  assert.deepEqual(workers.map(({ asked }) => asked), [[null], [1]]);
  t.mock.timers.tick(1);
  await assert.rejects(slow, /stood still/);
  await settle();
  assert.deepEqual(workers.at(-1).asked, [2]);
  workers.at(-1).answer({ text: 'Goodbye.' });
  assert.equal(await last, 'Goodbye.');
});

/** The numbers of the words that this model knows. The first four are in the text only if something goes wrong. */
const END = 0, START = 1, ENGLISH = 2, FRENCH = 3, GERMAN = 4, TRANSCRIBE = 5, NOBODY = 6, NO_TIMES = 7, MUSIC = 8, WORD = 9;
const TOKENS = { decoder_start_token_id: START, lang_to_id: { '<|en|>': ENGLISH, '<|fr|>': FRENCH, '<|de|>': GERMAN }, task_to_id: { transcribe: TRANSCRIBE },
  no_timestamps_token_id: NO_TIMES, eos_token_id: END, suppress_tokens: [MUSIC, NOBODY] };

/**
 * The worker with a model that writes one word for each part of a recording. `hears` gives the scores of the first
 * step, by token. Everything else is as unlikely as the rest.
 */
async function worker(t, { hears = { [ENGLISH]: 5 }, browser = 'en-US', wasm = {}, fails = 0, gpu, tokens = TOKENS, names: files = ['config.json'], ...settings } = {}) {
  class Tensor { constructor(data) { this.data = data; } tolist() { return [this.data]; } }
  class LogitsProcessorList { all = []; push(processor) { this.all.push(processor); } }
  const answers = [], parts = [], loaded = [], env = { cacheKey: 'transformers-cache', backends: { onnx: { wasm } } };
  const generate = async ({ inputs, decoder_input_ids, logits_processor, suppress_tokens, begin_suppress_tokens, no_repeat_ngram_size }) => {
    assert.deepEqual([decoder_input_ids, suppress_tokens, begin_suppress_tokens, no_repeat_ngram_size], [[START], [MUSIC], [], 20]);
    parts.push(inputs);
    const written = [...decoder_input_ids];
    while (written.at(-1) !== END) {
      const scores = new Float32Array(WORD + 1);
      const likely = written.length === 1 ? hears : { [written.length === 4 ? WORD : END]: 9 };
      for (const [token, score] of Object.entries(likely)) scores[token] = score;
      for (const token of suppress_tokens) scores[token] = -Infinity;
      for (const processor of logits_processor.all) processor._call([written.map(BigInt)], { data: scores });
      written.push(scores.indexOf(Math.max(...scores)));
    }
    return new Tensor(written);
  };
  const names = { [WORD]: ' word', [ENGLISH]: '[en]', [FRENCH]: '[fr]', [GERMAN]: '[de]', [TRANSCRIBE]: '', [NO_TIMES]: '', [START]: '', [END]: '' };
  const decode = (tokens, options) => { assert.deepEqual(options, { skip_special_tokens: true }); return tokens.map(token => names[token] ?? `[${token}]`).join(''); };
  const pipeline = async (task, model, options) => {
    const { encoder_model, decoder_model_merged } = options.device, types = options.dtype;
    // The library reads the size of the encoder's file under one name, and the file under the other.
    assert.deepEqual([options.device.model, types.model], [encoder_model, types.encoder_model]);
    // This is how the library puts its addresses together.
    const address = new URL([env.remoteHost.replace(/\/$/, ''), env.remotePathTemplate.replace(/^\/|\/$/g, '').replaceAll('{model}', model), 'config.json'].join('/')).href;
    loaded.push([task, address, `${encoder_model} ${types.encoder_model}`, `${decoder_model_merged} ${types.decoder_model_merged}`]);
    if (loaded.length <= fails) throw new TypeError('Failed to fetch');
    for (const file of files) options.progress_callback({ status: 'download', file });
    options.progress_callback({ status: 'progress_total', progress: 25 });
    for (const file of files) options.progress_callback({ status: 'done', file });
    return { model: { generation_config: tokens, generate }, processor: async part => ({ input_features: part }), tokenizer: { decode } };
  };
  const self = { postMessage: answer => answers.push(answer) };
  provide(t, { self, navigator: { language: browser, gpu } });
  await load('speech-worker', { '@huggingface/transformers': { env, pipeline, LogitsProcessor: class {}, LogitsProcessorList } });
  return { answers, parts, loaded, ask: samples => self.onmessage({ data: { model: WHISPER, listOfFiles: `${WHISPER}?webgpu=false`, language: undefined, webgpu: false, ...settings, samples } }) };
}

test('the worker loads the model once, and reports its progress', async t => {
  const { ask, answers, loaded } = await worker(t);
  await ask(null);
  assert.deepEqual(answers, [{ progress: 0.25 }, { text: '' }]);
  await ask(samples(3));
  assert.deepEqual(answers.slice(2), [{ progress: 1 }, { text: '[en] word' }]);
  assert.deepEqual(loaded, [['automatic-speech-recognition', `${WHISPER}config.json`, 'wasm q8', 'wasm q8']]);
});

test('the graphics card is used only on request, and only if it can do it', async t => {
  let asked = 0;
  const card = (...features) => ({ requestAdapter: async () => { asked++; return features[0] === null ? null : { features: new Set(features) }; } });
  const encoder = async (gpu, webgpu = true) => {
    const { ask, answers, loaded } = await worker(t, { gpu, webgpu });
    await ask(samples(3));
    assert.deepEqual(answers.at(-1), { text: '[en] word' });
    assert.equal(loaded[0][3], 'wasm q8');
    return loaded[0][2];
  };
  assert.equal(await encoder(card('shader-f16'), false), 'wasm q8');
  assert.equal(asked, 0);
  assert.equal(await encoder(card('timestamp-query', 'shader-f16')), 'webgpu fp16');
  for (const gpu of [undefined, card(null), card('timestamp-query')]) assert.equal(await encoder(gpu), 'wasm q8');
});

test('the model may be anywhere', async t => {
  for (const model of ['https://example.com/models/whisper-base/', 'https://models.example.com:8443/']) {
    const { ask, loaded } = await worker(t, { model });
    await ask(null);
    assert.equal(loaded[0][1], `${model}config.json`);
  }
});

test('a language can be named, and a mistake in the settings shows before the first recording', async t => {
  for (const named of ['fr', 'FR', 'fr-CA']) {
    const { ask, answers } = await worker(t, { language: named });
    await ask(null);
    assert.deepEqual(answers.at(-1), { text: '' });
    await ask(samples(3));
    assert.deepEqual(answers.at(-1), { text: '[fr] word' });
  }
  const unknown = await worker(t, { language: 'tlh' });
  await unknown.ask(null);
  assert.deepEqual(unknown.answers.at(-1), { error: 'Error: The speech model does not know the language "tlh".' });
  // A model for English alone has a file without languages.
  const english = { ...TOKENS, lang_to_id: undefined, task_to_id: undefined };
  const single = await worker(t, { tokens: english });
  await single.ask(null);
  assert.match(single.answers.at(-1).error, /Take a multilingual one/);
});

test('a failed download is an answer', async t => {
  const { ask, answers } = await worker(t, { fails: 1 });
  await ask(samples(3));
  assert.deepEqual(answers, [{ error: 'TypeError: Failed to fetch' }]);
});

test('the runtime comes from the application', async t => {
  const wasm = { wasmPaths: { mjs: 'https://cdn.jsdelivr.net/runtime.mjs', wasm: 'https://cdn.jsdelivr.net/runtime.wasm' }, proxy: false };
  await worker(t, { wasm });
  assert.deepEqual(wasm, { proxy: false });
  // The preview of our site hides this part, because it has no files of its own.
  const { ask, answers } = await worker(t, { wasm: null });
  await ask(samples(3));
  assert.deepEqual(answers.at(-1), { text: '[en] word' });
});

test('the model chooses the language, with a small advantage for the one of the browser', async t => {
  const says = async options => {
    const { ask, answers } = await worker(t, options);
    await ask(samples(3));
    return answers.at(-1).text;
  };
  assert.equal(await says({ hears: { [GERMAN]: 5, [FRENCH]: 4 } }), '[de] word');
  assert.equal(await says({ hears: { [GERMAN]: 5, [FRENCH]: 4 }, browser: 'fr-CA' }), '[fr] word');
  assert.equal(await says({ hears: { [GERMAN]: 5, [FRENCH]: 2 }, browser: 'fr' }), '[de] word');
  // A language that the model does not know changes nothing.
  assert.equal(await says({ hears: { [GERMAN]: 5 }, browser: 'tlh' }), '[de] word');
  // A word that begins well is no language.
  assert.equal(await says({ hears: { [WORD]: 9, [GERMAN]: 5 } }), '[de] word');
});

test('nobody speaks, so there is no text', async t => {
  const says = async hears => {
    const { ask, answers } = await worker(t, { hears });
    await ask(samples(3));
    return answers.at(-1).text;
  };
  // With these scores, "nobody" has a share of 0.70 and then of 0.60.
  assert.equal(await says({ [NOBODY]: Math.log(21), [ENGLISH]: 0 }), '');
  assert.equal(await says({ [NOBODY]: Math.log(13.5), [ENGLISH]: 0 }), '[en] word');
});

test('a long recording is cut where it is quietest, and nothing is lost', async t => {
  const { ask, answers, parts } = await worker(t);
  /** Even speech with pauses, given as [from, to] in seconds, and how loud they are. */
  const speech = (seconds, ...pauses) => samples(seconds).map((_, at) =>
    (pauses.find(([from, to]) => at >= from * RATE && at < to * RATE)?.[2] ?? 0.1) * (at % 2 ? 1 : -1));
  const cuts = async recording => {
    parts.length = 0;
    await ask(recording);
    assert.equal(answers.at(-1).text, '[en] word'.repeat(parts.length));
    assert.deepEqual(parts.flatMap(part => [...part.slice(0, 3)]), parts.flatMap((part, index) => {
      const start = parts.slice(0, index).reduce((sum, { length }) => sum + length, 0);
      return [...recording.slice(start, start + 3)];
    }));
    assert.equal(parts.reduce((sum, { length }) => sum + length, 0), recording.length);
    let end = 0;
    return parts.slice(0, -1).map(({ length }) => (end += length) / RATE);
  };
  for (const seconds of [0, 1, 29.9, 30]) assert.deepEqual(await cuts(speech(seconds)), []);
  const near = (found, ...expected) => assert(found.length === expected.length && found.every((at, index) => Math.abs(at - expected[index]) < 0.11), `The cuts are at ${found}.`);
  // Of all pauses, the quietest one that leaves at least 20 seconds, and at most 30.
  near(await cuts(speech(40, [12, 13, 0], [21, 22, 0.02], [24, 24.4, 0.001], [35, 36, 0])), 24.2);
  near(await cuts(speech(30.1, [22, 22.4, 0])), 22.2);
  near(await cuts(speech(61, [20, 20.4, 0], [40.2, 40.6, 0])), 20.2, 40.4);
  near(await cuts(speech(61, [29.6, 30, 0], [59.4, 59.8, 0])), 29.8, 59.6);
  // Without any difference it still goes on.
  for (const recording of [samples(100), speech(100)]) for (const { length } of (await cuts(recording), parts)) assert(length <= 30 * RATE);
});
