import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createRecorder, getCapabilities, isRecorderFailure } from '../dist/index.js';
import { environment, flush, Stream, stream, Track } from './helpers/media.mjs';
const rejects = (promise, code) => assert.rejects(promise, error => isRecorderFailure(error) && error.code === code);
/** Capabilities with an ordinary object for the formats, which assert can compare. */
const plain = capabilities => ({ ...capabilities, mimeSupport: { ...capabilities.mimeSupport } });

async function complete(env, recorder, native, text = 'final') {
  const stopping = recorder.stop();
  await env.data(native, text);
  await env.event(native, 'stop');
  return stopping;
}

test('import and construction read no browser APIs and snapshots are stable and frozen', () => {
  const entry = new URL('../dist/index.js', import.meta.url).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    for (const key of ['window', 'navigator', 'MediaRecorder', 'URL', 'performance', 'document'])
      Object.defineProperty(globalThis, key, { configurable: true, get() { throw new Error(key); } });
    const { createRecorder } = await import(${JSON.stringify(entry)});
    const r = createRecorder();
    if (r.getSnapshot() !== r.getSnapshot() || r.getSnapshot().status !== 'idle') throw new Error('snapshot');
  `]);
  const recorder = createRecorder();
  assert.ok(Object.isFrozen(recorder.getSnapshot()));
  assert.ok(Object.isFrozen(recorder.getSnapshot().timing));
  assert.deepEqual(recorder.getSnapshot(), { status: 'idle', sessionId: null, result: null, error: null, permissionPending: false,
    trackMuted: false, timing: { activeMs: 0, activeSince: null, startedAt: null } });
  assert.deepEqual(plain(getCapabilities(['audio/webm'])), { environment: 'server', secureContext: null, mediaRecorder: false,
    microphone: false, mimeSupport: { 'audio/webm': null } });
});

test('capabilities, insecure context and unsupported formats never request media', async t => {
  const env = environment(t, { secure: false });
  assert.deepEqual({ ...getCapabilities(['audio/webm', 'audio/mp3']).mimeSupport }, { 'audio/webm': true, 'audio/mp3': false });
  const recorder = env.create();
  await rejects(recorder.start(), 'INSECURE_CONTEXT');
  globalThis.isSecureContext = true;
  assert.deepEqual(plain(getCapabilities(['audio/webm'])), { environment: 'browser', secureContext: true, mediaRecorder: true,
    microphone: true, mimeSupport: { 'audio/webm': true } });
  await rejects(recorder.start({ mime: { candidates: ['audio/mp3'], fallback: 'error' } }), 'UNSUPPORTED_FORMAT');
  assert.equal(env.requests.length, 0);
  delete globalThis.MediaRecorder.isTypeSupported;
  assert.equal(getCapabilities(['audio/webm']).mimeSupport['audio/webm'], null);
  await rejects(recorder.start({ mime: { candidates: ['audio/webm'], fallback: 'error' } }), 'UNSUPPORTED_FORMAT');
  // A page without HTTPS does not even have the object that would give the microphone. That is not the browser's fault.
  delete globalThis.navigator.mediaDevices;
  assert.equal(getCapabilities().microphone, false);
  await rejects(recorder.start(), 'UNSUPPORTED_ENVIRONMENT');
  globalThis.isSecureContext = false;
  assert.deepEqual([getCapabilities().microphone, getCapabilities().secureContext], [false, false]);
  await rejects(recorder.start(), 'INSECURE_CONTEXT');
});

test('start resolves on its event and stop awaits all final bytes and terminal stop', async t => {
  const env = environment(t, { resetMimeOnStop: true });
  const recorder = env.create();
  const states = [];
  recorder.subscribe(() => states.push(recorder.getSnapshot().status));
  const starting = recorder.start();
  assert.equal(env.requests.length, 1);
  assert.equal(recorder.getSnapshot().status, 'acquiring');
  await env.grant();
  const native = env.natives[0];
  assert.equal(recorder.getSnapshot().status, 'initializing');
  assert.deepEqual(native.commands, [['start', 1000]]);
  await env.event(native, 'start');
  const info = await starting;
  assert.ok(Object.isFrozen(info));
  assert.equal(await recorder.start(), info);
  await rejects(recorder.start({}), 'BUSY');
  await env.data(native, 'first', 'audio/webm;codecs=opus');
  const stable = recorder.getSnapshot();
  await env.data(native, '', 'audio/webm');
  assert.equal(recorder.getSnapshot(), stable);
  const stopping = recorder.stop();
  const repeated = recorder.stop();
  let settled = false;
  void stopping.then(() => { settled = true; });
  await env.data(native, 'last', 'audio/webm;codecs=opus');
  assert.equal(settled, false);
  assert.equal(env.tracks[0].stops, 0);
  await env.event(native, 'stop');
  const result = await stopping;
  assert.equal(await repeated, result);
  assert.equal(await recorder.stop(), result);
  assert.equal(await result.blob.text(), 'firstlast');
  assert.equal(result.mimeType, 'audio/webm;codecs=opus');
  assert.equal(result.recorderMimeType, 'audio/webm;codecs=opus');
  assert.equal(result.bytes, 9);
  assert.equal(result.completion, 'complete');
  assert.equal(env.tracks[0].stops, 1);
  assert.equal(native.listenerCount, 0);
  assert.equal(env.tracks[0].listenerCount, 0);
  assert.equal(env.document.listenerCount, 0);
  assert.equal(env.timers.size, 0);
  assert.deepEqual(states, ['acquiring', 'initializing', 'recording', 'stopping', 'finalizing', 'ready']);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.warnings));
});

test('cancelled permission returns promptly, blocks overlapping acquisition and releases every late track', async t => {
  const env = environment(t);
  const recorder = env.create();
  const starting = recorder.start();
  assert.equal(recorder.start(), starting);
  env.advance(1000000);
  assert.equal(recorder.getSnapshot().status, 'acquiring');
  assert.equal(await recorder.stop(), null);
  await rejects(starting, 'CANCELLED');
  assert.equal(recorder.getSnapshot().permissionPending, true);
  await rejects(recorder.start(), 'ACQUISITION_PENDING');
  assert.equal(env.requests.length, 1);
  const audio = new Track(), other = new Track(); other.kind = 'video';
  await env.grant(0, stream(audio, other));
  assert.equal(audio.stops, 1); assert.equal(other.stops, 1);
  assert.equal(env.natives.length, 0);
  assert.equal(recorder.getSnapshot().permissionPending, false);
  const { native } = await env.begin(recorder);
  await complete(env, recorder, native);
});

test('late acquisition rejection is consumed after cancel and dispose', async t => {
  const env = environment(t);
  for (const operation of ['cancel', 'dispose']) {
    const recorder = env.create();
    const start = recorder.start();
    await recorder[operation]();
    await rejects(start, 'CANCELLED');
    env.requests.at(-1).reject(new DOMException('private device label', 'NotAllowedError'));
    await flush();
    assert.equal(recorder.getSnapshot().error, null);
    assert.equal(recorder.getSnapshot().permissionPending, false);
    assert.equal(recorder.getSnapshot().status, operation === 'dispose' ? 'disposed' : 'idle');
  }
});

test('disposed controllers release late grants without constructing a recorder', async t => {
  const env = environment(t);
  const recorder = env.create();
  const start = recorder.start();
  const disposal = recorder.dispose();
  assert.equal(recorder.dispose(), disposal);
  await rejects(start, 'CANCELLED');
  await disposal;
  const source = await env.grant();
  assert.equal(source.getTracks()[0].stops, 1);
  assert.equal(env.natives.length, 0);
  for (const method of ['start', 'stop', 'pause', 'resume', 'cancel', 'reset']) await rejects(recorder[method](), 'DISPOSED');
});

test('stop from initializing notification cancels before recorder construction', async t => {
  const env = environment(t);
  const recorder = env.create();
  let stopping;
  recorder.subscribe(() => {
    if (recorder.getSnapshot().status === 'initializing') stopping = recorder.stop();
  });
  const starting = recorder.start();
  await env.grant();
  await rejects(starting, 'CANCELLED');
  assert.equal(await stopping, null);
  assert.equal(env.natives.length, 0);
  assert.equal(env.tracks[0].stops, 1);
});

test('stop after native start invocation rejects start without a late event restoring recording', async t => {
  const env = environment(t);
  const recorder = env.create();
  const starting = recorder.start();
  await env.grant();
  const native = env.natives[0];
  const stopping = recorder.stop();
  await rejects(starting, 'CANCELLED');
  await rejects(recorder.start(), 'BUSY');
  await env.event(native, 'start');
  assert.equal(recorder.getSnapshot().status, 'stopping');
  await env.data(native, 'tail');
  await env.event(native, 'stop');
  assert.equal((await stopping).completion, 'complete');
});

test('native acquisition errors map safely and failed stop returns the same failure', async t => {
  const env = environment(t);
  const mapping = {
    NotAllowedError: 'PERMISSION_DENIED', SecurityError: 'PERMISSION_DENIED',
    NotFoundError: 'DEVICE_NOT_FOUND', NotReadableError: 'DEVICE_UNAVAILABLE',
    AbortError: 'DEVICE_UNAVAILABLE', OverconstrainedError: 'CONSTRAINTS_UNSATISFIED', Error: 'RECORDING_FAILED',
  };
  for (const [name, code] of Object.entries(mapping)) {
    const recorder = env.create();
    const starting = recorder.start();
    const cause = new DOMException('sensitive source', name);
    env.requests.at(-1).reject(cause);
    await rejects(starting, code);
    const error = recorder.getSnapshot().error;
    assert.equal(error.cause, cause);
    assert.equal(error.nativeName, name);
    assert.ok(!error.message.includes('sensitive'));
    await assert.rejects(recorder.stop(), candidate => candidate === error);
    await recorder.reset();
    assert.equal(recorder.getSnapshot().status, 'idle');
  }
});

test('every listener hears of a start that fails, and nothing is in the way of the next one', async t => {
  const cause = new DOMException('sensitive source', 'NotAllowedError');
  const refuse = () => { throw cause; };
  for (const [name, [code, prepare, answer]] of Object.entries({
    // What is missing is noticed before anybody is asked for the microphone.
    'no MediaRecorder': ['UNSUPPORTED_ENVIRONMENT', () => { delete globalThis.MediaRecorder; }],
    'no mediaDevices': ['UNSUPPORTED_ENVIRONMENT', () => { delete navigator.mediaDevices; }],
    'a page that may not even look': ['UNSUPPORTED_ENVIRONMENT', () => { Object.defineProperty(navigator, 'mediaDevices', { get: refuse }); }],
    'getUserMedia throws': ['PERMISSION_DENIED', () => { navigator.mediaDevices.getUserMedia = refuse; }],
    'getUserMedia rejects': ['PERMISSION_DENIED', () => {}, request => { request.reject(cause); }],
    'a stream that cannot be read': ['RECORDING_FAILED', () => {}, request => { request.resolve({ getTracks: refuse }); }],
  })) await t.test(name, async t => {
    const env = environment(t);
    prepare();
    const recorder = env.create();
    const heard = [];
    recorder.subscribe(() => { heard.push(recorder.getSnapshot().status); });
    recorder.onEvent(event => { heard.push(event.type === 'state' ? `state ${event.snapshot.status}` : `${event.type} ${event.error.code}`); });
    for (const attempt of [1, 2]) {
      const starting = recorder.start();
      assert.equal(env.requests.length, answer ? attempt : 0);
      answer?.(env.requests.at(-1));
      await rejects(starting, code);
      assert.deepEqual(heard.slice(-3), ['failed', 'state failed', `error ${code}`]);
      const { error, permissionPending } = recorder.getSnapshot();
      assert.deepEqual([error.sessionId, permissionPending], [String(attempt), false]);
    }
  });
});

test('constructor and native start failures release owned tracks and listeners', async t => {
  for (const [point, name, code] of [['constructorError', 'NotSupportedError', 'UNSUPPORTED_FORMAT'], ['startError', 'NotSupportedError', 'UNSUPPORTED_FORMAT'],
    ['constructorError', 'SecurityError', 'RECORDING_FAILED'], ['startError', 'UnknownError', 'RECORDING_FAILED']]) {
    await t.test(`${point} ${name}`, async t => {
      const env = environment(t, { [point]: new DOMException('cannot encode', name) });
      const recorder = env.create();
      const starting = recorder.start();
      await env.grant();
      await rejects(starting, code);
      assert.equal(env.constructions.length, 1, 'a failed recorder is not constructed again');
      assert.equal(env.tracks[0].stops, 1);
      assert.equal(env.tracks[0].listenerCount, 0);
      assert.equal(env.natives[0]?.listenerCount ?? 0, 0);
      assert.equal(env.timers.size, 0);
    });
  }
});

test('initialization timeout releases resources without timing out pending permission', async t => {
  const env = environment(t);
  const recorder = env.create({ initializationTimeoutMs: 1000 });
  const starting = recorder.start();
  env.advance(50000);
  assert.equal(recorder.getSnapshot().status, 'acquiring');
  await env.grant();
  env.advance(1000);
  await rejects(starting, 'INITIALIZATION_TIMEOUT');
  assert.equal(env.tracks[0].stops, 1);
  assert.equal(env.natives[0].state, 'inactive', 'the recorder of the browser is stopped too');
  assert.equal(env.natives[0].listenerCount, 0);
  await env.event(env.natives[0], 'start');
  assert.equal(recorder.getSnapshot().status, 'failed');
});

test('a recorder that ends before it has started says why, and not that somebody cancelled', async t => {
  for (const [readyState, code] of [['live', 'EMPTY_OUTPUT'], ['ended', 'SOURCE_ENDED']]) {
    const env = environment(t);
    const recorder = env.create();
    const starting = recorder.start();
    const input = await env.grant();
    input.getTracks()[0].readyState = readyState;
    env.natives[0].state = 'inactive';
    await env.event(env.natives[0], 'stop');
    await rejects(starting, code);
  }
});

test('the limit for the start no longer counts after stop()', async t => {
  const env = environment(t);
  const recorder = env.create({ initializationTimeoutMs: 1000, finalizationTimeoutMs: 5000 });
  const starting = recorder.start();
  await env.grant();
  env.advance(999);
  const stopping = recorder.stop();
  await rejects(starting, 'CANCELLED');
  env.advance(4000);
  assert.equal(recorder.getSnapshot().status, 'stopping');
  await env.data(env.natives[0], 'a little');
  await env.event(env.natives[0], 'stop');
  assert.equal((await stopping).completion, 'complete');
});

test('a recorder that refuses a command is what the failure names', async t => {
  const refusal = new DOMException('no encoder', 'UnknownError');
  const env = environment(t, { stopError: refusal });
  const recorder = env.create({ finalizationTimeoutMs: 1000 });
  for (const command of ['stop', 'pause', 'resume']) {
    const { native } = await env.begin(recorder);
    await env.data(native, 'kept');
    if (command === 'resume') { const pausing = recorder.pause(); await env.event(native, 'pause'); await pausing; }
    if (command !== 'stop') native[command] = () => { throw refusal; };
    const answer = recorder[command]();
    if (command !== 'stop') await rejects(answer, 'CANCELLED');
    // Not only when the browser has had its time to confirm it.
    assert.equal(recorder.getSnapshot().status, 'stopping');
    env.advance(1000);
    await assert.rejects(recorder.stop(), error => error.code === 'RECORDING_FAILED' && error.cause === refusal && error.partial.bytes === 4, command);
    if (command === 'stop') await rejects(answer, 'RECORDING_FAILED');
  }
});

test('native error preserves trailing output as partial and keeps the first cause', async t => {
  const env = environment(t);
  const recorder = env.create({ finalizationTimeoutMs: 1000 });
  const errors = [], results = [];
  recorder.onEvent(event => { if (event.type === 'error') errors.push(event.error); if (event.type === 'result') results.push(event.result); });
  const { native } = await env.begin(recorder);
  await env.data(native, 'prefix');
  const cause = new DOMException('encoder failed', 'UnknownError');
  await env.event(native, 'error', { error: cause });
  await env.data(native, 'tail');
  await env.event(native, 'error', { error: new Error('secondary') });
  const stopping = recorder.stop();
  await env.event(native, 'stop');
  await rejects(stopping, 'RECORDING_FAILED');
  assert.equal(errors.length, 1); assert.equal(results.length, 0);
  assert.equal(errors[0].cause, cause);
  assert.equal(await errors[0].partial.blob.text(), 'prefixtail');
  assert.equal(errors[0].partial.completion, 'partial');
  assert.equal(recorder.getSnapshot().result, errors[0].partial);
});

test('missing final event fails with partial output and ignores all stale events', async t => {
  const env = environment(t);
  const recorder = env.create({ finalizationTimeoutMs: 1000 });
  const { native } = await env.begin(recorder);
  await env.data(native, 'prefix');
  const stopping = recorder.stop();
  env.advance(1000);
  await rejects(stopping, 'FINALIZATION_TIMEOUT');
  const partial = recorder.getSnapshot().result;
  assert.equal(partial.reason, 'finalization-timeout');
  assert.equal(env.tracks[0].stops, 1);
  const next = await env.begin(recorder);
  await env.data(native, 'late contamination');
  await env.event(native, 'stop');
  const result = await complete(env, recorder, next.native, 'new');
  assert.equal(await result.blob.text(), 'new');
  assert.equal(await partial.blob.text(), 'prefix');
});

test('prior recorder failure survives a later finalization deadline', async t => {
  const env = environment(t);
  const recorder = env.create({ finalizationTimeoutMs: 1000 });
  const { native } = await env.begin(recorder);
  await env.data(native, 'prefix');
  await env.event(native, 'error', { error: new Error('original') });
  env.advance(1000);
  await rejects(recorder.stop(), 'RECORDING_FAILED');
  assert.equal(recorder.getSnapshot().result.reason, 'recorder-error');
});

test('zero-byte output fails only at the terminal stop barrier', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  const stopping = recorder.stop();
  await env.data(native, '');
  assert.equal(recorder.getSnapshot().status, 'stopping');
  await env.event(native, 'stop');
  await rejects(stopping, 'EMPTY_OUTPUT');
  assert.equal(recorder.getSnapshot().result, null);
});

test('byte overflow rejects the whole chunk and retains a contiguous bounded prefix', async t => {
  const env = environment(t);
  const recorder = env.create({ maxBytes: 5 });
  const { native } = await env.begin(recorder);
  await env.data(native, '12345');
  assert.equal(recorder.getSnapshot().status, 'recording');
  await env.data(native, 'overflow');
  await env.data(native, 'tail');
  const stopping = recorder.stop();
  await env.event(native, 'stop');
  await rejects(stopping, 'BUFFER_LIMIT');
  const result = recorder.getSnapshot().result;
  assert.equal(await result.blob.text(), '12345');
  assert.equal(result.bytes, 5);
  assert.equal(result.receivedBytes, 17);
  assert.equal(result.reason, 'byte-limit');
});

test('single oversized first event produces no partial and final chunks have no byte exemption', async t => {
  const env = environment(t);
  const recorder = env.create({ maxBytes: 3 });
  let { native } = await env.begin(recorder);
  await env.data(native, 'oversized');
  await env.event(native, 'stop');
  await rejects(recorder.stop(), 'BUFFER_LIMIT');
  assert.equal(recorder.getSnapshot().result, null);
  ({ native } = await env.begin(recorder));
  await env.data(native, 'fit');
  const stopping = recorder.stop();
  await env.data(native, 'tail');
  await env.event(native, 'stop');
  await rejects(stopping, 'BUFFER_LIMIT');
  assert.equal(recorder.getSnapshot().result.bytes, 3);
});

test('pause and resume coalesce adjacent requests, preserve opposite ordering and exclude pauses', async t => {
  const env = environment(t);
  const recorder = env.create({ maxActiveMs: 1000 });
  const { native } = await env.begin(recorder);
  env.advance(100);
  await env.data(native, 'before,');
  const pause = recorder.pause();
  assert.equal(recorder.pause(), pause);
  const resume = recorder.resume();
  const pauseAgain = recorder.pause();
  assert.deepEqual(native.commands.map(command => command[0]), ['start', 'pause']);
  await env.event(native, 'pause'); await pause;
  assert.deepEqual(native.commands.map(command => command[0]), ['start', 'pause', 'resume']);
  env.advance(5000);
  assert.equal(recorder.getSnapshot().status, 'paused');
  await env.data(native, 'paused,');
  await env.event(native, 'resume'); await resume;
  await env.data(native, 'resumed,');
  env.advance(100);
  await env.event(native, 'pause'); await pauseAgain;
  assert.equal(recorder.getSnapshot().timing.activeMs, 200);
  const result = await complete(env, recorder, native);
  assert.equal(result.activeMs, 200);
  assert.equal(result.wallMs, 5200);
  // Pausing and resuming never drop or reorder audio already delivered.
  assert.equal(await result.blob.text(), 'before,paused,resumed,final');
});

test('active duration ends automatically and waits for final output', async t => {
  const env = environment(t);
  const recorder = env.create({ maxActiveMs: 250 });
  const { native } = await env.begin(recorder);
  env.advance(249);
  assert.equal(recorder.getSnapshot().status, 'recording');
  env.advance(1);
  assert.equal(recorder.getSnapshot().status, 'stopping');
  // The limit has to stop the native recorder itself; nothing else will.
  assert.deepEqual(native.commands.map(command => command[0]), ['start', 'stop']);
  await env.data(native, 'bounded');
  await env.event(native, 'stop');
  const result = await recorder.stop();
  assert.equal(result.reason, 'duration-limit');
  assert.equal(result.activeMs, 250);
  // A clock that shows this must not run on.
  assert.deepEqual(recorder.getSnapshot().timing, { activeMs: 250, activeSince: null, startedAt: 0 });
});

test('the time limit counts what came before a pause, to the millisecond, and can be longer than any timer', async t => {
  const env = environment(t);
  const recorder = env.create({ maxActiveMs: 10_000 });
  const { native } = await env.begin(recorder);
  env.advance(6000);
  const pausing = recorder.pause();
  await env.event(native, 'pause'); await pausing;
  env.advance(60_000);
  const resuming = recorder.resume();
  await env.event(native, 'resume'); await resuming;
  env.advance(3999);
  assert.equal(recorder.getSnapshot().status, 'recording');
  env.advance(1);
  assert.equal(recorder.getSnapshot().status, 'stopping');
  assert.equal(recorder.getSnapshot().timing.activeMs, 10_000);
  await recorder.cancel();
  // Browsers take a longer time than this for none at all.
  const LONGEST = 2 ** 31 - 1, month = 30 * 24 * 3_600_000;
  await env.begin(recorder, { maxActiveMs: month });
  const began = env.now();
  assert.deepEqual([...env.timers.values()].map(({ at }) => at - began), [LONGEST]);
  env.advance(month - 1);
  assert.equal(recorder.getSnapshot().status, 'recording');
  env.advance(1);
  assert.equal(recorder.getSnapshot().status, 'stopping');
});

test('a pause waits for the event that belongs to it', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  let paused = false;
  const pausing = recorder.pause().then(() => { paused = true; });
  await env.event(native, 'resume');
  assert.deepEqual([paused, recorder.getSnapshot().status], [false, 'recording']);
  await env.event(native, 'pause'); await pausing;
  assert.equal(recorder.getSnapshot().status, 'paused');
  // Nobody asked for this one.
  await env.event(native, 'resume');
  assert.equal(recorder.getSnapshot().status, 'paused');
});

test('a repeated native start event cannot restart the clock, extend the limit or leave a pause', async t => {
  const env = environment(t);
  const recorder = env.create({ maxActiveMs: 1000 });
  const first = await env.begin(recorder);
  env.advance(400);
  const recording = recorder.getSnapshot();
  await env.event(first.native, 'start');
  assert.equal(recorder.getSnapshot(), recording, 'the snapshot is untouched');
  env.advance(599);
  assert.equal(recorder.getSnapshot().status, 'recording');
  env.advance(1);
  assert.equal(recorder.getSnapshot().status, 'stopping', 'the limit counts from the first start');
  await env.data(first.native, 'audio'); await env.event(first.native, 'stop');
  const limited = await recorder.stop();
  assert.deepEqual([limited.activeMs, limited.wallMs], [1000, 1000]);
  const second = await env.begin(recorder);
  env.advance(100);
  const pause = recorder.pause();
  await env.event(second.native, 'pause'); await pause;
  env.advance(300);
  await env.event(second.native, 'start');
  assert.equal(recorder.getSnapshot().status, 'paused');
  env.advance(5000);
  assert.equal(recorder.getSnapshot().status, 'paused', 'a paused session is not recording time');
  const result = await complete(env, recorder, second.native);
  assert.deepEqual([result.activeMs, result.wallMs], [100, 5400]);
});

test('control timeout fails recording and stop preempts pending controls', async t => {
  const env = environment(t);
  const recorder = env.create({ initializationTimeoutMs: 1000 });
  let { native } = await env.begin(recorder);
  const pause = recorder.pause();
  env.advance(1000);
  await rejects(pause, 'CANCELLED');
  await env.data(native, 'partial');
  await env.event(native, 'stop');
  await rejects(recorder.stop(), 'RECORDING_FAILED');
  ({ native } = await env.begin(recorder));
  const pause2 = recorder.pause(), resume = recorder.resume();
  const stopping = recorder.stop();
  await rejects(pause2, 'CANCELLED'); await rejects(resume, 'CANCELLED');
  await env.event(native, 'pause');
  assert.equal(recorder.getSnapshot().status, 'stopping');
  await env.data(native, 'last'); await env.event(native, 'stop'); await stopping;
});

test('mute/unmute/disabled/hidden warnings are bounded and source end preserves partial bytes', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native, input } = await env.begin(recorder);
  const track = input.getTracks()[0];
  for (let i = 0; i < 5; i++) { await env.event(track, 'mute'); await env.event(track, 'unmute'); }
  assert.equal(recorder.getSnapshot().trackMuted, false);
  track.enabled = false;
  env.document.visibilityState = 'hidden';
  await env.event(env.document, 'visibilitychange');
  await env.data(native, 'audio');
  track.readyState = 'ended';
  await env.event(track, 'ended');
  await env.event(native, 'stop');
  await rejects(recorder.stop(), 'SOURCE_ENDED');
  const result = recorder.getSnapshot().result;
  assert.equal(result.reason, 'source-ended');
  assert.equal(result.warnings.length, 4);
  assert.equal(new Set(result.warnings.map(warning => warning.code)).size, 4);
});

test('a warning comes once, with the time in the recording, and only if there is a reason', async t => {
  const env = environment(t);
  const recorder = env.create();
  const heard = [];
  recorder.onEvent(event => { if (event.type === 'warning') heard.push([event.warning.code, event.warning.atActiveMs]); });
  // Long before, so that the time of the page and that of the recording differ.
  env.advance(5000);
  const track = Object.assign(new Track(), { muted: true });
  const starting = recorder.start();
  await env.grant(0, stream(track));
  assert.equal(recorder.getSnapshot().trackMuted, true);
  const [native] = env.natives;
  await env.event(native, 'start'); await starting;
  env.advance(100);
  await env.event(track, 'unmute');
  const pausing = recorder.pause();
  await env.event(native, 'pause'); await pausing;
  env.advance(50_000);
  for (const state of ['hidden', 'visible']) { env.document.visibilityState = state; await env.event(env.document, 'visibilitychange'); }
  await env.event(track, 'mute');
  const expected = [['track-muted', 0], ['track-unmuted', 100], ['page-hidden', 100], ['track-muted', 100]];
  assert.deepEqual(heard, expected);
  // The result has the last one of each kind.
  const { warnings } = await complete(env, recorder, native);
  assert.deepEqual(warnings.map(({ code, atActiveMs }) => [code, atActiveMs]).sort(), expected.slice(1).sort());
  const next = await env.begin(recorder);
  assert.equal(recorder.getSnapshot().trackMuted, false);
  assert.deepEqual((await complete(env, recorder, next.native)).warnings, []);
  assert.equal(heard.length, 4);
  // A page in the background can start one too.
  env.document.visibilityState = 'hidden';
  await env.begin(recorder);
  assert.deepEqual(heard.slice(4), [['page-hidden', 0]]);
});

test('a recording needs no document', async t => {
  const env = environment(t);
  // The test environment puts back what was there before.
  delete globalThis.document;
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  const { completion, warnings } = await complete(env, recorder, native);
  assert.deepEqual([completion, [...warnings]], ['complete', []]);
});

test('MIME negotiation uses reported supported candidates without constructor retries', async t => {
  const env = environment(t);
  const recorder = env.create({ mime: { candidates: ['audio/mp3', 'audio/webm'], fallback: 'error' } });
  const { native, info } = await env.begin(recorder);
  assert.equal(native.options.mimeType, 'audio/webm');
  assert.equal(info.requestedMimeType, 'audio/webm');
  assert.deepEqual(env.constructions, [{ mimeType: 'audio/webm' }], 'the unsupported candidate is never tried');
  await complete(env, recorder, native);
  const second = await env.begin(recorder, { mime: { candidates: ['audio/mp3'], fallback: 'browser' } });
  assert.equal('mimeType' in second.native.options, false);
});

test('MIME evidence prefers chunks, falls back to recorder, and reports unknown honestly', async t => {
  for (const [reported, chunk, expectedSource, expectedType, warning] of [
    ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'chunk', 'audio/ogg;codecs=opus', 'mime-disagreement'],
    ['audio/webm;codecs=opus', '', 'recorder', 'audio/webm;codecs=opus', null],
    ['', '', 'unknown', '', 'mime-unknown'],
  ]) await t.test(`${expectedSource} ${expectedType}`, async t => {
    const env = environment(t, { recorderMime: reported });
    const recorder = env.create();
    const { native, info } = await env.begin(recorder);
    assert.equal(info.recorderMimeType, reported);
    const heard = [];
    recorder.onEvent(event => { if (event.type === 'warning') heard.push(event.warning.code); });
    const stopping = recorder.stop();
    await env.data(native, 'data', chunk); await env.event(native, 'stop');
    const result = await stopping;
    assert.equal(result.mimeType, expectedType); assert.equal(result.mimeSource, expectedSource);
    assert.deepEqual(result.warnings.map(({ code }) => code), warning ? [warning] : []);
    assert.deepEqual(heard, warning ? [warning] : []);
  });
  await t.test('a recorder that knows its format only with the first sound', async t => {
    const env = environment(t, { recorderMime: '' });
    const recorder = env.create();
    const { native, info } = await env.begin(recorder);
    assert.equal(info.recorderMimeType, '');
    native.mimeType = 'audio/mp4';
    await env.data(native, 'data', '');
    native.mimeType = '';
    const result = await complete(env, recorder, native);
    assert.deepEqual([result.recorderMimeType, result.mimeType, result.mimeSource], ['audio/mp4', 'audio/mp4', 'recorder']);
  });
});

test('the recording is a file named after the format that was recorded, and a form sends that name', async t => {
  for (const [type, extension] of [
    ['audio/webm;codecs=opus', 'webm'], ['audio/ogg; codecs=opus', 'ogg'], ['audio/mp4; codecs=mp4a.40.2', 'm4a'], ['Audio/MP4', 'm4a'],
    // Replacements for MediaRecorder add formats of their own.
    ['audio/wav', 'wav'], ['audio/x-wav', 'wav'], ['audio/wave', 'wav'], ['audio/mpeg', 'mp3'], ['audio/mp3', 'mp3'],
    ['audio/x-m4a', 'm4a'], ['audio/aac', 'aac'], ['audio/flac', 'flac'], ['video/webm', 'webm'],
    ['', 'bin'], ['audio', 'bin'], ['audio/x-matroska', 'bin'], ['audio/../../etc', 'bin'], ['audio/constructor', 'bin'],
  ]) await t.test(`${type || 'no type'} is .${extension}`, async t => {
    const env = environment(t, { recorderMime: type });
    const recorder = env.create();
    const { native } = await env.begin(recorder);
    await env.data(native, 'audio', type);
    const stopping = recorder.stop();
    await env.event(native, 'stop');
    const { blob, extension: actual, mimeType } = await stopping;
    assert.equal(actual, extension);
    assert.deepEqual([mimeType, blob.type], [type.toLowerCase(), type.toLowerCase()]);
    assert(blob instanceof File && blob instanceof Blob);
    assert.equal(blob.name, `recording.${extension}`);
    const form = new FormData();
    form.append('file', blob);
    assert.equal(form.get('file').name, `recording.${extension}`);
  });
});

test('a page that replaced File, FormData or both cannot cost the user a recording without saying so', async t => {
  const browser = { File, FormData };
  /** Node writes its forms in JavaScript and uses the global File. A browser's form has its own. */
  class BrowserForm extends browser.FormData {
    append(...entry) {
      const { File } = globalThis;
      globalThis.File = browser.File;
      super.append(...entry);
      globalThis.File = File;
    }
  }
  // What cordova-plugin-file 8 installs: an object that names a file on the device and holds no data.
  const CordovaFile = function File(name, localURL, type, lastModifiedDate, size) {
    Object.assign(this, { name: name || '', localURL: localURL || null, type: type || null, size: size || 0, start: 0, end: size || 0 });
  };
  const form = get => class { append() {} get() { return get(); } };
  const failing = class { constructor() { throw new Error('replaced'); } };
  const returning = make => function File(parts, name, { type }) { return make(new Blob(parts, { type }), name); };
  for (const [name, globals, usable] of [
    ['File holds no data', { File: CordovaFile, FormData: BrowserForm }, true],
    ['File is missing', { File: undefined, FormData: BrowserForm }, true],
    ['File only looks like one', { File: returning(({ size, type }, name) => ({ name, size, type })), FormData: BrowserForm }, true],
    ['File forgets its name', { File: returning(blob => blob), FormData: BrowserForm }, true],
    ['File loses the data', { File: returning((blob, name) => Object.assign(blob.slice(0, 5), { name })), FormData: BrowserForm }, true],
    ['FormData returns nothing', { FormData: form(() => null) }, true],
    ['FormData throws', { FormData: failing }, true],
    ['File holds no data and FormData returns text', { File: CordovaFile, FormData: form(() => 'audio') }, false],
    ['neither works', { File: failing, FormData: failing }, false],
  ]) await t.test(name, async t => {
    t.after(() => Object.assign(globalThis, browser));
    Object.assign(globalThis, globals);
    const env = environment(t);
    const recorder = env.create();
    const { native, input } = await env.begin(recorder);
    const stopping = recorder.stop();
    await env.data(native, 'whole recording'); await env.event(native, 'stop');
    assert.equal(input.getTracks()[0].stops, 1);
    if (!usable) { await rejects(stopping, 'RECORDING_FAILED'); assert.equal(recorder.getSnapshot().error.phase, 'finalize'); return; }
    const { blob, bytes } = await stopping;
    assert(blob instanceof browser.File);
    assert.deepEqual([blob.name, blob.type, blob.size, bytes, await blob.text()], ['recording.webm', 'audio/webm;codecs=opus', 15, 15, 'whole recording']);
  });
});

test('MIME parameter order and unknown codec details are compatible but explicit conflicts discard the suffix', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  await env.data(native, 'a', 'audio/webm');
  await env.data(native, 'b', 'audio/webm; codecs="opus,other"; foo=bar');
  await env.data(native, 'c', 'audio/webm;foo=bar;codecs="other, opus"');
  await env.data(native, 'bad', 'audio/webm;codecs=vorbis');
  await env.data(native, 'later', 'audio/webm;codecs=opus');
  await env.event(native, 'stop');
  await rejects(recorder.stop(), 'MIME_MISMATCH');
  const { result } = recorder.getSnapshot();
  assert.equal(await result.blob.text(), 'abc');
  assert.equal(result.receivedBytes, 11);
  // The first type that names the codecs says the most.
  assert.deepEqual([result.mimeType, result.mimeSource], ['audio/webm; codecs="opus,other"; foo=bar', 'chunk']);
  for (const [first, second, fits] of [['codecs=opus', 'codecs="opus"', true], ['codecs=opus', 'codecs="opus,vorbis"', false], ['codecs="opus,vorbis"', 'codecs=opus', false]]) {
    const next = await env.begin(recorder);
    await env.data(next.native, 'a', `audio/webm;${first}`);
    await env.data(next.native, 'b', `audio/webm;${second}`);
    assert.equal(recorder.getSnapshot().status, fits ? 'recording' : 'stopping', `${first} and then ${second}`);
    await recorder.cancel();
  }
});

test('session option copies cannot be reconfigured by caller mutation', async t => {
  const env = environment(t);
  const options = { maxBytes: 5, source: { kind: 'microphone', constraints: { deviceId: { exact: 'test-only' } } }, mime: { candidates: ['audio/webm'], fallback: 'error' } };
  const recorder = env.create(options);
  const starting = recorder.start();
  options.maxBytes = 100;
  options.source.constraints.deviceId.exact = 'changed';
  options.mime.candidates[0] = 'audio/mp3';
  assert.equal(env.requests[0].constraints.audio.deviceId.exact, 'test-only');
  await env.grant(); const native = env.natives[0];
  await env.event(native, 'start'); await starting;
  assert.equal(native.options.mimeType, 'audio/webm');
  await env.data(native, '123456'); await env.event(native, 'stop');
  await rejects(recorder.stop(), 'BUFFER_LIMIT');
});

test('an option that is undefined keeps the one given before, and constraints arrive as they are', async t => {
  const env = environment(t);
  const constraints = { deviceId: ['desk', 'headset'], echoCancellation: false, sampleRate: { ideal: 16_000 } };
  const recorder = env.create({ maxBytes: 3, source: { kind: 'microphone', constraints } });
  const { native } = await env.begin(recorder, { maxBytes: undefined, source: undefined });
  assert.deepEqual(env.requests[0].constraints, { audio: constraints, video: false });
  await env.data(native, 'four');
  assert.equal(recorder.getSnapshot().status, 'stopping');
});

test('constraints reach the browser whole, wherever their values are, and as they were at the start', async t => {
  const hidden = (name, value) => Object.defineProperty({}, name, { value });
  class Selection { get deviceId() { return { exact: 'desk' }; } }
  class Exactly { get exact() { return 'desk'; } }
  class Changeable { deviceId = { exact: ['desk'] }; }
  /** As the records of some libraries, such as Immutable.js: with members, and a list of them. */
  class RecordOf { constructor(members) { Object.assign(this, members); } *[Symbol.iterator]() { yield* Object.entries(this); } }
  // The browser finds a value in each of these. If one of them gets lost, another microphone records.
  for (const [name, constraints] of Object.entries({
    'a getter of a class': new Selection(),
    'a getter of a class, one level down': { deviceId: new Exactly() },
    'a property that is not enumerable': hidden('deviceId', { exact: 'desk' }),
    'one that is not enumerable, one level down': { deviceId: hidden('exact', 'desk') },
    'a prototype without a prototype': Object.create(Object.assign(Object.create(null), { deviceId: { exact: 'desk' } })),
    'an object without a prototype': Object.assign(Object.create(null), { deviceId: { exact: 'desk' } }),
    'an object that is also a list': new RecordOf({ deviceId: { exact: 'desk' } }),
  })) await t.test(name, async t => {
    const env = environment(t);
    void rejects(env.create({ source: { kind: 'microphone', constraints } }).start(), 'DISPOSED').catch(() => {});
    assert.deepEqual(env.requests[0].constraints, { audio: { deviceId: { exact: 'desk' } }, video: false });
  });
  await t.test('lists of any kind, sets of constraints, and what only this browser knows', async t => {
    const env = environment(t);
    navigator.mediaDevices.getSupportedConstraints = () => ({ deviceId: true, voiceIsolation: true });
    class Voice { get voiceIsolation() { return { ideal: true }; } }
    const parent = { name: 'settings' };
    parent.self = parent;
    const id = { toString: () => 'desk' };
    const constraints = { advanced: new Set([new Selection(), { sampleRate: 16_000 }]), deviceId: { exact: new Set(['desk', 'headset']) }, groupId: { exact: id }, parent };
    void env.create({ source: { kind: 'microphone', constraints } }).start().catch(() => {});
    assert.deepEqual(env.requests[0].constraints.audio, { advanced: [{ deviceId: { exact: 'desk' } }, { sampleRate: 16_000 }],
      deviceId: { exact: ['desk', 'headset'] }, groupId: { exact: id }, parent });
    void env.create({ source: { kind: 'microphone', constraints: new Voice() } }).start().catch(() => {});
    assert.deepEqual(env.requests[1].constraints.audio, { voiceIsolation: { ideal: true } });
  });
  await t.test('an object that is also a list, where only the browser knows which of the two counts', async t => {
    const env = environment(t);
    const constraints = { advanced: [new RecordOf({ deviceId: 'desk' })], sampleRate: new RecordOf({ ideal: 16_000 }), deviceId: new Set(['desk']) };
    void env.create({ source: { kind: 'microphone', constraints } }).start().catch(() => {});
    const { advanced, sampleRate, deviceId } = env.requests[0].constraints.audio;
    assert.deepEqual([advanced, deviceId], [[{ deviceId: 'desk' }], ['desk']]);
    assert.deepEqual([[...sampleRate], sampleRate.ideal], [[['ideal', 16_000]], 16_000]);
  });
  await t.test('a change that comes before a page passes the request on', async t => {
    const env = environment(t);
    const constraints = new Changeable();
    void env.create({ source: { kind: 'microphone', constraints } }).start().catch(() => {});
    constraints.deviceId.exact[0] = 'other';
    constraints.deviceId = undefined;
    assert.deepEqual(env.requests[0].constraints.audio, { deviceId: { exact: ['desk'] } });
  });
});

test('options can come from a class, and each is read once', async t => {
  const env = environment(t);
  const reads = [];
  class Settings {
    get maxBytes() { reads.push('maxBytes'); return 3; }
    get source() { reads.push('source'); return { kind: 'microphone', constraints: { echoCancellation: false } }; }
    get mime() { reads.push('mime'); return { get candidates() { reads.push('candidates'); return ['audio/webm']; }, fallback: 'error' }; }
  }
  const recorder = env.create(new Settings());
  const { native } = await env.begin(recorder);
  assert.deepEqual(reads.sort(), ['candidates', 'maxBytes', 'mime', 'source']);
  assert.deepEqual([env.requests[0].constraints.audio, native.options], [{ echoCancellation: false }, { mimeType: 'audio/webm' }]);
  await env.data(native, 'four');
  assert.equal(recorder.getSnapshot().status, 'stopping');
});

test('an option that starts or disposes the recorder while it is read leaves no promise and no request behind', async t => {
  const env = environment(t);
  const first = env.create();
  await rejects(first.start({ get maxBytes() { void first.dispose(); return 2048; } }), 'DISPOSED');
  assert.deepEqual([first.getSnapshot().status, env.requests.length], ['disposed', 0]);
  const second = env.create();
  let inner;
  await rejects(second.start({ get maxBytes() { inner = second.start(); return 2048; } }), 'BUSY');
  assert.equal(env.requests.length, 1);
  await env.grant();
  await env.event(env.natives[0], 'start');
  assert.equal((await inner).sessionId, second.getSnapshot().sessionId);
});

test('a start that is shared or refused reads no options, which could end the recording that is running', async t => {
  const env = environment(t);
  let armed = false;
  const reading = { get maxBytes() { if (armed) void recorder.cancel(); return 100; } };
  const recorder = env.create(reading);
  const { native, info } = await env.begin(recorder);
  await env.data(native, 'my recording');
  armed = true;
  assert.equal(await recorder.start(), info);
  await rejects(recorder.start(reading), 'BUSY');
  assert.equal(recorder.getSnapshot().status, 'recording');
  const result = await complete(env, recorder, native, '');
  assert.deepEqual([await result.blob.text(), env.requests.length], ['my recording', 1]);
  // Also while an older request is still unanswered, and after the end.
  armed = false;
  void rejects(recorder.start(), 'CANCELLED');
  await recorder.cancel();
  armed = true;
  await rejects(recorder.start(reading), 'ACQUISITION_PENDING');
  await recorder.dispose();
  await rejects(recorder.start({ get maxBytes() { throw new Error('read'); } }), 'DISPOSED');
});

test('whatever an option throws is the cause of a refused start, and decides nothing itself', async t => {
  const env = environment(t);
  const recorder = env.create();
  let reads = 0;
  // Looks like a failure of this package, and disposes the recorder if somebody looks twice.
  const thrown = { code: 'INVALID_OPTIONS', phase: 'command', message: 'thrown', get name() { if (++reads === 2) void recorder.dispose(); return 'RecorderFailure'; } };
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  for (const cause of [new Error('from a getter'), thrown, null, undefined, 'text', proxy]) {
    await assert.rejects(recorder.start({ get maxBytes() { throw cause; } }), error => isRecorderFailure(error) && error !== cause &&
      error.code === 'INVALID_OPTIONS' && 'cause' in error && error.cause === cause);
  }
  assert.deepEqual([env.requests.length, recorder.getSnapshot().status], [0, 'idle']);
});

test('a page that has replaced isTypeSupported() or getUserMedia() can end the recorder in there', async t => {
  const mime = { candidates: ['audio/webm'], fallback: 'error' };
  await t.test('isTypeSupported() disposes it', async t => {
    const env = environment(t);
    const recorder = env.create({ mime });
    env.NativeRecorder.isTypeSupported = () => { void recorder.dispose(); return true; };
    await rejects(recorder.start(), 'CANCELLED');
    const { status, permissionPending } = recorder.getSnapshot();
    assert.deepEqual([env.requests.length, status, permissionPending], [0, 'disposed', false]);
  });
  await t.test('isTypeSupported() starts it anew', async t => {
    const env = environment(t);
    const recorder = env.create({ mime });
    const { isTypeSupported } = env.NativeRecorder;
    let inner;
    env.NativeRecorder.isTypeSupported = type => {
      env.NativeRecorder.isTypeSupported = isTypeSupported;
      void recorder.cancel();
      inner = recorder.start();
      return isTypeSupported(type);
    };
    await rejects(recorder.start(), 'CANCELLED');
    assert.equal(env.requests.length, 1);
    await env.grant();
    await env.event(env.natives[0], 'start');
    assert.equal((await inner).sessionId, recorder.getSnapshot().sessionId);
  });
  await t.test('looking up getUserMedia() disposes it, whichever look that is', async t => {
    for (let last = 1; last <= 3; last++) {
      const env = environment(t);
      const recorder = env.create();
      const { mediaDevices } = navigator;
      const { getUserMedia } = mediaDevices;
      let looks = 0;
      Object.defineProperty(mediaDevices, 'getUserMedia', { get() { if (++looks === last) void recorder.dispose(); return getUserMedia; } });
      const starting = recorder.start();
      const { status, permissionPending } = recorder.getSnapshot();
      if (looks < last) { void starting.catch(() => {}); assert.equal(env.requests.length, 1); continue; }
      await rejects(starting, 'CANCELLED');
      assert.deepEqual([env.requests.length, status, permissionPending], [0, 'disposed', false], `look ${last}`);
    }
  });
  for (const [how, end] of Object.entries({ throws: () => { throw new Error('refused'); }, 'returns nothing': () => {} })) await t.test(`getUserMedia() cancels it and ${how}`, async t => {
    const env = environment(t);
    const recorder = env.create();
    const states = [];
    recorder.onEvent(event => { states.push([event.snapshot.status, event.snapshot.permissionPending]); });
    navigator.mediaDevices.getUserMedia = () => { void recorder.cancel(); return end(); };
    await rejects(recorder.start(), 'CANCELLED');
    await flush();
    assert.deepEqual(states, [['idle', true], ['idle', false]]);
    assert.equal(recorder.getSnapshot().permissionPending, false);
  });
});

test('invalid options and command misuse do not poison a healthy session', async t => {
  const env = environment(t);
  const recorder = env.create();
  for (const options of [
    { maxBytes: Infinity }, { maxBytes: 0 }, { maxBytes: null }, { maxActiveMs: NaN },
    { initializationTimeoutMs: null }, { initializationTimeoutMs: 999 },
    { finalizationTimeoutMs: 120001 }, { source: { kind: 'stream' } },
    { mime: { candidates: [''], fallback: 'browser' } }, { audioBitsPerSecond: -1 }, { mime: null }, { mime: { candidates: 'audio/webm', fallback: 'error' } },
    { mime: { candidates: ['audio/webm'] } }, ...[null, [], 'desk', 5].map(constraints => ({ source: { kind: 'microphone', constraints } })),
  ]) await rejects(recorder.start(options), 'INVALID_OPTIONS');
  await assert.rejects(recorder.start({ maxBytes: 0 }), error => !('cause' in error));
  const cause = new Error('from a getter');
  await assert.rejects(recorder.start({ get maxBytes() { throw cause; } }), error => error.code === 'INVALID_OPTIONS' && error.cause === cause);
  assert.equal(env.requests.length, 0);
  for (const command of ['pause', 'resume']) await assert.rejects(recorder[command](), error => error.code === 'INVALID_STATE' && !('sessionId' in error));
  assert.equal(await recorder.stop(), null);
  const { native, info } = await env.begin(recorder);
  for (const command of [recorder.reset(), recorder.start({})]) await assert.rejects(command, error => error.code === 'BUSY' && error.sessionId === info.sessionId);
  assert.equal(recorder.getSnapshot().error, null);
  assert.equal((await complete(env, recorder, native)).completion, 'complete');
});

test('cancel preempts stop synchronously, clears resources and keeps caller-held Blobs valid', async t => {
  const env = environment(t);
  const recorder = env.create();
  let { native } = await env.begin(recorder);
  await recorder.cancel();
  assert.equal(native.state, 'inactive', 'the recorder of the browser is stopped too');
  ({ native } = await env.begin(recorder));
  const result = await complete(env, recorder, native, 'owned by caller');
  ({ native } = await env.begin(recorder));
  assert.equal(recorder.getSnapshot().result, null);
  const stopping = recorder.stop();
  const cancelling = recorder.cancel();
  assert.equal(recorder.getSnapshot().status, 'idle');
  assert.equal(env.tracks.at(-1).readyState, 'ended');
  assert.equal(native.listenerCount, 0);
  await cancelling; await rejects(stopping, 'CANCELLED');
  await env.data(native, 'late'); await env.event(native, 'stop');
  assert.equal(recorder.getSnapshot().result, null);
  assert.equal(await result.blob.text(), 'owned by caller');
});

test('observer exceptions and rejected async callbacks cannot alter settlement or cleanup', async t => {
  const env = environment(t);
  const recorder = env.create();
  const events = [];
  recorder.onEvent(event => { events.push(event); });
  const run = async () => {
    events.length = 0; env.reports.length = 0;
    const { native } = await env.begin(recorder);
    const result = await complete(env, recorder, native);
    await flush(); await flush();
    assert.equal(result.completion, 'complete');
    assert.equal(env.tracks.at(-1).stops, 1);
    assert.ok(events.some(event => event.type === 'result'));
    assert.ok(env.reports.every(error => error.message === 'Recstead observer callback failed' && error.cause === undefined));
    await recorder.reset();
    return { states: events.filter(event => event.type === 'state').length, all: events.length };
  };
  // Each failing callback is reported once per invocation, so neither kind can be dropped silently.
  const unsubscribe = recorder.subscribe(() => { throw new Error('sensitive'); });
  const synchronous = await run();
  assert.equal(env.reports.length, synchronous.states);
  unsubscribe();
  recorder.onEvent(async () => { throw new Error('sensitive async'); });
  const asynchronous = await run();
  assert.equal(env.reports.length, asynchronous.all);
  assert.ok(asynchronous.all > asynchronous.states);
  // Without reportError() the console gets the same message, and a console that fails changes nothing either.
  delete globalThis.reportError;
  const logged = t.mock.method(console, 'error', () => { throw new Error('no console'); });
  const { all } = await run();
  assert.equal(env.reports.length, 0);
  assert.deepEqual(logged.mock.calls.map(call => call.arguments.map(String)), Array(all).fill(['Error: Recstead observer callback failed']));
});

test('a listener that is removed hears nothing more, not even of the event on its way', async t => {
  const env = environment(t);
  const recorder = env.create();
  const heard = [], remove = [];
  recorder.subscribe(() => { heard.push('change'); remove[0](); });
  remove.push(recorder.subscribe(() => { heard.push('removed'); }));
  recorder.onEvent(() => { heard.push('event'); remove[1](); });
  remove.push(recorder.onEvent(() => { heard.push('removed'); }));
  void rejects(recorder.start(), 'CANCELLED');
  assert.deepEqual(heard, ['change', 'event']);
  await recorder.cancel();
  assert.deepEqual(heard, ['change', 'event', 'change', 'event']);
});

test('terminal subscribers may restart without old result events republishing old state', async t => {
  const env = environment(t);
  const recorder = env.create();
  let nextStart;
  const observations = [];
  recorder.subscribe(() => { if (recorder.getSnapshot().status === 'ready') nextStart = recorder.start(); });
  recorder.onEvent(event => {
    if (event.type === 'result') observations.push({ oldId: event.result.sessionId, currentId: recorder.getSnapshot().sessionId });
  });
  const { native } = await env.begin(recorder);
  const first = await complete(env, recorder, native);
  assert.equal(recorder.getSnapshot().status, 'acquiring');
  assert.equal(env.requests.length, 2);
  assert.deepEqual(observations, [{ oldId: first.sessionId, currentId: '2' }]);
  await recorder.cancel(); await rejects(nextStart, 'CANCELLED'); await env.grant();
});

test('reentrant disposal suppresses queued notifications while settled stop stays successful', async t => {
  const env = environment(t);
  const recorder = env.create();
  let results = 0;
  recorder.subscribe(() => { if (recorder.getSnapshot().status === 'ready') void recorder.dispose(); });
  recorder.onEvent(event => { if (event.type === 'result') results++; });
  const { native } = await env.begin(recorder);
  const result = await complete(env, recorder, native);
  assert.equal(result.completion, 'complete');
  assert.equal(results, 0);
  assert.equal(recorder.getSnapshot().status, 'disposed');
});

test('disposal is the last change of the snapshot, and every listener hears of it once', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native, input } = await env.begin(recorder);
  const heard = [];
  recorder.subscribe(() => {
    heard.push(`subscriber: ${recorder.getSnapshot().status}`);
    // By now the microphone is released, and nothing can be started, subscribed or disposed again.
    assert.equal(input.getTracks()[0].stops, 1);
    void rejects(recorder.start(), 'DISPOSED');
    recorder.subscribe(() => heard.push('late subscriber'));
    void recorder.dispose();
    gone();
  });
  const gone = recorder.subscribe(() => heard.push('unsubscribed by an earlier listener'));
  recorder.onEvent(event => heard.push(`event: ${event.type} ${event.snapshot?.status}`));
  await recorder.dispose();
  await recorder.dispose();
  await env.event(native, 'stop');
  assert.deepEqual(heard, ['subscriber: disposed', 'event: state disposed']);
});

test('a listener that disposes the recorder leaves the others with nothing older to hear', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  const heard = [];
  recorder.subscribe(() => { heard.push(`first: ${recorder.getSnapshot().status}`); void recorder.dispose(); });
  recorder.subscribe(() => heard.push(`second: ${recorder.getSnapshot().status}`));
  recorder.onEvent(event => heard.push(`event: ${event.type} ${event.snapshot?.status}`));
  const pausing = recorder.pause();
  await env.event(native, 'pause');
  await pausing;
  assert.deepEqual(heard, ['first: paused', 'first: disposed', 'second: disposed', 'event: state disposed']);
});

test('100 sessions return owned listeners and timers to baseline', async t => {
  const env = environment(t);
  const recorder = env.create();
  for (let index = 0; index < 100; index++) {
    const { native, input } = await env.begin(recorder);
    const result = await complete(env, recorder, native, 'synthetic');
    assert.equal(result.sessionId, String(index + 1));
    assert.equal(native.listenerCount, 0);
    assert.equal(input.getTracks()[0].listenerCount, 0);
    assert.equal(input.getTracks()[0].stops, 1);
    assert.equal(env.document.listenerCount, 0);
    assert.equal(env.timers.size, 0);
    await recorder.reset();
    assert.equal(recorder.getSnapshot().result, null);
  }
});

test('warning observer stop preempts the control which discovered a disabled track', async t => {
  const env = environment(t);
  const recorder = env.create({ finalizationTimeoutMs: 1000 });
  const { input } = await env.begin(recorder);
  let stopping;
  recorder.onEvent(event => { if (event.type === 'warning' && event.warning.code === 'track-disabled') stopping = recorder.stop(); });
  input.getTracks()[0].enabled = false;
  const pausing = recorder.pause();
  await rejects(pausing, 'CANCELLED');
  env.advance(1000);
  await rejects(stopping, 'FINALIZATION_TIMEOUT');
  assert.equal(recorder.getSnapshot().status, 'failed');
  assert.equal(env.timers.size, 0);
});

test('a listener that cancels when stop() finds the microphone disabled gives that stop() an answer too', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { input } = await env.begin(recorder);
  recorder.onEvent(event => { if (event.type === 'warning' && event.warning.code === 'track-disabled') void recorder.cancel(); });
  input.getTracks()[0].enabled = false;
  await rejects(recorder.stop(), 'CANCELLED');
  assert.equal(recorder.getSnapshot().status, 'idle');
  assert.equal(env.timers.size, 0);
});

test('unsolicited native stop makes reentrant start during finalizing reject BUSY', async t => {
  const env = environment(t);
  const recorder = env.create();
  let attempted;
  recorder.subscribe(() => { if (recorder.getSnapshot().status === 'finalizing') attempted = recorder.start(); });
  const { native } = await env.begin(recorder);
  await env.data(native, 'ended');
  native.state = 'inactive';
  await env.event(native, 'stop');
  await rejects(attempted, 'BUSY');
  const { completion, reason } = await recorder.stop();
  assert.deepEqual([completion, reason], ['complete', 'recorder-stopped']);
});

test('a stop that nobody asked for is not called the user\'s, also if the state of the recorder follows later', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native } = await env.begin(recorder);
  await env.data(native, 'audio');
  assert.equal(native.state, 'recording');
  await env.event(native, 'stop');
  const { completion, reason } = await recorder.stop();
  assert.deepEqual([completion, reason], ['complete', 'recorder-stopped']);
});

test('nothing is confirmed that the microphone or the recorder did not live to see', async t => {
  for (const command of ['pause', 'resume']) for (const [name, end] of Object.entries({
    'another script has stopped the track': (native, track) => { track.readyState = 'ended'; },
    'the browser has stopped the recorder': native => { native.state = 'inactive'; },
  })) await t.test(`${command}(), and ${name}`, async t => {
    const env = environment(t);
    const recorder = env.create();
    const { native, input } = await env.begin(recorder);
    await env.data(native, 'audio');
    if (command === 'resume') { const paused = recorder.pause(); await env.event(native, 'pause'); await paused; }
    const states = [];
    recorder.onEvent(event => { if (event.type === 'state') states.push(event.snapshot.status); });
    const asked = rejects(recorder[command](), 'CANCELLED');
    end(native, input.getTracks()[0]);
    const lost = native.state !== 'inactive';
    await env.event(native, command);
    await asked;
    assert.deepEqual([states, native.commands.at(-1)[0]], [['stopping'], lost ? 'stop' : command]);
    await env.data(native, ', last');
    await env.event(native, 'stop');
    const result = lost ? await recorder.stop().catch(error => error.partial) : await recorder.stop();
    assert.deepEqual([result.reason, await result.blob.text()], [lost ? 'source-ended' : 'recorder-stopped', 'audio, last']);
  });
  await t.test('the start', async t => {
    const env = environment(t);
    const recorder = env.create();
    const states = [];
    recorder.onEvent(event => { if (event.type === 'state') states.push(event.snapshot.status); });
    const starting = rejects(recorder.start(), 'SOURCE_ENDED');
    const input = await env.grant();
    input.getTracks()[0].readyState = 'ended';
    await env.event(env.natives[0], 'start');
    await starting;
    assert.deepEqual(env.natives[0].commands.map(([name]) => name), ['start', 'stop']);
    await env.data(env.natives[0], 'a little');
    await env.event(env.natives[0], 'stop');
    await rejects(recorder.stop(), 'SOURCE_ENDED');
    assert.equal(await recorder.getSnapshot().result.blob.text(), 'a little');
    assert.deepEqual(states, ['acquiring', 'initializing', 'stopping', 'finalizing', 'failed']);
  });
  await t.test('the news that recording is about to start', async t => {
    const env = environment(t);
    const recorder = env.create();
    const input = stream();
    recorder.onEvent(event => { if (event.type === 'state' && event.snapshot.status === 'initializing') input.getTracks()[0].stop(); });
    const starting = rejects(recorder.start(), 'SOURCE_ENDED');
    await env.grant(undefined, input);
    await starting;
    assert.deepEqual([env.constructions.length, recorder.getSnapshot().status], [0, 'failed']);
  });
  await t.test('a start that the browser never announces', async t => {
    const env = environment(t);
    const recorder = env.create({ initializationTimeoutMs: 1000 });
    const starting = rejects(recorder.start(), 'SOURCE_ENDED');
    const input = await env.grant();
    input.getTracks()[0].readyState = 'ended';
    env.advance(1000);
    await starting;
  });
});

// Before the browser's last event arrives, the application or the time limit may want to end the recording too.
const NOTICED_BY = {
  'the last event': () => {},
  'stop()': recorder => { void recorder.stop().catch(() => {}); },
  'pause()': recorder => { void rejects(recorder.pause(), 'CANCELLED'); },
  'resume() with nothing to resume': recorder => { void rejects(recorder.resume(), 'CANCELLED'); },
  'the time limit': (_, env) => env.advance(1000),
};

test('a track that another script has stopped ends the recording like a lost microphone, whatever notices it first', async t => {
  // The browser stops the recorder up to half a second later.
  for (const state of ['inactive', 'recording']) for (const [name, notice] of Object.entries(NOTICED_BY)) await t.test(`${name}, with the recorder ${state}`, async t => {
    const env = environment(t);
    const recorder = env.create({ maxActiveMs: 1000 });
    const { native, input } = await env.begin(recorder);
    await env.data(native, 'audio');
    // The copy for a level meter goes on for a moment.
    assert(recorder.getAnalysisStream());
    // This raises no event on the track.
    input.getTracks()[0].readyState = 'ended';
    native.state = state;
    notice(recorder, env);
    // Whoever notices it asks a recorder that still runs for the rest at once. WebKit forgets it otherwise.
    assert.equal(native.commands.some(([command]) => command === 'stop'), state === 'recording' && name !== 'the last event');
    await env.data(native, ', last');
    native.state = 'inactive';
    await env.event(native, 'stop');
    await rejects(recorder.stop(), 'SOURCE_ENDED');
    const { status, result, error } = recorder.getSnapshot();
    assert.deepEqual([status, result.reason, result.completion, await result.blob.text(), error.partial === result], ['failed', 'source-ended', 'partial', 'audio, last', true]);
    assert.equal(native.commands.some(([command]) => command === 'pause' || command === 'resume'), false);
  });
});

test('what goes wrong after another script has stopped the track does not hide that', async t => {
  for (const [name, fail] of Object.entries({
    'a last chunk that is too large': (env, native) => env.data(native, 'x'.repeat(100)),
    'a last chunk in another format': (env, native) => env.data(native, 'other', 'audio/ogg'),
    'an error of the recorder': (env, native) => env.event(native, 'error', { error: new Error('encoder') }),
    'a pause that is never confirmed': async env => env.advance(10_000),
  })) await t.test(name, async t => {
    const env = environment(t);
    const recorder = env.create({ maxBytes: 50 });
    const { native, input } = await env.begin(recorder);
    await env.data(native, 'audio');
    if (name.startsWith('a pause')) void rejects(recorder.pause(), 'CANCELLED');
    input.getTracks()[0].readyState = 'ended';
    await fail(env, native);
    native.state = 'inactive';
    await env.event(native, 'stop');
    await rejects(recorder.stop(), 'SOURCE_ENDED');
    const { reason, blob } = recorder.getSnapshot().result;
    assert.deepEqual([reason, await blob.text()], ['source-ended', 'audio']);
  });
});

test('a command ends a recording that has lost its track, also before the browser has confirmed the last command', async t => {
  for (const command of ['pause', 'resume']) await t.test(command, async t => {
    const env = environment(t);
    const recorder = env.create();
    const { native, input } = await env.begin(recorder);
    await env.data(native, 'audio');
    const first = rejects(recorder.pause(), 'CANCELLED');
    input.getTracks()[0].readyState = 'ended';
    const second = rejects(recorder[command](), 'CANCELLED');
    assert.deepEqual(native.commands.map(([name]) => name), ['start', 'pause', 'stop']);
    await Promise.all([first, second]);
    await env.event(native, 'stop');
    await rejects(recorder.stop(), 'SOURCE_ENDED');
  });
});

test('a microphone that goes after stop() or the time limit takes nothing from the recording', async t => {
  for (const [reason, end] of Object.entries({ user: NOTICED_BY['stop()'], 'duration-limit': NOTICED_BY['the time limit'] })) await t.test(reason, async t => {
    const env = environment(t);
    const recorder = env.create({ maxActiveMs: 1000 });
    const { native, input } = await env.begin(recorder);
    await env.data(native, 'first,');
    end(recorder, env);
    const [track] = input.getTracks();
    track.readyState = 'ended';
    await env.event(track, 'ended');
    await env.data(native, 'last');
    native.state = 'inactive';
    await env.event(native, 'stop');
    const result = await recorder.stop();
    assert.deepEqual([result.reason, result.completion, await result.blob.text()], [reason, 'complete', 'first,last']);
  });
});

test('a recorder that the browser has stopped loses nothing, whatever comes before its last event', async t => {
  for (const [name, notice] of Object.entries(NOTICED_BY)) await t.test(name, async t => {
    const env = environment(t);
    const recorder = env.create({ maxActiveMs: 1000 });
    const { native } = await env.begin(recorder);
    await env.data(native, 'first,');
    native.state = 'inactive';
    notice(recorder, env);
    await env.data(native, 'last');
    await env.event(native, 'stop');
    const result = await recorder.stop();
    assert.deepEqual([result.reason, result.completion, await result.blob.text()], ['recorder-stopped', 'complete', 'first,last']);
    // No command went to a recorder that could only have refused it.
    assert.deepEqual(native.commands.map(([command]) => command), ['start']);
  });
});

test('a recording that begins shows no status of the one before it', async t => {
  const env = environment(t);
  const recorder = env.create({ mime: { candidates: ['audio/webm'], fallback: 'error' } });
  const { native } = await env.begin(recorder);
  await complete(env, recorder, native);
  assert.equal(recorder.getSnapshot().status, 'ready');
  // The first code that runs after start() is the browser's, which a page can wrap.
  const seen = [];
  const { isTypeSupported } = env.NativeRecorder;
  env.NativeRecorder.isTypeSupported = type => {
    const { status, result, error } = recorder.getSnapshot();
    seen.push([status, result, error]);
    return isTypeSupported(type);
  };
  t.after(() => { env.NativeRecorder.isTypeSupported = isTypeSupported; });
  await complete(env, recorder, (await env.begin(recorder)).native);
  assert.deepEqual(seen, [['acquiring', null, null]]);
});

test('warning callbacks cannot emit an earlier recording or paused state after stopping', async t => {
  for (const phase of ['start', 'pause']) await t.test(phase, async t => {
    const env = environment(t);
    const recorder = env.create();
    const states = [];
    let stopping;
    recorder.onEvent(event => {
      if (event.type === 'state') states.push(event.snapshot.status);
      if (event.type === 'warning' && event.warning.code === 'track-disabled') stopping = recorder.stop();
    });
    const starting = recorder.start();
    const input = await env.grant();
    const native = env.natives[0];
    if (phase === 'start') input.getTracks()[0].enabled = false;
    await env.event(native, 'start'); await starting;
    if (phase === 'pause') {
      const pause = recorder.pause();
      input.getTracks()[0].enabled = false;
      await env.event(native, 'pause'); await pause;
    }
    assert.equal(states.at(-1), 'stopping');
    assert.equal(recorder.getSnapshot().status, 'stopping');
    await env.data(native, 'data'); await env.event(native, 'stop'); await stopping;
  });
});

test('idle cancel and reset preserve snapshot identity and cannot recurse through observers', async t => {
  const env = environment(t);
  const recorder = env.create();
  const idle = recorder.getSnapshot();
  let notifications = 0;
  recorder.subscribe(() => {
    if (recorder.getSnapshot().status === 'disposed') return;
    notifications++;
    assert.ok(notifications < 5, 'repeated idle notifications');
    void recorder.cancel(); void recorder.reset();
  });
  await recorder.cancel(); await recorder.reset();
  assert.equal(recorder.getSnapshot(), idle);
  assert.equal(notifications, 0);
  const starting = recorder.start();
  await rejects(starting, 'CANCELLED');
  assert.equal(notifications, 2);
  await env.grant();
  assert.equal(notifications, 3);
  assert.equal(recorder.getSnapshot().permissionPending, false);
});

test('a bitrate reaches the native recorder unchanged and values outside the unsigned-long range reject before acquisition', async t => {
  const env = environment(t);
  const recorder = env.create();
  for (const audioBitsPerSecond of [2 ** 32, Number.MAX_SAFE_INTEGER]) {
    const starting = recorder.start({ audioBitsPerSecond });
    assert.equal(env.requests.length, 0);
    await rejects(starting, 'INVALID_OPTIONS');
  }
  for (const audioBitsPerSecond of [1, 64000, 2 ** 32 - 1]) {
    const { native } = await env.begin(recorder, { audioBitsPerSecond });
    assert.deepEqual(native.options, { audioBitsPerSecond });
    await recorder.cancel();
  }
  const { native } = await env.begin(recorder);
  assert.deepEqual(native.options, {}, 'no bitrate and no format are requested by default');
});

test('a granted stream that is not exactly one live audio track is refused and fully released', async t => {
  const audio = (readyState = 'live') => Object.assign(new Track(), { readyState });
  const video = () => Object.assign(new Track(), { kind: 'video' });
  for (const [name, tracks] of Object.entries({
    'no track': () => [], 'one video track': () => [video()], 'an ended audio track': () => [audio('ended')],
    'two audio tracks': () => [audio(), audio()], 'audio with video': () => [audio(), video()],
  })) await t.test(name, async t => {
    const env = environment(t);
    const recorder = env.create();
    const starting = recorder.start();
    const granted = tracks();
    const input = { getTracks: () => granted, getAudioTracks: () => granted.filter(track => track.kind === 'audio'),
      getVideoTracks: () => granted.filter(track => track.kind === 'video') };
    await env.grant(0, input);
    // Checked before awaiting the command, so an accepted source fails here instead of waiting forever.
    assert.equal(recorder.getSnapshot().status, 'failed');
    assert.equal(env.constructions.length, 0, 'no recorder is built on an invalid source');
    await rejects(starting, 'INVALID_SOURCE');
    assert.deepEqual(granted.map(track => [track.stops, track.listenerCount]), granted.map(() => [1, 0]));
    assert.equal(env.timers.size, 0);
  });
});

test('the analysis stream is one copy of the recorded track, available only while recording or paused', async t => {
  const env = environment(t);
  const recorder = env.create();
  /** @type {Record<string, unknown>} */
  const seen = {};
  recorder.subscribe(() => { const { status } = recorder.getSnapshot(); seen[status] = recorder.getAnalysisStream(); });
  assert.equal(recorder.getAnalysisStream(), null);
  const { native, input } = await env.begin(recorder);
  const [track] = input.getTracks();
  const analysis = recorder.getAnalysisStream();
  const [copy] = analysis.getAudioTracks();
  assert.equal(analysis.getTracks().length, 1);
  assert.notEqual(copy, track, 'the recorded track itself is never handed out');
  const pausing = recorder.pause();
  await env.event(native, 'pause'); await pausing;
  assert.equal(recorder.getAnalysisStream(), analysis);
  const resuming = recorder.resume();
  await env.event(native, 'resume'); await resuming;
  assert.equal(recorder.getAnalysisStream(), analysis);
  const stopping = recorder.stop();
  assert.equal(recorder.getAnalysisStream(), null);
  assert.equal(copy.readyState, 'live', 'the copy ends with the capture, not with the command');
  await env.data(native, 'final'); await env.event(native, 'stop');
  assert.equal((await stopping).completion, 'complete');
  assert.deepEqual([track, copy].map(item => item.stops), [1, 1]);
  assert.equal(track.copies.length, 1);
  assert.deepEqual(seen, { acquiring: null, initializing: null, recording: analysis, paused: analysis, stopping: null, finalizing: null, ready: null });

  // The next session has its own, and one that nobody asks for makes no copy.
  const second = await env.begin(recorder);
  assert.notEqual(recorder.getAnalysisStream(), analysis);
  await recorder.cancel();
  assert.equal(recorder.getAnalysisStream(), null);
  assert.deepEqual(second.input.getTracks()[0].copies.map(item => item.stops), [1]);
  const quiet = env.create();
  const third = await env.begin(quiet);
  await quiet.dispose();
  assert.equal(quiet.getAnalysisStream(), null);
  assert.equal(third.input.getTracks()[0].copies.length, 0);
});

test('nothing an application does to the analysis stream changes the recording or leaves a copy running', async t => {
  const env = environment(t);
  const recorder = env.create();
  const { native, input } = await env.begin(recorder);
  const [track] = input.getTracks();
  // Stopping the copy, as cleanup code does out of habit: the next caller gets one that works.
  const first = recorder.getAnalysisStream();
  first.getTracks()[0].stop();
  const second = recorder.getAnalysisStream();
  assert.notEqual(second, first);
  assert.equal(second.getTracks()[0].readyState, 'live');
  assert.equal(recorder.getAnalysisStream(), second);
  // Taking the copy out of its stream and putting another track in: Recstead still knows which one is its own.
  const own = new Track();
  const [removed] = second.getTracks();
  second.removeTrack(removed);
  second.addTrack(own);
  const third = recorder.getAnalysisStream();
  assert.deepEqual(third.getTracks(), [removed], 'the next caller hears the microphone and nothing else, without another copy');
  third.addTrack(own);
  assert.deepEqual(recorder.getAnalysisStream().getTracks(), [removed]);
  assert.equal(track.readyState, 'live');
  assert.equal(recorder.getSnapshot().status, 'recording');
  assert.equal(recorder.getSnapshot().error, null);
  const result = await complete(env, recorder, native, 'whole recording');
  assert.equal(result.completion, 'complete');
  assert.equal(await result.blob.text(), 'whole recording');
  assert.equal(removed.stops, 1, 'a copy the application removed is still stopped');
  assert.deepEqual(track.copies.map(copy => copy.readyState), ['ended', 'ended']);
  assert.equal(own.stops, 0, 'a track the application added is not Recstead\'s to stop');
});

test('a browser that cannot copy the track loses the analysis stream, not the recording', async t => {
  const env = environment(t);
  const recorder = env.create();
  const input = stream();
  const [track] = input.getTracks();
  const starting = recorder.start();
  await env.grant(0, input);
  const native = env.natives[0];
  await env.event(native, 'start'); await starting;
  const copying = t.mock.method(track, 'clone', () => { throw new Error('unavailable'); });
  assert.equal(recorder.getAnalysisStream(), null);
  copying.mock.restore();
  globalThis.MediaStream = class { constructor() { throw new Error('unavailable'); } };
  for (let call = 0; call < 30; call++) assert.equal(recorder.getAnalysisStream(), null);
  globalThis.MediaStream = Stream;
  assert.equal((await complete(env, recorder, native)).completion, 'complete');
  assert.deepEqual(track.copies.map(copy => copy.stops), [1], 'one copy, however often it was asked for, and it is stopped');
});

test('a copy that is made while the session ends is stopped, wherever in the browser it ends', async t => {
  for (const command of ['cancel', 'dispose', 'stop']) {
    for (const during of ['clone', 'MediaStream']) await t.test(`${command} during ${during}`, async t => {
      const env = environment(t);
      const recorder = env.create();
      const { native, input } = await env.begin(recorder);
      const [track] = input.getTracks();
      let ending;
      const end = () => { ending = recorder[command](); };
      if (during === 'clone') {
        const { clone } = track;
        track.clone = () => { const copy = clone.call(track); end(); return copy; };
      } else globalThis.MediaStream = class extends Stream { constructor(tracks) { super(tracks); end(); } };
      assert.equal(recorder.getAnalysisStream(), null);
      if (command === 'stop') { await env.data(native, 'audio'); await env.event(native, 'stop'); assert.equal((await ending).completion, 'complete'); }
      await ending;
      assert.deepEqual([track, ...track.copies].map(item => item.stops), [1, 1]);
    });
  }
});

test('documented defaults and limits are the ones in effect', async t => {
  const MIB = 1024 * 1024;
  await t.test('microphone request, format and bitrate', async t => {
    const env = environment(t);
    const { native } = await env.begin(env.create());
    assert.deepEqual(env.requests[0].constraints, { audio: true, video: false });
    assert.deepEqual(native.options, {});
  });
  await t.test('300,000 ms of active recording', async t => {
    const env = environment(t);
    const recorder = env.create();
    await env.begin(recorder);
    env.advance(299_999);
    assert.equal(recorder.getSnapshot().status, 'recording');
    env.advance(1);
    assert.equal(recorder.getSnapshot().status, 'stopping');
  });
  await t.test('16 MiB of retained audio', async t => {
    const env = environment(t);
    const recorder = env.create();
    const { native } = await env.begin(recorder);
    await env.event(native, 'dataavailable', { data: new Blob([new Uint8Array(16 * MIB)], { type: native.mimeType }) });
    assert.equal(recorder.getSnapshot().status, 'recording');
    await env.data(native, 'x');
    assert.equal(recorder.getSnapshot().status, 'stopping');
    await env.event(native, 'stop');
    await rejects(recorder.stop(), 'BUFFER_LIMIT');
    assert.equal(recorder.getSnapshot().result.bytes, 16 * MIB);
  });
  await t.test('10,000 ms to start', async t => {
    const env = environment(t);
    const recorder = env.create();
    const starting = recorder.start();
    await env.grant();
    env.advance(9_999);
    assert.equal(recorder.getSnapshot().status, 'initializing');
    env.advance(1);
    await rejects(starting, 'INITIALIZATION_TIMEOUT');
  });
  await t.test('10,000 ms to finalize', async t => {
    const env = environment(t);
    const recorder = env.create();
    const { native } = await env.begin(recorder);
    await env.data(native, 'audio');
    const stopping = recorder.stop();
    env.advance(9_999);
    assert.equal(recorder.getSnapshot().status, 'stopping');
    env.advance(1);
    await rejects(stopping, 'FINALIZATION_TIMEOUT');
  });
  await t.test('timeouts from 1,000 to 120,000 ms', async t => {
    const env = environment(t);
    const recorder = env.create();
    for (const name of ['initializationTimeoutMs', 'finalizationTimeoutMs']) {
      for (const value of [999, 120_001]) await rejects(recorder.start({ [name]: value }), 'INVALID_OPTIONS');
      for (const value of [1_000, 120_000]) {
        const starting = recorder.start({ [name]: value });
        assert.equal(recorder.getSnapshot().status, 'acquiring');
        await recorder.cancel(); await rejects(starting, 'CANCELLED');
        await env.grant();
      }
    }
  });
});

test('unexpected acquisition error names cannot resolve to inherited object properties', async t => {
  const env = environment(t);
  const recorder = env.create();
  for (const name of ['constructor', 'toString', '__proto__']) {
    const starting = recorder.start();
    const cause = new DOMException('unknown acquisition failure', name);
    env.requests.at(-1).reject(cause);
    await rejects(starting, 'RECORDING_FAILED');
    const error = recorder.getSnapshot().error;
    assert.equal(error.cause, cause);
    assert.equal(error.nativeName, name);
    await assert.rejects(recorder.stop(), candidate => candidate === error);
  }
});

test('a failure can be logged as it is, without what only the browser knew', async t => {
  const env = environment(t);
  const recorder = env.create();
  for (const [cause, nativeName] of [[new DOMException('desk microphone', 'NotReadableError'), 'NotReadableError'], [{ name: 5 }], ['a text']]) {
    const starting = recorder.start();
    env.requests.at(-1).reject(cause);
    await rejects(starting, nativeName ? 'DEVICE_UNAVAILABLE' : 'RECORDING_FAILED');
    const { error } = recorder.getSnapshot();
    assert.equal(error.cause, cause);
    assert.deepEqual({ ...error }, { name: 'RecorderFailure', code: error.code, phase: 'acquire', sessionId: error.sessionId, ...(nativeName && { nativeName }) });
  }
  await recorder.reset();
  await assert.rejects(recorder.pause(), error => !('cause' in error) && Object.keys(error).join() === 'name,code,phase');
  const { native } = await env.begin(recorder);
  await env.data(native, 'kept');
  await env.event(native, 'error');
  await env.event(native, 'stop');
  await assert.rejects(recorder.stop(), error => Object.keys(error).join() === 'name,code,phase,sessionId,partial');
});

test('the failure guard accepts a complete failure from any copy of the package and nothing less', () => {
  // Structural: a second bundled copy has its own classes, and a failure may have crossed a frame.
  const complete = { name: 'RecorderFailure', message: 'x', code: 'BUSY', phase: 'command' };
  assert.equal(isRecorderFailure(complete), true);
  for (const phase of ['capability', 'acquire', 'initialize', 'record', 'finalize']) assert.equal(isRecorderFailure({ ...complete, phase }), true);
  for (const change of [{ phase: undefined }, { phase: 'upload' }, { phase: 'toString' }, { phase: 1 }, { code: 'SOURCE_CHANGED' },
    { code: 'toString' }, { code: undefined }, { message: undefined }, { name: 'Error' }]) {
    assert.equal(isRecorderFailure({ ...complete, ...change }), false, JSON.stringify(change));
  }
  // What it says about the audio has to be true as well.
  for (const [partial, fits] of [[undefined, true], [{ completion: 'partial' }, true], [{ completion: 'complete' }, false], [null, false], [{}, false], ['partial', false]]) {
    assert.equal(isRecorderFailure({ ...complete, partial }), fits, JSON.stringify(partial));
  }
  const unreadable = Object.defineProperty({}, 'name', { get() { throw new Error('another origin'); } });
  for (const value of [null, undefined, 'RecorderFailure', new Error('x'), unreadable]) assert.equal(isRecorderFailure(value), false);
});
