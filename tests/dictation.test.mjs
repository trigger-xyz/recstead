import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import * as recstead from '../dist/index.js';
import { environment, flush, pending } from './helpers/media.mjs';

// The adapter for assistant-ui, used the way assistant-ui uses it. scripts/check-registry.mjs has the real assistant-ui.

const { outputFiles: [bundle] } = await build({ entryPoints: ['registry/dictation-adapter.ts'], bundle: true, write: false, format: 'cjs', packages: 'external' });
const module = { exports: {} };
new Function('require', 'module', bundle.text)(name => ({ recstead })[name], module);
const { createDictationAdapter } = module.exports;

/** One press of the microphone button. What happens is written down in the order in which assistant-ui learns of it. */
function press(t, media, adapter) {
  const session = adapter.listen(), seen = [];
  t.after(() => session.cancel());
  const status = () => session.status.type === 'ended' ? session.status.reason : session.status.type;
  const unsubscribes = [
    session.onSpeechStart(() => seen.push(['start', status()])),
    session.onSpeech(({ transcript, isFinal }) => seen.push([transcript, isFinal, status()])),
    session.onSpeechEnd(({ transcript }) => seen.push(['end', transcript, status()])),
  ];
  return { session, seen,
    /** assistant-ui does this when it is done with a dictation. */
    unsubscribe: () => { for (const unsubscribe of unsubscribes) unsubscribe(); },
    async begin() {
      await media.grant();
      const native = media.natives.at(-1);
      await media.event(native, 'start');
      return native;
    },
    /** The browser delivers what it has, and then says that it has stopped. */
    async deliver(native, text = 'sound') {
      await media.data(native, text);
      await media.event(native, 'stop');
      await settle();
    },
  };
}
const settle = async () => { await new Promise(setImmediate); await flush(); };
/** Everything that this test has not asked for would be an error message for the developer. */
function quiet(t) {
  const { error } = console, messages = [];
  console.error = (...parts) => messages.push(parts.join(' '));
  t.after(() => { console.error = error; assert.deepEqual(messages, []); });
  return messages;
}

test('the text of a recording goes into the chat box when the user stops', async t => {
  quiet(t);
  const media = environment(t), answers = [];
  const adapter = createDictationAdapter((recording, signal) => { const answer = { recording, signal, ...pending() }; answers.push(answer); return answer.promise; });
  const { session, seen, begin, deliver } = press(t, media, adapter);
  assert.deepEqual(session.status, { type: 'starting' });
  const native = await begin();
  assert.deepEqual(session.status, { type: 'running' });
  const stopped = session.stop();
  assert.equal(session.stop(), stopped);
  await deliver(native);
  assert.equal(media.tracks[0].readyState, 'ended', 'The microphone goes off before the text is there.');
  const [{ recording, signal, resolve }] = answers;
  assert.deepEqual([recording.blob.name, recording.completion, await recording.blob.text(), signal.aborted], ['recording.webm', 'complete', 'sound', false]);
  assert.deepEqual(session.status, { type: 'running' });
  resolve(' Hello there. ');
  await stopped;
  assert.deepEqual(seen, [['start', 'running'], ['Hello there.', true, 'running'], ['end', 'Hello there.', 'stopped']]);
  assert.deepEqual([session.status.type, session.status.reason, session.status.error], ['ended', 'stopped', undefined]);
  // Nothing can change it afterwards.
  session.cancel();
  await session.stop();
  assert.equal(session.status.reason, 'stopped');
  assert.equal(answers.length, 1);
});

test('without a function of its own it asks the route on the server', async t => {
  const messages = quiet(t);
  const media = environment(t, { recorderMime: 'audio/mp4' }), { fetch } = globalThis, requests = [];
  t.after(() => { globalThis.fetch = fetch; });
  let answer = () => Response.json({ text: 'From the server.' });
  globalThis.fetch = async (address, init) => { requests.push({ address, ...init }); return answer(); };
  const adapter = createDictationAdapter();
  const speak = async () => {
    const one = press(t, media, adapter), native = await one.begin();
    const stopped = one.session.stop();
    await one.deliver(native);
    await stopped;
    return one;
  };
  assert.deepEqual((await speak()).seen[1], ['From the server.', true, 'running']);
  const [{ address, method, headers, body, signal }] = requests;
  assert.deepEqual([address, method, headers, body.name, signal instanceof AbortSignal], ['/api/transcribe', 'POST', { 'Content-Type': 'audio/mp4' }, 'recording.m4a', true]);

  for (const [next, reason] of [[() => new Response('', { status: 502 }), 'Error: The server answered 502'], [() => { throw new TypeError('Failed to fetch'); }, 'TypeError: Failed to fetch']]) {
    answer = next;
    const { session, seen } = await speak();
    assert.deepEqual(session.status, { type: 'ended', reason: 'error', error: { code: 'network', message: reason } });
    assert.deepEqual(seen, [['start', 'running']]);
    assert.equal(messages.pop(), `Dictation error: network ${reason}`);
  }
});

test('nobody spoke', async t => {
  const messages = quiet(t);
  const media = environment(t);
  const { session, seen, begin, deliver } = press(t, media, createDictationAdapter(async () => ' \n'));
  const native = await begin(), stopped = session.stop();
  await deliver(native);
  await stopped;
  assert.deepEqual(session.status, { type: 'ended', reason: 'error', error: { code: 'no-speech', message: 'No speech was heard.' } });
  assert.deepEqual(seen, [['start', 'running']]);
  assert.match(messages.pop(), /no-speech/);
});

test('a failure of the microphone has the code that assistant-ui uses', async t => {
  const messages = quiet(t);
  const never = async () => assert.fail('There is nothing to transcribe.');
  for (const [name, code] of [['NotAllowedError', 'not-allowed'], ['NotFoundError', 'audio-capture'], ['NotReadableError', 'audio-capture'], ['OverconstrainedError', 'CONSTRAINTS_UNSATISFIED']]) {
    const media = environment(t);
    const { session, seen } = press(t, media, createDictationAdapter(never));
    media.requests[0].reject(new DOMException('Refused', name));
    await settle();
    assert.deepEqual([session.status.reason, session.status.error.code, seen], ['error', code, []], name);
    assert.equal(messages.pop(), `Dictation error: ${code} ${session.status.error.message}`);
    // assistant-ui may still ask it to stop.
    await session.stop();
  }
  const media = environment(t, { secure: false });
  const { session } = press(t, media, createDictationAdapter(never));
  await settle();
  assert.equal(session.status.error.code, 'INSECURE_CONTEXT');
  messages.pop();

  const empty = environment(t), silent = press(t, empty, createDictationAdapter(never));
  const native = await silent.begin();
  void silent.session.stop();
  await empty.event(native, 'stop');
  await settle();
  assert.equal(silent.session.status.error.code, 'no-speech');
  messages.pop();
});

test('what was said before the microphone was unplugged becomes text', async t => {
  const messages = quiet(t);
  const media = environment(t), heard = [];
  const { session, seen, begin, deliver } = press(t, media, createDictationAdapter(async recording => { heard.push(recording); return 'Half a sentence'; }));
  const native = await begin();
  await media.data(native, 'half');
  await media.event(media.tracks[0], 'ended');
  await deliver(native, ' a sentence');
  assert.deepEqual([heard[0].completion, await heard[0].blob.text()], ['partial', 'half a sentence']);
  assert.deepEqual(seen, [['start', 'running'], ['Half a sentence', true, 'running'], ['end', 'Half a sentence', 'error']]);
  assert.equal(session.status.error.code, 'audio-capture');
  assert.match(messages.pop(), /audio-capture/);

  // The first reason counts, also if there is no text in the end.
  for (const transcribe of [async () => '', async () => { throw new Error('The server is gone'); }]) {
    const next = press(t, media, createDictationAdapter(transcribe)), native = await next.begin();
    await media.data(native, 'half');
    await media.event(media.tracks.at(-1), 'ended');
    await next.deliver(native);
    assert.deepEqual([next.session.status.error.code, next.seen], ['audio-capture', [['start', 'running']]]);
    assert.match(messages.pop(), /audio-capture/);
  }
});

test('a recording larger than the route accepts is cut, and says so', async t => {
  const messages = quiet(t);
  const media = environment(t), sizes = [];
  const adapter = createDictationAdapter(async ({ bytes }) => { sizes.push(bytes); return 'The beginning.'; });
  const { session, seen, begin, deliver } = press(t, media, adapter), native = await begin();
  await media.data(native, 'x'.repeat(4 * 1024 * 1024));
  assert.equal(native.state, 'recording');
  await media.data(native, 'x');
  await deliver(native);
  assert.deepEqual([sizes, seen.at(-1), session.status.error.code], [[4 * 1024 * 1024], ['end', 'The beginning.', 'error'], 'BUFFER_LIMIT']);
  assert.match(messages.pop(), /BUFFER_LIMIT/);
});

test('a recording that ends by itself is transcribed without another press', async t => {
  quiet(t);
  const media = environment(t);
  const { session, seen, begin, deliver } = press(t, media, createDictationAdapter(async () => 'Three minutes.'));
  const native = await begin();
  assert.equal(native.options.audioBitsPerSecond, 32_000);
  media.advance(179_999);
  assert.equal(native.state, 'recording');
  media.advance(1);
  assert.equal(native.state, 'inactive');
  await deliver(native);
  assert.deepEqual(seen.at(-1), ['end', 'Three minutes.', 'stopped']);
  assert.equal(session.status.reason, 'stopped');
});

test('cancelling works in every step, and no text arrives afterwards', async t => {
  quiet(t);
  const media = environment(t), answers = [];
  const adapter = createDictationAdapter((_, signal) => { const answer = { signal, ...pending() }; answers.push(answer); return answer.promise; });

  // Before the browser has answered. Its late answer switches nothing on.
  for (const end of ['cancel', 'stop']) {
    const early = press(t, media, adapter);
    void early.session[end]();
    await settle();
    assert.deepEqual([early.session.status.reason, early.session.status.error], ['cancelled', undefined], end);
    const input = await media.grant();
    assert.equal(input.getTracks()[0].readyState, 'ended');
    assert.deepEqual(early.seen, []);
  }

  const during = press(t, media, adapter);
  await during.begin();
  during.session.cancel();
  assert.deepEqual([during.session.status.reason, media.tracks.at(-1).readyState], ['cancelled', 'ended']);
  await settle();
  assert.equal(answers.length, 0);

  // The browser has just said that it records, or that it has stopped.
  const running = press(t, media, adapter);
  await media.grant();
  media.natives.at(-1).dispatchEvent(new Event('start'));
  running.session.cancel();
  await settle();
  assert.deepEqual([running.session.status.reason, media.tracks.at(-1).readyState, running.seen], ['cancelled', 'ended', []]);
  const finished = press(t, media, adapter), last = await finished.begin();
  void finished.session.stop();
  await media.data(last, 'sound');
  last.dispatchEvent(new Event('stop'));
  finished.session.cancel();
  await settle();
  assert.deepEqual([finished.session.status.reason, finished.seen, answers.length], ['cancelled', [['start', 'running']], 0]);

  // While the text is on its way, whether the request then fails or still brings it.
  for (const late of [answer => answer.reject(answer.signal.reason), answer => answer.resolve('Too late')]) {
    const after = press(t, media, adapter), native = await after.begin();
    const stopped = after.session.stop();
    await after.deliver(native);
    after.session.cancel();
    const answer = answers.at(-1);
    assert.equal(answer.signal.aborted, true);
    late(answer);
    await stopped;
    assert.deepEqual([after.session.status.reason, after.seen], ['cancelled', [['start', 'running']]]);
  }
});

test('each press has a recording of its own, and whoever stops listening hears nothing', async t => {
  quiet(t);
  const media = environment(t);
  let count = 0;
  const adapter = createDictationAdapter(async () => `Text ${++count}`);
  const first = press(t, media, adapter), native = await first.begin();
  const forget = first.session.onSpeech(() => assert.fail('No longer listening.'));
  forget();
  const stopped = first.session.stop();
  const second = press(t, media, adapter), next = await second.begin();
  await first.deliver(native);
  await stopped;
  assert.deepEqual([first.seen.at(-1)[1], second.session.status.type], ['Text 1', 'running']);
  void second.session.stop();
  await second.deliver(next);
  assert.equal(second.seen.at(-1)[1], 'Text 2');
});

/** The threads of a chat, as far as the adapter looks at them. The real ones are in scripts/check-registry.mjs. */
function chat(...ids) {
  const listeners = new Set();
  let state = { mainThreadId: ids[0], threadItems: Object.fromEntries(ids.map(id => [id, { id }])) }, known = state;
  const change = next => { state = { ...state, ...next }; for (const listener of listeners) listener(); };
  return {
    listeners,
    /** While React hides the page, the real list too knows nothing new unless somebody follows it. */
    getState: () => { if (listeners.size > 0) known = state; return known; },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    open: mainThreadId => change({ mainThreadId }),
    /** assistant-ui first opens another thread, and removes this one a moment later. */
    async remove(id) { await null; const threadItems = { ...state.threadItems }; delete threadItems[id]; change({ threadItems }); },
  };
}

test('a recording ends when the user opens another thread, and its text goes where it began', async t => {
  quiet(t);
  const media = environment(t), answers = [], threads = chat('a', 'b');
  const adapter = createDictationAdapter(() => { const answer = pending(); answers.push(answer); return answer.promise; });
  const leave = adapter.follow(threads);
  const first = press(t, media, adapter), native = await first.begin();
  // Everything else that happens in the list changes nothing.
  threads.open('a');
  assert.equal(native.state, 'recording');
  threads.open('b');
  assert.equal(native.state, 'inactive');
  await first.deliver(native);
  assert.equal(media.tracks[0].readyState, 'ended');
  media.advance(500);
  await settle();
  // The first one still waits for its text when the user speaks in the other thread.
  const second = press(t, media, adapter), next = await second.begin();
  answers[0].resolve('For the first.');
  await settle();
  threads.open('b');
  assert.deepEqual([first.seen.at(-1), second.seen, second.session.status.type, next.state], [['end', 'For the first.', 'stopped'], [['start', 'running']], 'running', 'recording']);
  // A third one ends the second, because there is one microphone and one speaker.
  const third = press(t, media, adapter);
  assert.deepEqual([next.state, third.session.status.type], ['inactive', 'starting']);
  await second.deliver(next);
  answers[1].resolve('For the second.');
  await settle();
  assert.deepEqual(second.seen.at(-1), ['end', 'For the second.', 'stopped']);
  third.session.cancel();
  threads.open('a');
  await settle();
  assert.deepEqual([third.session.status.reason, third.seen, answers.length], ['cancelled', [], 2]);

  // Leaving the page ends it too, and nobody listens to the threads any more when its text is there.
  const last = press(t, media, adapter), native4 = await last.begin();
  leave();
  assert.deepEqual([native4.state, threads.listeners.size], ['inactive', 1]);
  await last.deliver(native4);
  answers[2].resolve('For the last.');
  await settle();
  assert.deepEqual([last.seen.at(-1), threads.listeners.size], [['end', 'For the last.', 'stopped'], 0]);
  // A page that comes back, as React does with one that it has kept, goes on as before.
  adapter.follow(threads);
  const back = press(t, media, adapter), native5 = await back.begin();
  threads.open('b');
  assert.equal(native5.state, 'inactive');
});

test('what was said in a thread that the user deletes goes to no speech service', async t => {
  quiet(t);
  const media = environment(t), signals = [], threads = chat('a', 'b', 'c');
  const adapter = createDictationAdapter((_, signal) => { signals.push(signal); return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }); });
  adapter.follow(threads);
  const { session, seen, begin, deliver } = press(t, media, adapter), native = await begin();
  threads.open('b');
  await deliver(native);
  await threads.remove('a');
  media.advance(500);
  await settle();
  assert.deepEqual([session.status.reason, media.tracks[0].readyState, signals.length, seen], ['cancelled', 'ended', 0, [['start', 'running']]]);

  // Nor does anybody wait for the text of one that has just been sent.
  const sent = press(t, media, adapter), other = await sent.begin();
  threads.open('c');
  await sent.deliver(other);
  media.advance(499);
  await settle();
  assert.equal(signals.length, 0);
  media.advance(1);
  await settle();
  assert.equal(signals[0].aborted, false);
  await threads.remove('b');
  await settle();
  assert.deepEqual([signals[0].aborted, sent.session.status.reason, sent.seen], [true, 'cancelled', [['start', 'running']]]);
});

test('deleting a thread also cancels its recording when the user has begun to speak in another one', async t => {
  quiet(t);
  const media = environment(t), sent = [], threads = chat('a', 'b', 'c');
  const adapter = createDictationAdapter(async ({ blob }) => { sent.push(await blob.text()); return 'Hello.'; });
  adapter.follow(threads);
  const deleted = press(t, media, adapter), native = await deleted.begin();
  threads.open('b');
  await deleted.deliver(native, 'in a');
  const kept = press(t, media, adapter), other = await kept.begin();
  await threads.remove('a');
  media.advance(500);
  await settle();
  assert.deepEqual([deleted.session.status.reason, sent, other.state], ['cancelled', [], 'recording']);
  // The next one is still followed, and its text arrives.
  threads.open('c');
  assert.equal(other.state, 'inactive');
  await kept.deliver(other, 'in b');
  media.advance(500);
  await settle();
  assert.deepEqual([sent, kept.seen.at(-1)], [['in b'], ['end', 'Hello.', 'stopped']]);
});

test('deleting a thread counts also after the page was left, such as when React has hidden it', async t => {
  quiet(t);
  const media = environment(t), signals = [], threads = chat('a', 'b', 'c');
  const adapter = createDictationAdapter((_, signal) => { signals.push(signal); return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }); });
  const leave = adapter.follow(threads);
  const first = press(t, media, adapter), native = await first.begin();
  threads.open('b');
  await first.deliver(native);
  leave();
  await threads.remove('a');
  media.advance(500);
  await settle();
  assert.deepEqual([first.session.status.reason, signals.length, threads.listeners.size], ['cancelled', 0, 0]);

  // Sent already, the request ends with the thread.
  const leaveAgain = adapter.follow(threads);
  threads.subscribe(() => {})();
  const second = press(t, media, adapter), other = await second.begin();
  leaveAgain();
  await second.deliver(other);
  assert.equal(signals.length, 1);
  threads.open('c');
  assert.equal(signals[0].aborted, false);
  await threads.remove('b');
  await settle();
  assert.deepEqual([signals[0].aborted, second.session.status.reason, second.seen, threads.listeners.size], [true, 'cancelled', [['start', 'running']], 0]);
  // The list of another chat knows nothing of this one's threads, which are not deleted for that.
  adapter.follow(threads);
  const third = press(t, media, adapter), last = await third.begin();
  adapter.follow(chat('x'));
  assert.deepEqual([last.state, third.session.status.type], ['recording', 'running']);
});

test('a text that never comes is given up after two minutes, whoever writes it', async t => {
  const messages = quiet(t);
  const media = environment(t), { fetch } = globalThis, signals = [];
  t.after(() => { globalThis.fetch = fetch; });
  const never = signal => { signals.push(signal); return new Promise(() => {}); };
  // Half of an answer is none.
  const half = async () => new Response(new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode('{"text":')) }));
  const adapters = [
    () => { globalThis.fetch = (_, { signal }) => never(signal); return createDictationAdapter(); },
    () => { globalThis.fetch = (_, { signal }) => { signals.push(signal); return half(); }; return createDictationAdapter(); },
    () => createDictationAdapter((_, signal) => never(signal)),
  ];
  for (const create of adapters) {
    const { session, seen, begin, deliver } = press(t, media, create()), native = await begin();
    const stopped = session.stop();
    await deliver(native);
    media.advance(119_999);
    await settle();
    assert.deepEqual([session.status.type, signals.at(-1).aborted], ['running', false]);
    media.advance(1);
    await stopped;
    assert.deepEqual([session.status.error, signals.at(-1).aborted, seen], [{ code: 'network', message: 'Error: No answer in time' }, true, [['start', 'running']]]);
    assert.match(messages.pop(), /No answer in time/);
  }
  assert.equal(media.timers.size, 0);

  // A function can look after itself, such as one that has to load its model first.
  const answer = pending(), patient = press(t, media, createDictationAdapter(() => answer.promise, { deadline: false })), native = await patient.begin();
  await patient.deliver(native);
  media.advance(30 * 60_000);
  await settle();
  assert.equal(patient.session.status.type, 'running');
  answer.resolve('At last.');
  await settle();
  assert.deepEqual([patient.seen.at(-1), media.timers.size], [['end', 'At last.', 'stopped'], 0]);
});

test('a cancelled dictation does not wait for a function that ignores its signal', async t => {
  quiet(t);
  const media = environment(t);
  const { session, seen, begin, deliver } = press(t, media, createDictationAdapter(() => new Promise(() => {}))), native = await begin();
  const stopped = session.stop();
  await deliver(native);
  session.cancel();
  await stopped;
  assert.deepEqual([session.status.reason, seen], ['cancelled', [['start', 'running']]]);
});

test('an adapter knows only its own chat', async t => {
  quiet(t);
  const media = environment(t), threads = [chat('a', 'b'), chat('a', 'b')];
  const adapters = threads.map(() => createDictationAdapter(async () => 'Hello.')), leave = adapters.map((adapter, index) => adapter.follow(threads[index]));
  const { session, begin } = press(t, media, adapters[1]), native = await begin();
  threads[0].open('b');
  leave[0]();
  assert.deepEqual([native.state, session.status.type], ['recording', 'running']);
  // One that follows no threads is ended by its button alone.
  const alone = createDictationAdapter(async () => 'Hello.'), pressed = press(t, media, alone), other = await pressed.begin();
  alone.follow(threads[0]);
  threads[0].open('a');
  assert.deepEqual([other.state, pressed.session.status.type], ['recording', 'running']);
});

test('without anybody who waits for it, a recording is not transcribed', async t => {
  quiet(t);
  const media = environment(t), answers = [];
  const adapter = createDictationAdapter((_, signal) => { const answer = { signal, ...pending() }; answers.push(answer); return answer.promise; });
  // This is how assistant-ui replaces a dictation with the next one.
  const replaced = press(t, media, adapter), native = await replaced.begin();
  replaced.unsubscribe();
  await replaced.session.stop();
  assert.deepEqual([native.state, media.tracks[0].readyState, replaced.session.status.reason, answers.length], ['inactive', 'ended', 'cancelled', 0]);

  const late = press(t, media, adapter), other = await late.begin(), stopped = late.session.stop();
  await late.deliver(other);
  assert.equal(answers[0].signal.aborted, false);
  late.unsubscribe();
  assert.equal(answers[0].signal.aborted, true);
  answers[0].reject(answers[0].signal.reason);
  await stopped;
  assert.deepEqual([late.session.status.reason, late.seen], ['cancelled', [['start', 'running']]]);

  // At the end of an ordinary one it does the same, and that changes nothing.
  const usual = press(t, media, adapter), last = await usual.begin();
  usual.session.onSpeechEnd(usual.unsubscribe);
  void usual.session.stop();
  await usual.deliver(last);
  answers[1].resolve('Hello.');
  await settle();
  assert.deepEqual([usual.seen.at(-1), usual.session.status.reason], [['end', 'Hello.', 'stopped'], 'stopped']);

  // Somebody who needs only the first words is no reason to call it cancelled either.
  const session = adapter.listen(), heard = [], forget = session.onSpeech(({ transcript }) => { heard.push(transcript); forget(); });
  await media.grant();
  await media.event(media.natives.at(-1), 'start');
  const over = session.stop();
  await media.data(media.natives.at(-1), 'sound');
  await media.event(media.natives.at(-1), 'stop');
  await settle();
  answers[2].resolve('Hello.');
  await over;
  assert.deepEqual([heard, session.status.reason], [['Hello.'], 'stopped']);
});

test('a listener that fails stops neither the others nor the end of the recording', async t => {
  quiet(t);
  const media = environment(t), adapter = createDictationAdapter(async () => 'Hello.');
  const session = adapter.listen(), fail = part => () => { throw new Error(`The ${part} listener`); };
  session.onSpeechStart(fail('start'));
  session.onSpeech(fail('text'));
  session.onSpeechEnd(fail('end'));
  await media.grant();
  await media.event(media.natives[0], 'start');
  const heard = [];
  session.onSpeech(({ transcript }) => heard.push(transcript));
  session.onSpeechEnd(({ transcript }) => heard.push(`${transcript} (${session.status.reason})`));
  assert.equal(session.status.type, 'running');
  const stopped = session.stop();
  await media.data(media.natives[0], 'sound');
  await media.event(media.natives[0], 'stop');
  await stopped;
  assert.deepEqual([heard, session.status.reason, media.tracks[0].readyState], [['Hello.', 'Hello. (stopped)'], 'stopped', 'ended']);
  assert.deepEqual(media.reports.map(({ message }) => message), ['The start listener', 'The text listener', 'The end listener']);
});
