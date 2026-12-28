import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { getCapabilities } from 'recstead';
import { getCapabilities as fromCore } from 'recstead/core';
import { toWav } from 'recstead/wav';
import { fixWebmDuration } from 'recstead/webm';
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

test('every import path leads to a file that this version of Jest can load', () => {
  expect(typeof toWav).toBe('function');
  expect(typeof fixWebmDuration).toBe('function');
  expect(fromCore).toBe(getCapabilities);
});

test('a component records', async () => {
  const track = new Track();
  const button = document.body.appendChild(document.createElement('div'));
  const root = createRoot(button);
  const click = () => act(async () => {
    button.firstElementChild.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise(done => setTimeout(done, 50));
  });
  await act(async () => { root.render(createElement(VoiceButton)); });
  expect(button.textContent).toBe('idle');
  await click();
  expect(button.textContent).toBe('UNSUPPORTED_ENVIRONMENT');

  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }) } });
  globalThis.MediaRecorder = MediaRecorder;
  await click();
  expect(button.textContent).toBe('Stop');
  await click();
  expect(button.textContent).toBe('recording.webm');
  expect(track.readyState).toBe('ended');
  await act(async () => { root.unmount(); });
});
