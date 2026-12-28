---
title: Test code that uses the microphone
description: A test microphone for Playwright in Chromium, Firefox and WebKit, and stand-ins for getUserMedia and MediaRecorder in Jest and Vitest.
---

# Test code that uses the microphone

A test has no microphone, and there is nobody who allows it. You have two ways around that:

- **A real browser with a test microphone.** It shows whether recording works: the format, the length, and whether the microphone goes off.
- **Stand-ins in jsdom.** They are fast, and show what your component does with each answer of the browser.

## In a real browser, with Playwright

Chromium and Firefox have a test microphone. One beeps twice a second, the other is a steady tone. This turns them on, and answers the question for permission:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: { baseURL: 'http://localhost:3000' },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        launchOptions: {
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
          ],
        },
      },
    },
    {
      name: 'firefox',
      use: {
        browserName: 'firefox',
        launchOptions: {
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
          },
        },
      },
    },
    // Only the build for macOS has a MediaRecorder.
    ...(process.platform === 'darwin'
      ? [{ name: 'webkit', use: { browserName: 'webkit' as const } }]
      : []),
  ],
});
```

On macOS 27 Firefox can stop at once, with "Could not find profile folder". A home folder of its own helps:

```sh
CFFIXED_USER_HOME="$(mktemp -d)" npx playwright test
```

Playwright's WebKit has no such microphone. There, a tone takes its place. The same file keeps every track that your page gets or copies, so a test can ask whether the microphone is still on:

```ts
// e2e/microphone.ts
import { test as base } from '@playwright/test';

type Fixtures = {
  /** Whether the browser allows the microphone. */
  microphoneAllowed: boolean;
  microphone: {
    /** Whether the page has a microphone that is still on. */
    isOn(): Promise<boolean>;
  };
};

export const test = base.extend<Fixtures>({
  microphoneAllowed: [true, { option: true }],
  microphone: [
    async ({ page, browserName, microphoneAllowed }, use) => {
      const settings = {
        allowed: microphoneAllowed,
        needsTone: browserName === 'webkit',
      };
      await page.addInitScript(({ allowed, needsTone }) => {
        const tracks: MediaStreamTrack[] = [];
        Object.assign(window, { microphoneTracks: tracks });

        const open = MediaDevices.prototype.getUserMedia;
        const tone = async () => {
          const context = new AudioContext();
          const source = context.createOscillator();
          const target = context.createMediaStreamDestination();
          source.connect(target);
          source.start();
          await context.resume();
          return target.stream;
        };
        MediaDevices.prototype.getUserMedia = async function (constraints) {
          if (!allowed) {
            throw new DOMException('Permission denied', 'NotAllowedError');
          }
          const stream = await (needsTone
            ? tone()
            : open.call(this, constraints));
          tracks.push(...stream.getTracks());
          return stream;
        };

        // A copy keeps the microphone on, too.
        const copy = MediaStreamTrack.prototype.clone;
        MediaStreamTrack.prototype.clone = function () {
          const track = copy.call(this);
          if (tracks.includes(this)) tracks.push(track);
          return track;
        };
        MediaStream.prototype.clone = function () {
          return new MediaStream(
            this.getTracks().map((track) => track.clone()),
          );
        };
      }, settings);
      await use({
        isOn: () =>
          page.evaluate(() => {
            const { microphoneTracks } = window as unknown as {
              microphoneTracks: MediaStreamTrack[];
            };
            return microphoneTracks.some(
              (track) => track.readyState === 'live',
            );
          }),
      });
    },
    { auto: true },
  ],
});
```

A test then uses your page as a person would:

```ts
// e2e/recorder.spec.ts
import { expect } from '@playwright/test';
import { test } from './microphone';

test('records, and turns the microphone off', async ({ page, microphone }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Record' }).click();
  await expect.poll(() => microphone.isOn()).toBe(true);
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Stop' }).click();

  const player = page.locator('audio');
  await expect(player).toBeVisible();
  const length = () =>
    player.evaluate((audio: HTMLAudioElement) => audio.duration);
  // A busy machine can start late. Infinity: the file has no length.
  await expect.poll(length).toBeGreaterThan(1);
  expect(await length()).toBeLessThan(10);
  expect(await microphone.isOn()).toBe(false);
});

test.describe('without permission', () => {
  test.use({ microphoneAllowed: false });

  test('says so, and lets the user try again', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Record' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record' })).toBeVisible();
  });
});
```

If the length is `Infinity`, [the browser has left it out of the file](../problems/no-duration.md).

### Speech instead of a beep

Chromium can play a WAV file as the microphone, over and over. Add this to its `args`:

```ts
const speech = '--use-file-for-fake-audio-capture=/path/to/speech.wav';
```

With `%noloop` behind the path it plays once. The file should then end with a moment of silence, because Chromium goes on repeating the last milliseconds.

### On a server without sound

Firefox starts no `AudioContext` on a machine without a sound output, such as GitHub's Linux machines. A level meter then stays at zero. Recording the test microphone works.

## In Jest or Vitest

jsdom has no microphone and no recorder. Your code stops with one of these:

```text
TypeError: Cannot read properties of undefined (reading 'getUserMedia')
ReferenceError: MediaRecorder is not defined
TypeError: URL.createObjectURL is not a function
```

This file adds what most components need. Your code may use `addEventListener` or properties such as `onstop`. Sound comes when it calls `stop()` or `requestData()`, and not in between, as it would after `start(1000)` in a browser.

```ts
// src/test/microphone.ts
let tracks: TestTrack[] = [];

/** Also calls properties such as "onstop", like a browser. */
class TestTarget extends EventTarget {
  override dispatchEvent(event: Event) {
    const handler: unknown = Reflect.get(this, `on${event.type}`);
    if (typeof handler === 'function') handler.call(this, event);
    return super.dispatchEvent(event);
  }
}

class TestTrack extends TestTarget {
  kind = 'audio';
  readyState = 'live';
  enabled = true;
  muted = false;
  constructor() {
    super();
    tracks.push(this);
  }
  clone() {
    return new TestTrack();
  }
  stop() {
    this.readyState = 'ended';
  }
}

class TestRecorder extends TestTarget {
  static isTypeSupported = (type: string) => type.startsWith('audio/webm');
  state = 'inactive';
  mimeType = 'audio/webm';
  start() {
    this.state = 'recording';
    this.tell('start');
  }
  pause() {
    this.state = 'paused';
    this.tell('pause');
  }
  resume() {
    this.state = 'recording';
    this.tell('resume');
  }
  requestData() {
    const data = new Blob(['sound'], { type: this.mimeType });
    this.tell('dataavailable', { data });
  }
  stop() {
    this.requestData();
    this.state = 'inactive';
    this.tell('stop');
  }
  /** A moment later, like a browser. This also works with fake timers. */
  private tell(type: string, details = {}) {
    void Promise.resolve().then(() => {
      this.dispatchEvent(Object.assign(new Event(type), details));
    });
  }
}

/** Gives jsdom a microphone and a recorder. Call it before each test. */
export function installMicrophone() {
  tracks = [];
  let refusal: DOMException | undefined;
  const streamOf = (track: TestTrack): object => ({
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
    clone: () => streamOf(track.clone()),
  });
  const getUserMedia = async () => {
    if (refusal) throw refusal;
    return streamOf(new TestTrack());
  };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  Object.assign(globalThis, { MediaRecorder: TestRecorder });
  Object.assign(URL, {
    createObjectURL: () => 'blob:recording',
    revokeObjectURL: () => {},
  });
  return {
    isOn: () => tracks.some((track) => track.readyState === 'live'),
    refuse: () => {
      refusal = new DOMException('Permission denied', 'NotAllowedError');
    },
  };
}
```

With it, a test covers the two mistakes that are easy to make: a microphone that stays on when the component goes away, and a refusal that nobody sees. This one is for React with Testing Library:

```tsx
// src/voice-recorder.test.tsx
import { fireEvent, render, screen } from '@testing-library/react';
import { installMicrophone } from './test/microphone';
import { VoiceRecorder } from './voice-recorder';

let microphone: ReturnType<typeof installMicrophone>;
beforeEach(() => {
  microphone = installMicrophone();
});

test('the microphone goes off when the component leaves', async () => {
  const { unmount } = render(<VoiceRecorder />);
  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  await screen.findByRole('button', { name: 'Stop' });
  expect(microphone.isOn()).toBe(true);
  unmount();
  expect(microphone.isOn()).toBe(false);
});

test('a refusal is shown', async () => {
  microphone.refuse();
  render(<VoiceRecorder />);
  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  expect(await screen.findByRole('alert')).not.toBeNull();
  expect(microphone.isOn()).toBe(false);
});
```

Vitest and Jest must not pick up the tests for Playwright. So let them look into `src` only:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { dir: 'src', environment: 'jsdom', globals: true },
});
```

In Jest, that is `roots: ['<rootDir>/src']` and `testEnvironment: 'jsdom'`.

If your code reads `MediaRecorder` while it loads, `beforeEach` comes too late. Then call `installMicrophone()` in one of the `setupFiles` as well.

## What such a test does not tell you

- Neither kind records a person. Whether speech is loud and clear enough takes a real microphone.
- The stand-ins always deliver WebM. Other browsers record [other formats](../problems/recording-formats.md), and only a real one shows whether your server takes them.
- Playwright's WebKit is close to Safari, but not the same program. [Open a page of yours in Safari](../problems/browser-test.md) once before a release.

## With Recstead

Recstead's hooks and its [finished components](../components/voice-input.md) need nothing else in either kind of test. This is the component for the tests above:

```tsx
// src/voice-recorder.tsx
'use client';

import { useRecorder, useRecordingUrl } from 'recstead/react';

export function VoiceRecorder() {
  const recorder = useRecorder();
  const url = useRecordingUrl(recorder.result);
  const { status } = recorder;
  const recording = status === 'recording';
  // The browser asks for the microphone, or turns it on.
  const waiting = status === 'acquiring' || status === 'initializing';
  // It may still be asking after a cancel. Nothing starts before the answer.
  const asking = recorder.permissionPending && !waiting;
  const busy = asking || status === 'stopping' || status === 'finalizing';
  const problem = asking
    ? "Answer the browser's microphone request first."
    : recorder.error?.message;

  async function press() {
    if (busy) return;
    try {
      if (recording) await recorder.stop();
      else if (waiting) await recorder.cancel();
      else await recorder.start();
    } catch {
      // A failure is in recorder.error. A cancelled start ends here too.
    }
  }

  return (
    <div>
      <button
        type="button"
        aria-disabled={busy}
        // A double click, or Enter held down, would end what has just begun.
        onClick={event => {
          if (event.detail < 2) void press();
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
      >
        {recording ? 'Stop' : waiting ? 'Cancel' : 'Record'}
      </button>
      {problem && <p role="alert">{problem}</p>}
      {url && <audio controls src={url} />}
    </div>
  );
}
```

In jsdom without the stand-ins, `start()` fails with the code `UNSUPPORTED_ENVIRONMENT`. Rendering on a server works as it is.

Every release of Recstead runs the code on this page: the files for Playwright in Chromium, Firefox and WebKit, the others in Jest 27, Jest 30 and Vitest 5.
