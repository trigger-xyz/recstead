# Recstead: microphone recording for React, Next.js and TypeScript

[![npm](https://img.shields.io/npm/v/recstead)](https://www.npmjs.com/package/recstead)
[![Checks](https://github.com/trigger-xyz/recstead/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/trigger-xyz/recstead/actions/workflows/ci.yml)

Record a voice message, a note or speech to transcribe, and get back a complete audio file in its real format. Failures are typed, and the microphone is released when you are done. The library sends nothing anywhere: what happens to the file is up to your code.

**[Try it in your browser](https://trigger-xyz.github.io/recstead/demo)** or read the [documentation](https://trigger-xyz.github.io/recstead/). There are three ways to start:

- **Build your own recorder:** `npm install recstead`, then record [in React](#record-in-react) or [in plain TypeScript](#record-without-react).
- **Take a finished microphone button** for a chat box or a text field, if you use shadcn/ui: [voice input](#voice-input-for-a-chat-box).
- **Repair recordings that something else has made** and that show no length: [one function](#fix-or-convert-any-recording) adds it to WebM from Chromium, Firefox and WebKit, sound or video, of any size.

## Voice input for a chat box

<a href="https://trigger-xyz.github.io/recstead/components/voice-input"><picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://trigger-xyz.github.io/recstead/voice-input-dark-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="https://trigger-xyz.github.io/recstead/voice-input-still.webp">
  <source media="(prefers-color-scheme: dark)" srcset="https://trigger-xyz.github.io/recstead/voice-input-dark.webp">
  <img src="https://trigger-xyz.github.io/recstead/voice-input.webp" width="544" height="114" alt="A chat box with a microphone button. While someone speaks, a waveform moves and a clock counts. Then the words appear in the text field.">
</picture></a>

In a Next.js app with [shadcn/ui](https://ui.shadcn.com), two commands add the microphone button and the route that turns speech into text:

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
npx shadcn@latest add trigger-xyz/recstead/transcribe-route
```

Put your `OPENAI_API_KEY` into `.env.local`, and the button next to your text field, in a component with `'use client'`. `insert` is your function there that adds the words to the text:

```tsx
import { VoiceInput } from '@/components/voice-input';

<VoiceInput onTranscript={insert} />
```

Everybody who can call the route spends your credit, so decide who may do that before you put the app online.

The files land in your project and are yours to change. [How to use it](https://trigger-xyz.github.io/recstead/components/voice-input), also in [shadcn's Prompt Input and chatbot template](https://trigger-xyz.github.io/recstead/recipes/shadcn-chat), with the AI SDK, in [assistant-ui](https://trigger-xyz.github.io/recstead/recipes/assistant-ui) or with your own server.

To do without a server and an API key, take a speech model that runs in the browser instead of the route. The recording then [never leaves the device](https://trigger-xyz.github.io/recstead/recipes/transcribe-in-browser). Add the model, and give it to the button:

```sh
npx shadcn@latest add trigger-xyz/recstead/transcribe-in-browser
```

```tsx
import { transcribeInBrowser } from '@/lib/transcribe-in-browser';

<VoiceInput onTranscript={insert} transcribe={transcribeInBrowser} />
```

For voice messages and notes there is a [voice recorder](https://trigger-xyz.github.io/recstead/components/voice-recorder), where people record, pause, listen, and then send or discard:

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-recorder
```

Or start from a complete app: [voice notes](https://trigger-xyz.github.io/recstead/recipes/voice-notes) with Next.js, which writes down what was said. You can put it on Vercel in a few minutes, without an API key.

To build your own interface instead, install the library:

<!-- #region start -->
```sh
npm install recstead
```

The page needs HTTPS or `localhost`, and a recording should start with a click: that is when people expect the browser to ask for the microphone.

## Record in React

```tsx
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

/** Returns what to tell the user if it cannot start. */
export async function record() {
  try {
    await recorder.start();
    return '';
  } catch (error) {
    if (!isRecorderFailure(error)) throw error;
    // Discarded while the browser was still asking: nothing went wrong.
    if (error.code === 'CANCELLED') return '';
    return error.code === 'PERMISSION_DENIED'
      ? 'Allow the microphone, then try again.'
      : error.message;
  }
}

export const finish = () => recorder.stop();
export const discard = () => recorder.cancel();

// When the page no longer needs a recorder:
export const close = () => recorder.dispose();
```

For Vue and Nuxt, [one composable](https://trigger-xyz.github.io/recstead/recipes/vue) is all it takes.

## Fix or convert any recording

Two functions also work on recordings from your own `MediaRecorder`, or on files that you have already stored. The first runs in Node.js too:

```ts
import { fixWebmDuration } from 'recstead/webm';
import { toWav } from 'recstead/wav';

// Adds the length and the index that a WebM recording lacks. Also for video.
export const complete = (chunks: Blob[]) =>
  fixWebmDuration(new Blob(chunks, { type: chunks[0]?.type ?? '' }));

// For a speech service that takes only WAV, at 16,000 samples a second.
export const forSpeech = (recording: Blob) => toWav(recording, 16_000);
```

The first takes sound and video of any size. Only a video without sound that can end on a still picture [needs your own measurement](https://trigger-xyz.github.io/recstead/problems/no-duration#fix-4-write-the-length-into-the-file) as well. The function can take the place of `fix-webm-duration`: in [our tests](https://trigger-xyz.github.io/recstead/compare/fix-webm-duration), 7 of 9 recordings repaired with version 1.0.6 of that no longer played in Playwright's WebKit, and in Chrome and Firefox it repaired nothing above 2 GB. Recstead already uses the function for its own recordings.
<!-- #endregion start -->

## What it takes care of

- **The microphone is released** after stop, discard, failure and unmount. That includes a permission the user grants after giving up.
- **You get the whole file.** `stop()` waits for the last audio data. A recording that was cut short is marked `partial`, never passed off as complete.
- **Players show the length and can seek.** Browsers leave the duration and the index out of the WebM they record in chunks. Players then show `--:--`, and Chrome [does not play the one from Firefox](https://trigger-xyz.github.io/recstead/problems/firefox-webm). Recstead adds both, unless your limits for the size and for the time to finish leave no room for them.
- **The format is the real one.** You get the MIME type and the file name of what the browser recorded, not a hopeful `.mp3`.
- **Every failure has a code**, such as `PERMISSION_DENIED`, `DEVICE_NOT_FOUND` or `INSECURE_CONTEXT`, so you can tell the user what to do.
- **You can listen in.** `getAnalysisStream()` gives you the live sound for a level meter or a waveform, and nothing you do to it can harm the recording.
- **Recordings have limits.** The defaults are 16 MiB and five minutes. You can change both.
- **Server rendering and StrictMode work.** Nothing touches a browser API until you call `start()`.

The core has no dependencies and no React. The hooks need React 18 or 19. Both work in Jest and Vitest without settings, and [a page](https://trigger-xyz.github.io/recstead/recipes/testing) shows how to test code that uses the microphone.

## What it leaves to you

Recstead records the microphone and nothing else. It does not capture a screen or a camera, encode MP3, or upload. It returns a standard `File`, so any of those can come after it.

## How it is tested

Every release records in Google Chrome, Chromium, Firefox and WebKit, each with its own encoder, then plays, decodes and uploads the result. A model test runs random sequences of commands and browser events, and checks after every step that no microphone is left on. The checks use generated audio and the engines' automation builds. Physical microphones, Safari itself and mobile devices are [not verified](docs/testing.md#not-verified).

## Status

`1.0.0` is stable and follows semantic versioning. A test guards the API against accidental change, and the reference says [what counts as a breaking change](docs/api.md#versioning-and-support).

## Read more

- [Integration guide](docs/integration.md): who owns a recording, uploads, storage, navigation and failures
- [API reference](docs/api.md): every option, command, state and error code
- [Voice input](https://trigger-xyz.github.io/recstead/components/voice-input) and [voice recorder](https://trigger-xyz.github.io/recstead/components/voice-recorder): the components above, with a live preview, their props and what people see in each step
- [Record and transcribe](https://trigger-xyz.github.io/recstead/recipes/transcribe): a Next.js route that turns speech into text
- [Speech to text in the browser](https://trigger-xyz.github.io/recstead/recipes/transcribe-in-browser): Whisper on the visitor's device, with what it gets wrong and how fast it is
- [Voice input for assistant-ui](https://trigger-xyz.github.io/recstead/recipes/assistant-ui): an adapter that turns on its microphone button
- [Stop on silence](https://trigger-xyz.github.io/recstead/recipes/stop-on-silence): a hook that ends the recording when the user stops talking
- [Record WAV](https://trigger-xyz.github.io/recstead/recipes/wav): for speech services and models that take nothing else
- [Browser recording problems](https://trigger-xyz.github.io/recstead/problems/no-duration): recordings without a length, Firefox recordings that other browsers do not play, formats a server refuses, a microphone that stays on, `mediaDevices` that is undefined, and refused permission
- [React audio recorders compared](https://trigger-xyz.github.io/recstead/compare/react-audio-recorders), and how to move here from [`react-media-recorder`](https://trigger-xyz.github.io/recstead/compare/react-media-recorder#the-same-interface-with-recstead), [`react-audio-voice-recorder`](https://trigger-xyz.github.io/recstead/compare/react-audio-voice-recorder#the-same-interface-with-recstead) or [`fix-webm-duration`](https://trigger-xyz.github.io/recstead/compare/fix-webm-duration): a small file with the same interface, or only another import
- For coding agents: `npx skills add trigger-xyz/recstead`, or the pages [as Markdown](https://trigger-xyz.github.io/recstead/llms.txt)
- [Example applications](https://github.com/trigger-xyz/recstead/tree/main/examples): a voice-message composer in React, and voice notes in plain TypeScript
- [Architecture](docs/architecture.md), [testing and limits](docs/testing.md), [changelog](CHANGELOG.md) and [contributing](CONTRIBUTING.md)

Released under the [MIT license](LICENSE).
