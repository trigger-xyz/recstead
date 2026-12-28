import { expect, type Page } from '@playwright/test';
import { elements } from '../helpers/webm.mjs';

declare global {
  interface Window {
    captureTest: {
      mode: 'normal' | 'defer' | 'deny' | 'missing';
      requests: number;
      streams: MediaStream[];
      /** Every track handed to the application, kept apart from its stream. */
      tracks: MediaStreamTrack[];
      /** Every copy made of a track, by the library or by the application. */
      copies: MediaStreamTrack[];
      recorders: MediaRecorder[];
      /** What each recorder delivered, in order, before the library touched it. */
      chunks: Blob[][];
      urls: Set<string>;
      /** Seconds of audio the generated tone has rendered; null when the engine's own device is recorded. */
      audioSeconds: () => number | null;
      /** How loud the generated tone is, from 0 to 1. */
      volume: (value: number) => void;
      /** Play the generated tone at these volumes, one after the other, for some of its own seconds each. The last one stays. Returns when that begins. */
      play: (...sounds: [volume: number, seconds?: number][]) => number;
      /** Answer the request that is waiting in the mode 'defer'. */
      grant: () => Promise<void>;
      refuse: () => void;
      fail: () => void;
      /** What the latest microphone reports when the system mutes it or takes it away. */
      report: (type: 'mute' | 'unmute' | 'ended') => void;
    };
  }
}

/** Engines whose automation build has no capture device record a generated tone instead. */
export function usesGeneratedSource(browserName: string): boolean {
  return browserName === 'webkit';
}

/** Playwright's WebKit builds for Linux and Windows ship without MediaRecorder. */
export function lacksNativeRecorder(browserName: string): boolean {
  return browserName === 'webkit' && process.platform !== 'darwin';
}

/** Headless Firefox cannot start Web Audio on a host without an audio output device. */
export async function webAudioStarts(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const context = new AudioContext();
    try {
      return await Promise.race([context.resume().then(() => true),
        new Promise<boolean>(resolve => { setTimeout(() => resolve(false), 3_000); })]);
    } finally { void context.close(); }
  });
}

/**
 * Only the tests install this instrumentation; app code has no test globals.
 * With `generated`, acquisition returns a Web Audio tone. The engine's own
 * MediaRecorder still encodes it; only the capture device is replaced.
 */
export async function observeCapture(page: Page, generated = false): Promise<void> {
  await page.addInitScript(generated => {
    // Patch the prototype: WebKit can collect the navigator.mediaDevices wrapper,
    // and an override stored on that instance would silently disappear with it.
    const devices = navigator.mediaDevices;
    const deviceAcquire = MediaDevices.prototype.getUserMedia.bind(devices);
    let tone: AudioContext | undefined;
    let volume = 0.2;
    let loudness: AudioParam | undefined;
    const toneAcquire = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
      // There is no device to choose here, so a certain one is missing, as in a browser.
      const { deviceId } = typeof constraints?.audio === 'object' ? constraints.audio : {};
      if (typeof deviceId === 'object' && 'exact' in deviceId) throw Object.assign(new Error('Simulated missing microphone'), { name: 'OverconstrainedError' });
      const context = new AudioContext();
      tone = context;
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      gain.gain.value = volume;
      loudness = gain.gain;
      oscillator.connect(gain).connect(destination);
      oscillator.start();
      if (context.state === 'suspended') await context.resume();
      const track = destination.stream.getAudioTracks()[0];
      if (!track) throw new DOMException('No generated track', 'NotFoundError');
      const stopTrack = track.stop.bind(track);
      track.stop = () => { stopTrack(); if (context.state !== 'closed') void context.close(); };
      return destination.stream;
    };
    const nativeAcquire = generated ? toneAcquire : deviceAcquire;
    const nativeCreate = URL.createObjectURL.bind(URL);
    const nativeRevoke = URL.revokeObjectURL.bind(URL);
    const NativeRecorder = window.MediaRecorder;
    const recorders: MediaRecorder[] = [];
    const chunks: Blob[][] = [];
    const copies: MediaStreamTrack[] = [];
    const nativeClone = MediaStreamTrack.prototype.clone;
    MediaStreamTrack.prototype.clone = function () { const copy = nativeClone.call(this); copies.push(copy); return copy; };
    // Firefox delivers no event that a page dispatches on a track, so the test dispatches it on a second target with the same listeners.
    const echoes = new WeakMap<MediaStreamTrack, EventTarget>();
    for (const method of ['addEventListener', 'removeEventListener'] as const) {
      const native = EventTarget.prototype[method];
      MediaStreamTrack.prototype[method] = function (this: MediaStreamTrack, ...details: Parameters<typeof native>) {
        const echo = echoes.get(this) ?? new EventTarget();
        echoes.set(this, echo);
        native.apply(this, details); native.apply(echo, details);
      };
    }
    let grantPending: (() => Promise<void>) | undefined;
    let refusePending = (): void => { throw new Error('No pending acquisition'); };
    const state: Window['captureTest'] = {
      mode: 'normal', requests: 0, streams: [], tracks: [], copies, recorders, chunks, urls: new Set(),
      audioSeconds: () => tone?.currentTime ?? null,
      volume(value) { volume = value; if (loudness) loudness.value = value; },
      play(...sounds) {
        if (!tone || !loudness) throw new Error('No generated tone');
        let at = tone.currentTime;
        for (const [value, seconds = 0] of sounds) { loudness.setValueAtTime(value, at); at += seconds; }
        return at;
      },
      async grant() { if (!grantPending) throw new Error('No pending acquisition'); await grantPending(); },
      refuse() { refusePending(); },
      fail() { recorders.at(-1)?.dispatchEvent(new Event('error')); },
      report(type) {
        const track = state.tracks.at(-1);
        if (!track) throw new Error('No microphone');
        if (type === 'ended') track.stop();
        else Object.defineProperty(track, 'muted', { value: type === 'mute', configurable: true });
        echoes.get(track)?.dispatchEvent(new Event(type));
      },
    };
    window.captureTest = state;
    MediaDevices.prototype.getUserMedia = async constraints => {
      state.requests++;
      const denial = new DOMException('Simulated permission denial', 'NotAllowedError');
      if (state.mode === 'deny') throw denial;
      if (state.mode === 'missing') throw new DOMException('Simulated computer without a microphone', 'NotFoundError');
      const acquire = async (): Promise<MediaStream> => {
        const stream = await nativeAcquire(constraints);
        // Remember the tracks themselves: a track removed from its stream without being stopped is still live.
        state.streams.push(stream); state.tracks.push(...stream.getTracks());
        return stream;
      };
      if (state.mode === 'defer') return new Promise<MediaStream>((resolve, reject) => {
        refusePending = () => reject(denial);
        grantPending = async () => {
          grantPending = undefined;
          // The test must learn of a failed acquisition too, or it would check the release of nothing.
          try { resolve(await acquire()); } catch (error) { reject(error); throw error; }
        };
      });
      return acquire();
    };
    if (typeof NativeRecorder === 'function') window.MediaRecorder = class extends NativeRecorder {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        super(stream, options); recorders.push(this);
        const delivered: Blob[] = [];
        chunks.push(delivered);
        this.addEventListener('dataavailable', event => { delivered.push(event.data); });
      }
    };
    URL.createObjectURL = object => { const url = nativeCreate(object); state.urls.add(url); return url; };
    URL.revokeObjectURL = url => { state.urls.delete(url); nativeRevoke(url); };
  }, generated);
}

/**
 * Let the active recorder receive `ms` of audio. Waiting is not enough for the generated tone:
 * on a slow host its audio clock starts late, and a recorder stopped before any audio arrived
 * reports EMPTY_OUTPUT. So the tone must also have rendered that much audio.
 */
export async function captureFor(page: Pick<Page, 'evaluate' | 'waitForTimeout'>, ms: number): Promise<void> {
  const { before, firefox } = await page.evaluate(() => ({ before: window.captureTest.audioSeconds(), firefox: navigator.userAgent.includes('Firefox') }));
  // Firefox's own test microphone falls behind on a busy machine, by up to a quarter of the time.
  await page.waitForTimeout(before === null && firefox ? ms + Math.min(ms / 2, 3_000) : ms);
  if (before === null) return;
  await expect.poll(() => page.evaluate(() => window.captureTest.audioSeconds()),
    { message: `The generated tone must render ${ms} ms of audio into the recording.`, timeout: 15_000, intervals: [25, 50, 100, 250] }).toBeGreaterThanOrEqual(before + ms / 1000);
}

export async function record(page: Page, pause = false): Promise<void> {
  // The notes app disables Record until its storage has loaded; focus() does not wait for that.
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Record', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await captureFor(page, 350); // Produce actual native audio, not a fabricated data event.
  if (pause) {
    await page.getByRole('button', { name: 'Pause', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
    await captureFor(page, 150);
  }
  await page.getByRole('button', { name: 'Stop', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Ready to review' })).toBeVisible();
}

export async function assertReleased(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => [...window.captureTest.tracks, ...window.captureTest.copies].every(track => track.readyState === 'ended'))).toBe(true);
}

/** A grant that arrives after the session ended: one stream was delivered, its track was stopped, and nothing recorded it. */
export async function assertLateGrantReleased(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => ({ streams: window.captureTest.streams.length, recorders: window.captureTest.recorders.length,
    tracks: window.captureTest.tracks.map(track => `${track.kind} ${track.readyState}`) }))).toEqual({ streams: 1, recorders: 0, tracks: ['audio ended'] });
}

export interface AudioDigest { bytes: number; sha256: string; type: string }

/** Size, hash and media type of what an audio player would play. */
export async function audioDigest(page: Page, label: string): Promise<AudioDigest> {
  return page.getByLabel(label, { exact: true }).evaluate(async element => {
    if (!(element instanceof HTMLAudioElement)) throw new Error('Expected an audio player');
    const response = await fetch(element.src);
    const data = await response.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return { bytes: data.byteLength, sha256: [...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''),
      type: (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() };
  });
}

export async function decodedSeconds(page: Page, label: string): Promise<number> {
  return page.getByLabel(label, { exact: true }).evaluate(async element => {
    if (!(element instanceof HTMLAudioElement)) throw new Error('Expected an audio player');
    const bytes = await (await fetch(element.src)).arrayBuffer();
    const context = new AudioContext();
    try { return (await context.decodeAudioData(bytes)).duration; }
    finally { await context.close(); }
  });
}

/**
 * How much sound a WebM recording is missing, in seconds. On a busy machine Chromium loses pieces of 10 ms. Its clock
 * goes on, so the times in the file have gaps there, and the recording is that much longer than its sound.
 */
export async function lostSeconds(page: Page, label: string): Promise<number> {
  const base64 = await page.getByLabel(label, { exact: true }).evaluate(async element => {
    if (!(element instanceof HTMLAudioElement)) throw new Error('Expected an audio player');
    const reader = new FileReader();
    const read = new Promise(done => { reader.onload = done; });
    reader.readAsDataURL(await (await fetch(element.src)).blob());
    await read;
    return String(reader.result).split(',')[1];
  });
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.subarray(0, 4).toString('hex') !== '1a45dfa3') return 0;
  let cluster = 0;
  let expected: number | undefined;
  let lost = 0;
  for (const { id, body, end } of elements(bytes)) {
    if (id === 'e7') cluster = bytes.readUIntBE(body, end - body);
    if (id !== 'a3') continue;
    const time = cluster + bytes.readInt16BE(body + 1);
    lost += time - (expected ?? time);
    expected = time + packetMs(bytes.subarray(body + 4));
  }
  return lost / 1000;
}

/** An Opus packet says in its first byte how long it is: RFC 6716, section 3.1. */
function packetMs([first, second]: Uint8Array): number {
  const kind = first >> 3;
  const frame = kind < 12 ? [10, 20, 40, 60][kind & 3] : kind < 16 ? [10, 20][kind & 1] : [2.5, 5, 10, 20][kind & 3];
  return frame * [1, 2, 2, second & 63][first & 3];
}

export interface Playback { durationSeconds: number; seekableSeconds: number; seekedSeconds: number; ended: boolean; replayed: boolean }

/** What a person sees in the player: its length, how far it seeks, whether it reaches the end and whether it plays again. */
export async function playback(page: Page, label: string): Promise<Playback> {
  // Now and then WebKit ends a WebM recording again at once, or hangs, whoever wrote the file. Another press starts it over.
  const presses = page.context().browser()?.browserType().name() === 'webkit' ? 3 : 1;
  return page.getByLabel(label, { exact: true }).evaluate(async (element, presses) => {
    if (!(element instanceof HTMLMediaElement)) throw new Error('Expected a player');
    // Firefox reports an error for every sound that it plays aloud on a host without a sound output.
    element.muted = true;
    const reached = (type: string, ready: () => boolean, patience = 10_000): Promise<boolean> => new Promise(resolve => {
      if (ready()) { resolve(true); return; }
      const timer = setTimeout(() => resolve(false), patience);
      element.addEventListener(type, () => { clearTimeout(timer); resolve(true); }, { once: true });
    });
    if (!await reached('loadedmetadata', () => element.readyState >= 1)) throw new Error('The player loaded no metadata');
    // WebKit measures a WebM recording itself, and reports the length just after the metadata.
    await reached('durationchange', () => Number.isFinite(element.duration), 2_000);
    const durationSeconds = element.duration;
    const seekableSeconds = element.seekable.length ? element.seekable.end(element.seekable.length - 1) : 0;
    // Infinity cannot be seeked to. Report it instead of failing here with a less useful error.
    if (!Number.isFinite(durationSeconds)) return { durationSeconds: -1, seekableSeconds, seekedSeconds: -1, ended: false, replayed: false };
    element.currentTime = Math.max(0, durationSeconds - 0.5);
    await reached('seeked', () => !element.seeking);
    const seekedSeconds = element.currentTime;
    // A player that failed can leave play() pending for ever, so nothing here waits for it.
    const ended = reached('ended', () => element.ended);
    void element.play().catch(() => {});
    if (!await ended) return { durationSeconds, seekableSeconds, seekedSeconds, ended: false, replayed: false };
    let replayed = false;
    for (let press = 0; press < presses && !replayed; press++) {
      element.pause();
      void element.play().catch(() => {});
      replayed = await new Promise<boolean>(resolve => {
        const timer = setTimeout(() => { resolve(false); }, 5_000);
        const give = (result: boolean): void => { clearTimeout(timer); resolve(result); };
        element.addEventListener('timeupdate', () => {
          if (element.ended || element.seeking || element.currentTime < 0.05 || element.currentTime > seekedSeconds) return;
          give(element.error === null);
        });
        element.addEventListener('ended', () => { give(false); }, { once: true });
      });
    }
    element.pause();
    return { durationSeconds, seekableSeconds, seekedSeconds, ended: true, replayed };
  }, presses);
}

/** Size, hash and type of the audio exactly as the latest native recorder delivered it. */
export async function nativeDigest(page: Page): Promise<AudioDigest> {
  return page.evaluate(async () => {
    const hash = async (data: Uint8Array<ArrayBuffer>): Promise<string> =>
      [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const blobs = window.captureTest.chunks.at(-1) ?? [];
    const data = new Uint8Array(await new Blob(blobs).arrayBuffer());
    return { bytes: data.byteLength, sha256: await hash(data), type: (blobs[0]?.type ?? '').split(';')[0].trim().toLowerCase() };
  });
}

/**
 * Whether a WebM recording in the player holds exactly the frames that the native recorder delivered.
 * Only what is in front of the first cluster may differ, and the index that WebKit writes behind the last one.
 */
export async function sameEncodedData(page: Page, label: string): Promise<boolean> {
  return page.getByLabel(label, { exact: true }).evaluate(async element => {
    if (!(element instanceof HTMLMediaElement)) throw new Error('Expected a player');
    const find = (bytes: Uint8Array, id: number[]): number => bytes.findIndex((_, at) => id.every((byte, index) => bytes[at + index] === byte));
    const cluster = [0x1f, 0x43, 0xb6, 0x75];
    const player = new Uint8Array(await (await fetch(element.src)).arrayBuffer());
    const native = new Uint8Array(await new Blob(window.captureTest.chunks.at(-1)).arrayBuffer());
    const frames = player.subarray(find(player, cluster));
    const recorded = native.subarray(find(native, cluster));
    const rest = recorded.subarray(frames.length);
    return frames.length > 0 && frames.every((byte, index) => byte === recorded[index]) && (rest.length === 0 || find(rest, [0x1c, 0x53, 0xbb, 0x6b]) === 0);
  });
}

/** Counts of everything a session can leave behind in the page. */
export async function resourceCounts(page: Page): Promise<{ requests: number; streams: number; liveTracks: number; recorders: number; activeRecorders: number; urls: number }> {
  return page.evaluate(() => ({
    requests: window.captureTest.requests, streams: window.captureTest.streams.length,
    liveTracks: [...window.captureTest.tracks, ...window.captureTest.copies].filter(track => track.readyState !== 'ended').length,
    recorders: window.captureTest.recorders.length,
    activeRecorders: window.captureTest.recorders.filter(recorder => recorder.state !== 'inactive').length,
    urls: window.captureTest.urls.size,
  }));
}
