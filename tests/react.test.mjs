import assert from 'node:assert/strict';
import test from 'node:test';
import React, { StrictMode, Suspense, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { createRecorder, isRecorderFailure } from '../dist/index.js';
import { useRecorder, useRecorderSession, useRecordingTime, useRecordingUrl } from '../dist/react.js';

// React has act() itself since 18.3.
const act = React.act ?? (await import('react-dom/test-utils')).act;

function installBrowser(t, { deferredPermission = false } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://recstead.test/' });
  const requests = [];
  const tracks = [];
  const nativeRecorders = [];
  const pendingPermissions = [];
  class Track extends EventTarget {
    kind = 'audio';
    readyState = 'live';
    enabled = true;
    muted = false;
    stops = 0;
    copies = [];
    stop() { this.stops += 1; this.readyState = 'ended'; }
    clone() { const copy = new Track(); this.copies.push(copy); return copy; }
  }
  class MediaStream {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks; }
  }
  function stream() {
    const track = new Track();
    tracks.push(track);
    return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  }
  class MediaRecorder extends EventTarget {
    static isTypeSupported() { return true; }
    state = 'inactive';
    mimeType = 'audio/webm;codecs=opus';
    constructor(input, options) {
      super();
      this.stream = input;
      this.options = options;
      nativeRecorders.push(this);
    }
    start() { this.state = 'recording'; queueMicrotask(() => this.dispatchEvent(new Event('start'))); }
    pause() { this.state = 'paused'; queueMicrotask(() => this.dispatchEvent(new Event('pause'))); }
    resume() { this.state = 'recording'; queueMicrotask(() => this.dispatchEvent(new Event('resume'))); }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        const event = new Event('dataavailable');
        Object.defineProperty(event, 'data', { value: new Blob(['test recording'], { type: this.mimeType }) });
        this.dispatchEvent(event);
        this.dispatchEvent(new Event('stop'));
      });
    }
  }
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: {
      mediaDevices: {
        getUserMedia(constraints) {
          requests.push(constraints);
          if (deferredPermission) return new Promise(resolve => { pendingPermissions.push(() => resolve(stream())); });
          return Promise.resolve(stream());
        },
      },
    },
    MediaRecorder,
    MediaStream,
    isSecureContext: true,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  // Browser adapters may read these APIs through window as well as globalThis.
  Object.defineProperty(dom.window.navigator, 'mediaDevices', { value: globals.navigator.mediaDevices });
  dom.window.MediaRecorder = MediaRecorder;
  dom.window.isSecureContext = true;
  const root = createRoot(dom.window.document.getElementById('root'));
  let mounted = true;
  async function unmount() {
    if (mounted) {
      await act(async () => root.unmount());
      mounted = false;
    }
  }
  t.after(async () => {
    await unmount();
    dom.window.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { root, unmount, requests, tracks, nativeRecorders, pendingPermissions };
}

const idle = Object.freeze({
  status: 'idle', sessionId: null, result: null, error: null,
  permissionPending: false, trackMuted: false,
  timing: Object.freeze({ activeMs: 0, activeSince: null, startedAt: null }),
});

function borrowedRecorder() {
  let snapshot = idle;
  const listeners = new Set();
  const events = new Set();
  const calls = { stop: 0, cancel: 0, dispose: 0, subscriptions: 0 };
  const analysis = { name: 'borrowed analysis stream' };
  return {
    calls, listeners, events, analysis,
    getSnapshot() { return snapshot; },
    subscribe(listener) { calls.subscriptions += 1; listeners.add(listener); return () => listeners.delete(listener); },
    onEvent(listener) { events.add(listener); return () => events.delete(listener); },
    start: async () => ({ sessionId: 'borrowed' }),
    stop: async () => { calls.stop += 1; return null; },
    pause: async () => {}, resume: async () => {}, reset: async () => {},
    cancel: async () => { calls.cancel += 1; },
    dispose: async () => { calls.dispose += 1; },
    getAnalysisStream() { return this === undefined ? null : analysis; },
    setStatus(status) {
      snapshot = Object.freeze({ ...snapshot, status });
      for (const listener of listeners) listener();
      for (const listener of events) listener({ type: 'state', snapshot });
    },
  };
}

test('server rendering is idle and does not acquire a microphone or make object URLs', t => {
  const urls = mockObjectUrls(t);
  const borrowed = borrowedRecorder();
  borrowed.setStatus('recording');
  let views;
  function View() {
    const owned = useRecorder();
    const observed = useRecorderSession(borrowed);
    views = [owned, observed];
    const url = useRecordingUrl({ blob: new Blob(['server']) });
    return React.createElement('p', null, `${owned.status}/${observed.status}/${url}`);
  }
  assert.equal(renderToString(React.createElement(View)), '<p>idle/idle/null</p>');
  const data = value => JSON.parse(JSON.stringify(value));
  for (const view of views) assert.deepEqual(data(view), data(createRecorder().getSnapshot()), 'everything is as in a recorder that was just made');
  assert.equal(borrowed.listeners.size, 0);
  assert.equal(borrowed.events.size, 0);
  assert.equal(urls.created.length, 0, 'a URL made during a server render could never be revoked');
});

test('hydration starts from the idle markup and catches up with a controller that is already recording', async t => {
  const borrowed = borrowedRecorder();
  borrowed.setStatus('recording');
  function View() {
    const owned = useRecorder();
    const observed = useRecorderSession(borrowed);
    return React.createElement('p', null, `${owned.status}/${observed.status}`);
  }
  const html = renderToString(React.createElement(View));
  assert.equal(html, '<p>idle/idle</p>');
  installBrowser(t);
  const container = document.createElement('div');
  container.innerHTML = html;
  document.body.append(container);
  const problems = [];
  t.mock.method(console, 'error', (...args) => { problems.push(args); });
  let root;
  await act(async () => { root = hydrateRoot(container, React.createElement(View), { onRecoverableError: error => problems.push(error) }); });
  assert.equal(container.textContent, 'idle/recording', 'no further controller event is needed to show the live state');
  assert.deepEqual(problems, [], 'the first client render matches the server markup');
  assert.equal(borrowed.listeners.size, 1);
  await act(async () => root.unmount());
  assert.equal(borrowed.listeners.size, 0);
});

test('StrictMode replays effects with a usable fresh controller and unmount releases capture', async t => {
  const browser = installBrowser(t);
  let view;
  let setups = 0;
  let cleanups = 0;
  function View() {
    view = useRecorder();
    useEffect(() => { setups += 1; return () => { cleanups += 1; }; }, []);
    return React.createElement('p', null, view.status);
  }
  await act(async () => browser.root.render(React.createElement(StrictMode, null, React.createElement(View))));
  assert.equal(setups, 2, 'this test must exercise actual strict effect replay');
  assert.equal(cleanups, 1);
  assert.equal(browser.requests.length, 0, 'rendering and effect setup never prompt');
  const start = view.start;
  await act(async () => { await view.start(); });
  assert.equal(view.status, 'recording');
  assert.equal(view.start, start);
  assert.equal(browser.requests.length, 1);
  let repeated;
  await act(async () => { repeated = await view.start(); });
  assert.equal(repeated.sessionId, view.sessionId);
  assert.equal(browser.requests.length, 1, 'no-argument repeated start reuses the active session');
  await assert.rejects(view.start({ maxBytes: 100 }), { code: 'BUSY' });
  await browser.unmount();
  assert.equal(browser.tracks[0].stops, 1);
  assert.equal(cleanups, 2);
  await assert.rejects(start(), error => {
    // The hooks raise this one themselves; it must be the same kind of object as every other failure.
    assert.equal(isRecorderFailure(error), true);
    assert.equal(Object.isFrozen(error), true);
    assert.deepEqual([error.code, error.phase, error.message], ['NOT_READY', 'command', 'The recorder is not mounted.']);
    return true;
  });
  for (const command of ['stop', 'pause', 'resume', 'cancel', 'reset']) await assert.rejects(view[command](), { code: 'NOT_READY' }, command);
});

test('every command reaches the recorder through either hook, and neither needs a callback', async t => {
  const browser = installBrowser(t);
  const problems = t.mock.method(console, 'error', () => {});
  const shared = createRecorder();
  for (const useView of [() => useRecorder(), () => useRecorderSession(shared)]) {
    let view;
    function View() { view = useView(); return null; }
    await act(async () => browser.root.render(React.createElement(View)));
    const after = async command => { await act(async () => { await view[command](); }); return view.status; };
    for (const [command, status] of [['start', 'recording'], ['pause', 'paused'], ['resume', 'recording'], ['stop', 'ready']]) assert.equal(await after(command), status);
    assert.equal(await view.result.blob.text(), 'test recording');
    assert.equal(await after('reset'), 'idle');
    assert.equal(view.result, null);
    assert.equal(await after('start'), 'recording');
    assert.equal(await after('cancel'), 'idle');
  }
  await act(async () => { await shared.dispose(); });
  assert.deepEqual(problems.mock.calls.map(call => call.arguments), []);
});

test('owned actions are ready in the component layout effect', async t => {
  const browser = installBrowser(t);
  let view;
  let started;
  function View() {
    view = useRecorder();
    React.useLayoutEffect(() => { started = view.start().catch(error => error); }, []);
    return null;
  }
  await act(async () => browser.root.render(React.createElement(View)));
  const result = await started;
  assert.equal(result.sessionId, view.sessionId);
  assert.equal(view.status, 'recording');
  assert.equal(browser.requests.length, 1);
});

test('the analysis stream follows the mounted recorder: none before, one while recording, and none after unmount', async t => {
  const browser = installBrowser(t);
  let view;
  const streams = [];
  // Reading it in an effect, as a level meter does, and stopping it in the cleanup, as careful code does.
  function Meter() {
    view = useRecorder();
    const { getAnalysisStream } = view;
    const recording = view.status === 'recording';
    useEffect(() => {
      const stream = recording ? getAnalysisStream() : null;
      if (!stream) return;
      streams.push(stream);
      return () => { for (const track of stream.getAudioTracks()) track.stop(); };
    }, [recording, getAnalysisStream]);
    return null;
  }
  await act(async () => browser.root.render(React.createElement(StrictMode, null, React.createElement(Meter))));
  const { getAnalysisStream } = view;
  assert.equal(getAnalysisStream(), null);
  await act(async () => { await view.start(); });
  assert.equal(view.getAnalysisStream, getAnalysisStream, 'the function is stable, like the commands');
  assert.equal(getAnalysisStream(), streams[0]);
  await act(async () => { await view.pause(); });
  assert.equal(streams[0].getAudioTracks()[0].readyState, 'ended');
  await act(async () => { await view.resume(); });
  assert.equal(streams.length, 2, 'the next effect gets a stream that works');
  assert.equal(streams[1].getAudioTracks()[0].readyState, 'live');
  let result;
  await act(async () => { result = await view.stop(); });
  assert.equal(result.completion, 'complete');
  assert.equal(getAnalysisStream(), null);
  await act(async () => { await view.start(); });
  await browser.unmount();
  assert.equal(getAnalysisStream(), null);
  const every = browser.tracks.flatMap(track => [track, ...track.copies]);
  assert.equal(every.length, 5, 'two microphones, and three copies');
  assert.deepEqual(every.filter(track => track.readyState !== 'ended'), []);
});

test('unmount rejects an outstanding start and releases a stream granted later', async t => {
  const browser = installBrowser(t, { deferredPermission: true });
  let view;
  const events = [];
  function View() { view = useRecorder(undefined, { onEvent: event => events.push(event) }); return null; }
  await act(async () => browser.root.render(React.createElement(View)));
  let outcome;
  await act(async () => { outcome = assert.rejects(view.start(), { name: 'RecorderFailure', code: 'CANCELLED' }); });
  assert.equal(view.status, 'acquiring');
  await browser.unmount();
  const eventCountAtUnmount = events.length;
  await outcome;
  await act(async () => { browser.pendingPermissions[0](); });
  assert.equal(browser.tracks[0].stops, 1);
  assert.equal(browser.nativeRecorders.length, 0);
  assert.equal(events.length, eventCountAtUnmount, 'late cleanup never notifies detached callbacks');
});

test('new committed options affect the next start and callback changes do not restart capture', async t => {
  const browser = installBrowser(t);
  let view;
  const firstEvents = [];
  const secondEvents = [];
  function View({ device, onEvent }) {
    view = useRecorder({ source: { kind: 'microphone', constraints: { deviceId: { exact: device } } } }, { onEvent });
    return null;
  }
  await act(async () => browser.root.render(React.createElement(View, { device: 'first', onEvent: event => firstEvents.push(event) })));
  await act(async () => { await view.start(); });
  const start = view.start;
  await act(async () => browser.root.render(React.createElement(View, { device: 'second', onEvent: event => secondEvents.push(event) })));
  assert.equal(view.start, start);
  assert.equal(browser.requests.length, 1);
  const firstCount = firstEvents.length;
  await act(async () => { await view.pause(); });
  assert.equal(firstEvents.length, firstCount);
  assert.ok(secondEvents.length > 0);
  await act(async () => { await view.cancel(); });
  // A defined override applies to that recording only; an undefined one keeps the committed default.
  await act(async () => { await view.start({ source: { kind: 'microphone', constraints: { deviceId: { exact: 'once' } } } }); });
  await act(async () => { await view.cancel(); });
  await act(async () => { await view.start({ source: undefined }); });
  await act(async () => { await view.cancel(); });
  await act(async () => { await view.start(); });
  assert.deepEqual(browser.requests.map(request => request.audio.deviceId.exact), ['first', 'once', 'second', 'second']);
});

test('an option that throws rejects the start of the hook too, and a start that is shared reads none', async t => {
  const browser = installBrowser(t);
  let view, given, armed = false;
  const cause = new Error('from a getter');
  const options = { get maxBytes() { if (armed) throw cause; return 1024; } };
  // Not as a prop: a development build of React looks into those itself.
  function View() { view = useRecorder(given); return null; }
  const render = next => { given = next; return act(async () => browser.root.render(React.createElement(View))); };
  const refused = promise => act(async () => { await assert.rejects(promise, error => error.code === 'INVALID_OPTIONS' && error.cause === cause); });
  await render(options);
  armed = true;
  // Both used to throw at once, past the catch() of the caller.
  await refused(view.start());
  await render(undefined);
  await refused(view.start(options));
  assert.equal(browser.requests.length, 0);
  armed = false;
  await render(options);
  await act(async () => { await view.start(); });
  armed = true;
  await act(async () => { assert.equal((await view.start()).sessionId, view.sessionId); });
  await act(async () => { await assert.rejects(view.start(options), { code: 'BUSY' }); });
  assert.deepEqual([view.status, browser.requests.length], ['recording', 1]);
});

test('a suspended uncommitted render cannot install new options or callbacks', async t => {
  const browser = installBrowser(t);
  let view;
  const committedEvents = [];
  const abandonedEvents = [];
  const pending = new Promise(() => {});
  function View({ suspend }) {
    view = useRecorder({ source: { kind: 'microphone', constraints: { deviceId: { exact: suspend ? 'abandoned' : 'committed' } } } }, {
      onEvent: event => (suspend ? abandonedEvents : committedEvents).push(event),
    });
    if (suspend) throw pending;
    return React.createElement('p', null, view.status);
  }
  const render = suspend => React.createElement(Suspense, { fallback: React.createElement('p', null, 'loading') }, React.createElement(View, { suspend }));
  await act(async () => browser.root.render(render(false)));
  const start = view.start;
  await act(async () => browser.root.render(render(true)));
  await act(async () => { await start(); });
  assert.equal(browser.requests[0].audio.deviceId.exact, 'committed');
  assert.ok(committedEvents.length > 0);
  assert.equal(abandonedEvents.length, 0);
});

test('Suspense hiding keeps an owned recording, its session and its microphone', async t => {
  const browser = installBrowser(t);
  let view;
  const pending = new Promise(() => {});
  function View({ suspend }) {
    const current = useRecorder();
    if (suspend) throw pending;
    view = current;
    return React.createElement('p', null, view.status);
  }
  const render = suspend => React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(View, { suspend }));
  await act(async () => browser.root.render(render(false)));
  await act(async () => { await view.start(); });
  const { sessionId, stop } = view;
  assert.equal(view.status, 'recording');
  await act(async () => browser.root.render(render(true)));
  const container = document.getElementById('root');
  assert.deepEqual([container.textContent, container.querySelector('p').style.display], ['recordingLoading', 'none'], 'this test must actually hide the recorder');
  assert.equal(browser.tracks[0].stops, 0, 'hiding is not unmounting');
  assert.equal(browser.nativeRecorders[0].state, 'recording');
  await act(async () => browser.root.render(render(false)));
  assert.deepEqual([view.status, view.sessionId], ['recording', sessionId]);
  assert.equal(view.stop, stop);
  assert.equal(browser.requests.length, 1);
  let result;
  await act(async () => { result = await view.stop(); });
  assert.equal(result.sessionId, sessionId);
  assert.equal(await result.blob.text(), 'test recording');
  await act(async () => { await view.start(); });
  await browser.unmount();
  assert.deepEqual(browser.tracks.map(track => track.stops), [1, 1], 'unmounting still releases the microphone');
});

test('borrowed controller subscriptions and actions follow replacement without disposal', async t => {
  const browser = installBrowser(t);
  const first = borrowedRecorder();
  const second = borrowedRecorder();
  let view;
  const oldEvents = [];
  const newEvents = [];
  function View({ recorder, onEvent, emitDuringCommit }) {
    view = useRecorderSession(recorder, { onEvent });
    React.useLayoutEffect(() => { emitDuringCommit?.(); }, [emitDuringCommit]);
    return null;
  }
  await act(async () => browser.root.render(React.createElement(View, { recorder: first, onEvent: event => oldEvents.push(event) })));
  const firstStop = view.stop;
  await act(async () => { first.setStatus('recording'); });
  assert.equal(view.status, 'recording');
  assert.equal(view.getAnalysisStream(), first.analysis);
  await act(async () => browser.root.render(React.createElement(View, { recorder: first, onEvent: event => newEvents.push(event) })));
  assert.equal(view.stop, firstStop);
  assert.equal(first.calls.subscriptions, 1);
  const oldCount = oldEvents.length;
  await act(async () => { first.setStatus('paused'); });
  assert.equal(oldEvents.length, oldCount);
  assert.equal(newEvents.length, 1);
  await act(async () => browser.root.render(React.createElement(View, {
    recorder: second,
    onEvent: event => newEvents.push(event),
    emitDuringCommit: () => first.setStatus('ready'),
  })));
  assert.equal(newEvents.length, 1, 'old controller events are ignored as soon as the new controller commits');
  assert.notEqual(view.stop, firstStop);
  assert.equal(view.getAnalysisStream(), second.analysis);
  assert.equal(first.listeners.size, 0);
  assert.equal(first.events.size, 0);
  assert.equal(view.status, 'idle');
  const { getAnalysisStream } = view;
  await browser.unmount();
  assert.equal(second.listeners.size, 0);
  assert.equal(second.events.size, 0);
  assert.equal(getAnalysisStream(), second.analysis, 'the application still owns this controller and can listen to it');
  for (const recorder of [first, second]) {
    assert.equal(recorder.calls.dispose, 0);
    assert.equal(recorder.calls.cancel, 0);
    assert.equal(recorder.calls.stop, 0);
  }
  await firstStop();
  assert.equal(first.calls.stop, 1, 'retained borrowed actions still belong to their caller-owned controller');
});

test('borrowed callbacks receive events from the component layout effect on mount and replacement', async t => {
  const browser = installBrowser(t);
  const first = borrowedRecorder();
  const second = borrowedRecorder();
  const received = [];
  function View({ recorder }) {
    useRecorderSession(recorder, { onEvent: event => received.push({ recorder, event }) });
    React.useLayoutEffect(() => { recorder.setStatus('recording'); }, [recorder]);
    return null;
  }
  await act(async () => browser.root.render(React.createElement(View, { recorder: first })));
  assert.equal(received.length, 1);
  assert.equal(received[0].recorder, first);
  await act(async () => browser.root.render(React.createElement(View, { recorder: second })));
  assert.equal(received.length, 2);
  assert.equal(received[1].recorder, second);
  assert.equal(first.events.size, 0);
  await browser.unmount();
  assert.equal(second.events.size, 0);
});

test('Suspense hiding keeps a borrowed subscription and its committed callback', async t => {
  const browser = installBrowser(t);
  const recorder = borrowedRecorder();
  const committed = [];
  const abandoned = [];
  const pending = new Promise(() => {});
  function View({ suspend }) {
    useRecorderSession(recorder, { onEvent: event => (suspend ? abandoned : committed).push(event) });
    if (suspend) throw pending;
    return React.createElement('p', null, 'Recorder');
  }
  const render = suspend => React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(View, { suspend }));
  await act(async () => browser.root.render(render(false)));
  await act(async () => browser.root.render(render(true)));
  await act(async () => { recorder.setStatus('paused'); });
  assert.equal(committed.length, 1);
  assert.equal(abandoned.length, 0);
  assert.equal(recorder.events.size, 1);
  await act(async () => browser.root.render(render(false)));
  assert.equal(recorder.events.size, 1, 'revealing content does not duplicate its subscription');
  await browser.unmount();
  assert.equal(recorder.events.size, 0);
});

function mockObjectUrls(t) {
  const create = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const revoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const created = [];
  const revoked = [];
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: blob => {
    const url = `blob:owned-${created.length + 1}`;
    created.push({ blob, url });
    return url;
  } });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: url => revoked.push(url) });
  t.after(() => {
    if (create) Object.defineProperty(URL, 'createObjectURL', create); else delete URL.createObjectURL;
    if (revoke) Object.defineProperty(URL, 'revokeObjectURL', revoke); else delete URL.revokeObjectURL;
  });
  return { created, revoked };
}

test('each URL hook revokes its own URL on result replacement and unmount', async t => {
  const browser = installBrowser(t);
  const urls = mockObjectUrls(t);
  const first = { blob: new Blob(['first']) };
  const second = { blob: new Blob(['second']) };
  let values;
  const commits = [];
  function View({ result }) {
    values = [useRecordingUrl(result), useRecordingUrl(first)];
    const [url] = values;
    // What the application could put on screen in each commit.
    React.useLayoutEffect(() => { commits.push({ result, url }); });
    return null;
  }
  const shown = result => [...new Set(commits.filter(commit => commit.result === result).map(commit => commit.url))];
  await act(async () => browser.root.render(React.createElement(View, { result: first })));
  assert.deepEqual(values, ['blob:owned-1', 'blob:owned-2']);
  await act(async () => browser.root.render(React.createElement(View, { result: second })));
  assert.deepEqual(values, ['blob:owned-3', 'blob:owned-2']);
  assert.deepEqual(urls.revoked, ['blob:owned-1']);
  assert.deepEqual(shown(second), [null, 'blob:owned-3'], 'a new result never shows the URL of the one it replaced');
  await act(async () => browser.root.render(React.createElement(View, { result: null })));
  assert.deepEqual(values, [null, 'blob:owned-2']);
  assert.deepEqual(urls.revoked, ['blob:owned-1', 'blob:owned-3']);
  assert.deepEqual(shown(null), [null]);
  await browser.unmount();
  assert.deepEqual(urls.revoked, ['blob:owned-1', 'blob:owned-3', 'blob:owned-2']);
  assert.deepEqual(urls.created.map(entry => entry.blob), [first.blob, first.blob, second.blob], 'each URL is made from its own recording');
});

test('StrictMode URL replay revokes the first effect URL and retains only the live one', async t => {
  const browser = installBrowser(t);
  const urls = mockObjectUrls(t);
  const result = { blob: new Blob(['strict']) };
  let value;
  function View() { value = useRecordingUrl(result); return null; }
  await act(async () => browser.root.render(React.createElement(StrictMode, null, React.createElement(View))));
  assert.equal(urls.created.length, 2);
  assert.deepEqual(urls.revoked, ['blob:owned-1']);
  assert.equal(value, 'blob:owned-2');
  await browser.unmount();
  assert.deepEqual(urls.revoked, ['blob:owned-1', 'blob:owned-2']);
});

test('the recording clock runs only while recording, in the steps it was asked for, and leaves out pauses', async t => {
  const browser = installBrowser(t);
  let now = 5000.25;
  t.mock.method(performance, 'now', () => now);
  /** @type {Map<number, { tick: () => void; every: number; due: number }>} */
  const intervals = new Map();
  let started = 0;
  t.mock.method(globalThis, 'setInterval', (tick, every) => { intervals.set(++started, { tick, every, due: now + every }); return started; });
  t.mock.method(globalThis, 'clearInterval', id => { intervals.delete(id); });
  const renders = [];
  function Clock({ timing, step }) {
    const time = useRecordingTime({ timing }, step);
    React.useLayoutEffect(() => { renders.push(time); });
    return null;
  }
  const render = (timing, step) => act(async () => browser.root.render(React.createElement(StrictMode, null, React.createElement(Clock, { timing, step }))));
  const wait = async ms => {
    for (let passed = 0; passed < ms; passed += 50) await act(async () => {
      now += 50;
      for (const interval of intervals.values()) if (interval.due <= now) { interval.due += interval.every; interval.tick(); }
    });
  };
  /** Every commit since the last look. A repeated value is a render that nobody needed. */
  const shown = () => renders.splice(0);

  await render({ activeMs: 0, activeSince: null });
  assert.equal(intervals.size, 0);
  assert.deepEqual(shown(), [0, 0], 'StrictMode runs the first effects twice');
  await render({ activeMs: 0, activeSince: now }, 1000);
  const first = now;
  // Twenty-six ticks, and one render for each second that passed.
  await wait(2600);
  assert.deepEqual(shown(), [0, 1000, 2000]);
  await wait(300);
  assert.deepEqual(shown(), []);
  await render({ activeMs: now - first, activeSince: null }, 1000);
  assert.equal(intervals.size, 0);
  assert.deepEqual(shown(), [2000], 'a pause shows the time recorded so far');
  await render({ activeMs: 2900, activeSince: now }, 1000);
  assert.deepEqual(shown(), [2000]);
  await wait(200);
  assert.deepEqual(shown(), [3000]);
  await render({ activeMs: 3123.75, activeSince: null });
  assert.deepEqual(shown(), [3100], 'the final time does not wait for a tick, and tenths are the default');
  // A new recording starts at zero, not at the last time shown.
  await render({ activeMs: 0, activeSince: now });
  assert.deepEqual(shown(), [0]);
  await wait(250);
  assert.deepEqual(shown(), [100, 200]);
  assert.equal(intervals.size, 1);
  await browser.unmount();
  assert.equal(intervals.size, 0);
});

test('a component that shows a shared recorder hears that its owner disposed it, and its clock stops', async t => {
  const browser = installBrowser(t);
  const recorder = createRecorder();
  let view;
  const events = [];
  function Clock() {
    view = useRecorderSession(recorder, { onEvent: event => events.push(event.type === 'state' ? event.snapshot.status : event.type) });
    return useRecordingTime(view);
  }
  await act(async () => browser.root.render(React.createElement(StrictMode, null, React.createElement(Clock))));
  await act(async () => { await view.start(); });
  const intervals = t.mock.method(globalThis, 'clearInterval');
  assert.equal(view.status, 'recording');
  await act(async () => { await recorder.dispose(); });
  assert.equal(view.status, 'disposed');
  assert.equal(view.timing.activeSince, null);
  assert.equal(intervals.mock.callCount(), 1);
  assert.deepEqual(events.slice(-1), ['disposed']);
  assert(browser.tracks.every(track => track.readyState === 'ended'));
});

test('hiding the component with Activity ends its recording, and showing it again gives a recorder that works', { skip: React.Activity ? false : 'This React has no Activity.' }, async t => {
  const browser = installBrowser(t);
  const shared = createRecorder();
  const views = {};
  function Owner() { views.owner = useRecorder(); return null; }
  function Borrower() { views.borrower = useRecorderSession(shared); return null; }
  const show = mode => act(async () => browser.root.render(React.createElement(React.Activity, { mode },
    React.createElement(Owner), React.createElement(Borrower))));
  await show('visible');
  await act(async () => { await views.owner.start(); await shared.start(); });
  const [owned, borrowed] = browser.tracks;
  await show('hidden');
  assert.deepEqual([owned.readyState, borrowed.readyState], ['ended', 'live'], 'a recorder that is kept outside goes on');
  await show('visible');
  assert.deepEqual([views.owner.status, views.borrower.status], ['idle', 'recording']);
  await act(async () => { await views.owner.start(); });
  assert.equal(views.owner.status, 'recording');
  await act(async () => { await shared.dispose(); });
});

test('a recording clock mounted in the middle of a recording never shows an older time', async t => {
  installBrowser(t);
  let now = 9000;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setInterval', () => 1);
  t.mock.method(globalThis, 'clearInterval', () => {});
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  function Clock({ timing, step }) { return useRecordingTime({ timing }, step); }
  const mount = () => {
    const container = document.createElement('p');
    const root = createRoot(container);
    return {
      // Synchronous, so what the page holds afterwards is what the browser paints first.
      paint(timing, step) { flushSync(() => root.render(React.createElement(Clock, { timing, step }))); return container.textContent; },
      unmount() { flushSync(() => root.unmount()); },
    };
  };
  const paused = mount();
  assert.equal(paused.paint({ activeMs: 450, activeSince: null }, 100), '400');
  paused.unmount();
  const { paint, unmount } = mount();
  const timing = { activeMs: 450, activeSince: 7000 };
  assert.equal(paint(timing, 100), '2400');
  now = 9990;
  assert.equal(paint(timing, 1000), '3000');
  assert.equal(paint(timing, 100), '3400');
  now = 12000;
  assert.equal(paint({ activeMs: 0, activeSince: 11950 }, 10), '50', 'another recording');
  assert.equal(paint({ activeMs: 0, activeSince: 11951.25 }, 1), '48', 'the smallest step is a millisecond');
  unmount();
  // Two clocks on one recording: each renders for its own changes, and for nothing else.
  const ticks = [];
  t.mock.method(globalThis, 'setInterval', tick => ticks.push(tick));
  const calls = { tenths: [], seconds: [] };
  function Counted({ name, step }) { const time = useRecordingTime({ timing: { activeMs: 0, activeSince: 20_000 } }, step); calls[name].push(time); return time; }
  now = 20_000;
  const clocks = createRoot(document.createElement('p'));
  flushSync(() => clocks.render([React.createElement(Counted, { key: 1, name: 'tenths', step: 100 }), React.createElement(Counted, { key: 2, name: 'seconds', step: 1000 })]));
  for (let tick = 0; tick < 42; tick++) { now += 50; flushSync(() => { for (const call of ticks) call(); }); }
  flushSync(() => clocks.unmount());
  assert.deepEqual(calls, { tenths: Array.from({ length: 22 }, (_, index) => index * 100), seconds: [0, 1000, 2000] });
  function Refused({ step }) { try { return useRecordingTime({ timing }, step); } catch (error) { return React.createElement('i', null, error.name); } }
  for (const step of [0, -100, 0.5, NaN, Infinity]) assert.equal(renderToString(React.createElement(Refused, { step })), '<i>RangeError</i>', `step ${step}`);
});
