# Recstead: microphone recording for React, Next.js and TypeScript

[![npm](https://img.shields.io/npm/v/recstead)](https://www.npmjs.com/package/recstead)
[![Checks](https://github.com/trigger-xyz/recstead/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/trigger-xyz/recstead/actions/workflows/ci.yml)

Record a voice message, a note or speech to transcribe, and get back a complete audio file in its real format. Failures are typed, and the microphone is released when you are done.

**[Try it in your browser](https://trigger-xyz.github.io/recstead/demo)** or read the [documentation](https://trigger-xyz.github.io/recstead/).

<!-- #region start -->
```sh
npm install recstead
```

## Record in React

```tsx
'use client';

import { useRecorder, useRecordingUrl } from 'recstead/react';

export function VoiceRecorder() {
  const recorder = useRecorder();
  const url = useRecordingUrl(recorder.result);
  const recording = recorder.status === 'recording';

  async function toggle() {
    try {
      await (recording ? recorder.stop() : recorder.start());
    } catch {
      // A recording that failed is described by recorder.error, below.
    }
  }

  return (
    <div>
      <button onClick={toggle}>{recording ? 'Stop' : 'Record'}</button>
      {recorder.error && <p role="alert">{recorder.error.message}</p>}
      {url && <audio controls src={url} />}
    </div>
  );
}
```

That is a working recorder with playback. The browser asks for the microphone on the first click, and unmounting the component releases it.

## Send the recording

`stop()` resolves with the finished file. Send it with the type the browser recorded: that is WebM in Chromium, Ogg in Firefox and MP4 in WebKit.

```ts
const result = await recorder.stop();
if (result) {
  await fetch('/api/recordings', {
    method: 'POST',
    headers: { 'Content-Type': result.mimeType },
    body: result.blob,
  });
}
```

For a server that expects a form, `form.append('file', result.blob)` sends the right file name too, such as `recording.webm`.

`stop()` returns `null` when nothing was recorded, for example when the user stops while the permission prompt is open.

## Record without React

```ts
import { createRecorder, isRecorderFailure } from 'recstead';

const recorder = createRecorder({ maxActiveMs: 60_000 });

export async function record() {
  try {
    await recorder.start();
  } catch (error) {
    if (isRecorderFailure(error) && error.code === 'PERMISSION_DENIED') {
      return 'Allow the microphone, then try again.';
    }
    throw error;
  }
}

export const finish = () => recorder.stop();
export const discard = () => recorder.cancel();

// When the page no longer needs a recorder:
export const close = () => recorder.dispose();
```
<!-- #endregion start -->

## What it takes care of

- **The microphone is released** after stop, discard, failure and unmount. That includes a permission the user grants after giving up.
- **You get the whole file.** `stop()` waits for the last audio data. A recording that was cut short is marked `partial`, never passed off as complete.
- **Players show the right length.** Chromium leaves the duration out of the WebM it records, which players show as `--:--`. Recstead fills it in.
- **The format is the real one.** You get the MIME type and the file name of what the browser recorded, not a hopeful `.mp3`.
- **Every failure has a code**, such as `PERMISSION_DENIED`, `DEVICE_NOT_FOUND` or `INSECURE_CONTEXT`, so you can tell the user what to do.
- **You can listen in.** `getAnalysisStream()` gives you the live sound for a level meter or a waveform, and nothing you do to it can harm the recording.
- **Recordings have limits.** The defaults are 16 MiB and five minutes. You can change both.
- **Server rendering and StrictMode work.** Nothing touches a browser API until you call `start()`.

The core has no dependencies and no React. The hooks need React 18.3.1 or newer.

## What it leaves to you

Recstead records the microphone and nothing else. It does not capture a screen or a camera, convert to MP3 or WAV, or upload. It returns a standard `Blob`, so any of those can come after it.

## How it is tested

Every release records in Google Chrome, Chromium, Firefox and WebKit, each with its own encoder, then plays, decodes and uploads the result. A model test runs random sequences of commands and browser events, and checks after every step that no microphone is left on. The checks use generated audio and the engines' automation builds. Physical microphones, Safari itself and mobile devices are [not verified](docs/testing.md#not-verified).

## Status

`1.0.0` is stable and follows semantic versioning. A test guards the API against accidental change, and the reference says [what counts as a breaking change](docs/api.md#versioning-and-support).

## Read more

- [Integration guide](docs/integration.md): who owns a recording, uploads, storage, navigation and failures
- [API reference](docs/api.md): every option, command, state and error code
- [Record and transcribe](https://trigger-xyz.github.io/recstead/recipes/transcribe): a Next.js route that turns speech into text
- [Browser recording problems](https://trigger-xyz.github.io/recstead/problems/no-duration): recordings without a length, formats a server refuses, and a microphone that stays on
- [Example applications](https://github.com/trigger-xyz/recstead/tree/main/examples): a voice-message composer in React, and voice notes in plain TypeScript
- [Architecture](docs/architecture.md), [testing and limits](docs/testing.md), [changelog](CHANGELOG.md) and [contributing](CONTRIBUTING.md)

Released under the [MIT license](LICENSE).
