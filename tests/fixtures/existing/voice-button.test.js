import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { getCapabilities } from 'recstead';
import { getCapabilities as fromCore } from 'recstead/core';
import { toWav } from 'recstead/wav';
import { fixWebmDuration } from 'recstead/webm';
import { Transcriber } from './transcriber';
import { VoiceButton } from './voice-button';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** What jsdom does not have. */
class Track extends EventTarget {
  kind = 'audio';
  readyState = 'live';
  enabled = true;
  muted = false;
  stop() { this.readyState = 'ended'; }
}
class MediaRecorder extends EventTarget {
  static isTypeSupported() { return true; }
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  start() { this.state = 'recording'; this.dispatchEvent(new Event('start')); }
  stop() {
    this.state = 'inactive';
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['sound'], { type: this.mimeType }) }));
    this.dispatchEvent(new Event('stop'));
  }
}

/** Every test gets a microphone of its own, so that it also passes alone. */
function installMicrophone() {
  const track = new Track();
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }) } });
  globalThis.MediaRecorder = MediaRecorder;
  return track;
}
const { fetch } = globalThis, { timeout } = AbortSignal;
afterEach(() => {
  delete navigator.mediaDevices;
  delete globalThis.MediaRecorder;
  globalThis.fetch = fetch;
  AbortSignal.timeout = timeout;
  document.body.replaceChildren();
});

/** Shows a component, and presses its button. */
async function show(component) {
  const place = document.body.appendChild(document.createElement('div'));
  const root = createRoot(place);
  await act(async () => { root.render(createElement(component)); });
  return {
    place,
    click: () => act(async () => {
      place.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise(done => setTimeout(done, 50));
    }),
    remove: () => act(async () => { root.unmount(); }),
  };
}

test('every import path leads to a file that this version of Jest can load', () => {
  expect(typeof toWav).toBe('function');
  expect(typeof fixWebmDuration).toBe('function');
  expect(fromCore).toBe(getCapabilities);
});

test('a component records', async () => {
  const { place, click, remove } = await show(VoiceButton);
  expect(place.textContent).toBe('idle');
  await click();
  expect(place.textContent).toBe('UNSUPPORTED_ENVIRONMENT');

  const track = installMicrophone();
  await click();
  expect(place.textContent).toBe('Stop');
  await click();
  expect(place.textContent).toBe('recording.webm');
  expect(track.readyState).toBe('ended');
  await remove();
});

test('the recipe for speech to text sends the recording, also where AbortSignal has no timeout()', async () => {
  const track = installMicrophone(), sent = [];
  globalThis.fetch = async (address, { body, signal }) => { sent.push([address, body.name, signal.aborted]); return { ok: true, json: async () => ({ text: 'Words' }) }; };
  AbortSignal.timeout = undefined;
  const { place, click, remove } = await show(Transcriber);
  await click();
  expect(place.textContent).toBe('Stop');
  await click();
  expect(place.textContent).toBe('RecordWords');
  expect(sent).toEqual([['/api/transcribe', 'recording.webm', false]]);
  expect(track.readyState).toBe('ended');
  await remove();
});
