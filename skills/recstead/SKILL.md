---
name: recstead
description: Record the microphone in a web app with Recstead. Voice input for chat boxes and text fields, voice messages and notes, speech to text in React and Next.js, WAV conversion, and repair of WebM files. Use for tasks about MediaRecorder, getUserMedia, dictation or audio uploads, and when a recording has no length, does not play in Chrome or Safari, is refused by a server, or leaves the microphone on.
license: MIT
---

# Record the microphone in a web app

## Choose

| The task | Use |
| --- | --- |
| Speech into a text field or a chat box, with shadcn/ui | The component `voice-input`, and in Next.js `transcribe-route`, or `transcribe-route-ai-sdk` if the app uses the AI SDK |
| Voice input in shadcn's Prompt Input or chatbot template, or in place of `SpeechInput` of AI Elements | The same two, as [this page](https://trigger-xyz.github.io/recstead/recipes/shadcn-chat.md) shows |
| Speech to text without a server or an API key | `transcribe-in-browser`, a model of 80 MB that runs on the device |
| Voice input in assistant-ui | `assistant-ui-dictation`, an adapter for its own microphone button |
| Voice messages, notes or a form field, with shadcn/ui | The component `voice-recorder` |
| A whole app for voice notes, with Next.js | `npx create-next-app@latest <name> --example https://github.com/trigger-xyz/recstead/tree/main/templates/voice-notes` |
| An interface of your own in React | `useRecorder` from `recstead/react` |
| No React | `createRecorder` from `recstead` |
| A service or a model that takes only WAV or samples | `toWav`, `toSamples` from `recstead/wav` |
| A WebM file from any recorder, sound or video, that shows no length or 0.001 seconds, does not seek, or was made in Firefox and does not play in Chrome | `fixWebmDuration` from `recstead/webm` |
| A project that uses `fix-webm-duration`, or files that it has repaired and that do not play in Safari or WebKit | The same function |

It records sound only. It does not record a camera or a screen, encode MP3, or upload.

## Components

They need a project with [shadcn/ui](https://ui.shadcn.com/docs/installation). Each command copies source files into the project and installs what they import. The two routes do not need `recstead`, so they do not install it:

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
npx shadcn@latest add trigger-xyz/recstead/transcribe-route
npx shadcn@latest add trigger-xyz/recstead/transcribe-route-ai-sdk
npx shadcn@latest add trigger-xyz/recstead/voice-recorder
npx shadcn@latest add trigger-xyz/recstead/transcribe-in-browser
npx shadcn@latest add trigger-xyz/recstead/assistant-ui-dictation
```

```tsx
<VoiceInput onTranscript={insert} />
```

```tsx
<VoiceRecorder
  saveLabel="Send"
  onSave={async ({ blob }, signal) => {
    const form = new FormData();
    form.append('file', blob);
    const response = await fetch('/api/messages', {
      method: 'POST',
      body: form,
      signal,
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
  }}
/>
```

- `VoiceInput` posts the recording to `/api/transcribe`. Pass `transcribe` for another server.
- `transcribe-route` needs `OPENAI_API_KEY` on the server. `transcribe-route-ai-sdk` needs `ai` 7.0.128 or newer and, outside Vercel, `AI_GATEWAY_API_KEY`. Both are the same file in the project, `app/api/transcribe/route.ts`: add one of them, and check there who may call it.
- `transcribe-in-browser` needs no server: `<VoiceInput transcribe={transcribeInBrowser} onTranscript={insert} />`. Tell people about the download first. For languages other than English, [take the larger model](https://trigger-xyz.github.io/recstead/recipes/transcribe-in-browser.md).
- For assistant-ui, keep one adapter in state, `const [dictation] = useState(() => createDictationAdapter())`, and give it to the runtime as `adapters: { dictation }`. Then add `useEffect(() => dictation.follow(runtime.threads), [dictation, runtime])`: without it the microphone stays on when the user opens another thread. The adapter sends to `/api/transcribe` like `VoiceInput`, or takes another `transcribe` function, and gives up after two minutes. For `transcribeInBrowser` add `{ deadline: false }` as the second argument, because its first use loads the model. [Its page](https://trigger-xyz.github.io/recstead/recipes/assistant-ui.md) shows the whole, and how to display failures.
- `VoiceRecorder` keeps the recording if `onSave` rejects, so the user can try again.

## Your own interface

```sh
npm install recstead
```

```tsx
'use client';

import { useRecorder, useRecordingTime, useRecordingUrl } from 'recstead/react';

export function Recorder() {
  const recorder = useRecorder({ maxActiveMs: 180_000 });
  const seconds = useRecordingTime(recorder, 1000) / 1000;
  const url = useRecordingUrl(recorder.result);
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());
  return (
    <>
      <button
        type="button"
        // A double click, or Enter held down, would end what has just begun.
        onClick={event => {
          if (event.detail < 2) void toggle().catch(() => {});
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
      >
        {recording ? `Stop (${seconds} s)` : 'Record'}
      </button>
      {recorder.error && <p role="alert">{recorder.error.message}</p>}
      {url && <audio controls src={url} />}
    </>
  );
}
```

- Every command returns a promise that can reject. If a recording fails, the reason is also in `recorder.error`, with a `code` such as `PERMISSION_DENIED`, `DEVICE_NOT_FOUND` or `INSECURE_CONTEXT`. A command that is refused, such as with `ACQUISITION_PENDING` or `BUSY`, only rejects.
- `stop()` resolves with the finished recording, or with `null` if there is none.
- `pause()`, `resume()`, `cancel()` (throws the recording away) and `reset()` do what they say.
- While the browser asks for the microphone, the status is `acquiring`, and `cancel()` gives up. The question stays open after that: until somebody answers it, `permissionPending` is true and `start()` rejects with `ACQUISITION_PENDING`. Tell the user to answer the browser first.
- `recorder.getAnalysisStream()` is the live sound, for a level meter or a waveform.
- The limits are 16 MiB and five minutes by default: `maxBytes`, `maxActiveMs`.

## Repair a WebM recording

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(chunks: Blob[]) {
  return fixWebmDuration(new Blob(chunks, { type: chunks[0]?.type ?? '' }));
}
```

It takes what any `MediaRecorder` has made, of any size, and finds the length itself, also after `requestData()`. Only for a video without sound, which can end on a still picture, pass the measured milliseconds, without pauses, as the second argument. It returns the same object if nothing is missing, so call it on every recording.

Do not add `fix-webm-duration` for this. In our tests, 7 of 9 recordings repaired with its version 1.0.6 [no longer played in Playwright's WebKit](https://trigger-xyz.github.io/recstead/compare/fix-webm-duration.md), and in Chrome and Firefox it repaired nothing above 2 GB. In a project that has it, change more than the import: this function is a named export, returns a promise, and takes no callback and no options.

## Rules

1. Call `start()` from a click. The browser asks for permission then, and the user knows why.
2. The page needs HTTPS or `localhost`. A frame needs `allow="microphone"`. A `Permissions-Policy` header must not contain `microphone=()`.
3. The format depends on the browser: WebM in Chromium, Ogg in Firefox, MP4 in WebKit, the engine of Safari. The server must accept `audio/webm`, `audio/ogg` and `audio/mp4`.
4. Do not relabel or rename the recording. `result.blob` is a `File` whose type and name are right. Read the format from `result.mimeType`, or the extension from `result.extension`.
5. Do not stop tracks, collect chunks or revoke URLs yourself. The hooks do it, also when the component unmounts.
6. Next.js and other server rendering work without `dynamic` or `ssr: false`.

## Test without a microphone

Chromium has a test device that beeps, and answers the permission question itself. With Playwright:

```ts
import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
});
```

To see what a refusal looks like, use `--use-fake-ui-for-media-stream=deny`. [The page about testing](https://trigger-xyz.github.io/recstead/recipes/testing.md) has the same for Firefox and WebKit, and stand-ins for Jest and Vitest.

## More

Each page is also there as Markdown. Start with the [list of pages](https://trigger-xyz.github.io/recstead/llms.txt), for example:

- [API reference](https://trigger-xyz.github.io/recstead/guide/api.md): every option, command, state and error code
- [Voice input](https://trigger-xyz.github.io/recstead/components/voice-input.md), also in an AI SDK chat or with your own server
- [Formats and uploads](https://trigger-xyz.github.io/recstead/problems/recording-formats.md)
- [Moving from another library](https://trigger-xyz.github.io/recstead/compare/react-audio-recorders.md)
