---
title: Voice input for assistant-ui
description: Turn on assistant-ui's microphone button with your own speech-to-text service, or with Whisper in the browser. A dictation adapter that records in Chromium, Firefox and WebKit.
---

# Voice input for assistant-ui

The chat box of [assistant-ui](https://www.assistant-ui.com) has a microphone button, which stays hidden until your runtime has a dictation adapter. This adapter records what the user says. The text then comes from the speech model of your choice, on your server or [in the browser](transcribe-in-browser.md).

## Install

In a project with assistant-ui:

```sh
npx shadcn@latest add trigger-xyz/recstead/assistant-ui-dictation
npx shadcn@latest add trigger-xyz/recstead/transcribe-route
```

The first command adds the adapter as `lib/dictation-adapter.ts`. The second adds the route `/api/transcribe` for Next.js, and an empty `OPENAI_API_KEY` in `.env.local`. Put your key there. The route also takes [other services](transcribe.md#other-providers-and-longer-recordings), and [needs a check of who may call it](transcribe.md#the-route) before you deploy.

## Give it to your runtime

```tsx
'use client';

import { useEffect, useState } from 'react';
import { AssistantRuntimeProvider } from '@assistant-ui/react';
import { useChatRuntime } from '@assistant-ui/ai-sdk';
import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import { createDictationAdapter } from '@/lib/dictation-adapter';

export default function Assistant() {
  const [dictation] = useState(() => createDictationAdapter());
  const runtime = useChatRuntime({ adapters: { dictation } });
  useEffect(
    () => dictation.follow(runtime.threads),
    [dictation, runtime],
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread />
    </AssistantRuntimeProvider>
  );
}
```

The microphone button is now there. Press it, speak, and press it again. The text goes into the chat box, after what the user has typed.

Keep the effect. By itself, assistant-ui goes on recording in a thread that the user has left, and shows no sign of it in the next one. Next.js does the same to a whole page if you use `cacheComponents`. With `follow` the microphone goes off, and what the user has said is in the chat box when they come back.

The other runtimes of assistant-ui take `adapters` too. If you have built your own chat box, give it [the buttons `Dictate` and `StopDictation`](https://www.assistant-ui.com/docs/guides/dictation#ui-composerprimitivedictate).

## Without a server

Whisper can run in the browser. Then you need no route and no API key, and the recording stays on the device. The first use downloads 85 MB. [Read what else to expect](transcribe-in-browser.md) before you choose this.

```sh
npx shadcn@latest add trigger-xyz/recstead/transcribe-in-browser
```

Then create the adapter with this function, in the same place as above:

```tsx
import { useState } from 'react';
import { createDictationAdapter } from '@/lib/dictation-adapter';
import { transcribeInBrowser } from '@/lib/transcribe-in-browser';

const [dictation] = useState(
  () => createDictationAdapter(transcribeInBrowser, { deadline: false }),
);
```

`deadline: false` is for the first use, which can take minutes. Otherwise the adapter gives up after two. This function looks after itself: it gives up when nothing has moved for five minutes.

## With a route you have already

The adapter takes any function that turns a recording into text. This one is for the route from [assistant-ui's own guide](https://www.assistant-ui.com/docs/guides/dictation#server-side-transcription). Create the adapter with `createDictationAdapter(transcribe)`:

```ts
import type { RecordingResult } from 'recstead';

export async function transcribe(
  { blob }: RecordingResult,
  signal: AbortSignal,
) {
  const body = new FormData();
  body.append('audio', blob);
  const answer = await fetch('/api/transcribe', {
    method: 'POST',
    body,
    signal,
  });
  if (!answer.ok)
    throw new Error(`The server answered ${answer.status}`);
  const { text } = await answer.json() as { text: string };
  return text;
}
```

`blob` is a file whose name fits its format, such as `recording.webm` from Chrome and `recording.m4a` from WebKit. Many speech services read the format from the name.

## Say what went wrong

If the microphone is blocked or a request fails, assistant-ui shows nothing. Since version 0.15.37 you can ask it for the reason:

```tsx
'use client';

import { useAuiState } from '@assistant-ui/react';

const MESSAGES: Record<string, string> = {
  'not-allowed': 'Allow the microphone in your browser to speak.',
  'audio-capture': 'The microphone is missing or was disconnected.',
  'no-speech': 'No speech was heard.',
  network: 'The recording could not be transcribed.',
};

export function DictationProblem() {
  const end = useAuiState(state => state.composer.lastDictationEnd);
  if (end?.reason !== 'error') return null;
  const message = MESSAGES[end.error?.code ?? ''];
  return (
    <p role="alert">{message ?? 'Voice input does not work here.'}</p>
  );
}
```

Put it anywhere inside `AssistantRuntimeProvider`. The four codes are the same as from assistant-ui's own adapter. A text that has not come after two minutes counts as `network` too, also with a function of your own. Every other failure has [a code of Recstead](../guide/api.md#results-and-failures).

## What the adapter takes care of

- **A recording that ends by itself.** After three minutes the recording stops, and its text arrives without another press. The limit is at the top of `dictation-adapter.ts`.
- **A microphone that is unplugged.** What was said until then still becomes text.
- **A message that is sent early.** The recording or the request ends, and no text turns up in the next message.
- **A recording that nobody waits for.** If assistant-ui replaces it with another one, or the user deletes its thread, it goes to no speech service.
- **An unanswered permission request.** If the user stops waiting and answers later, the microphone does not stay on.

## Which adapter to choose

assistant-ui comes with `WebSpeechDictationAdapter`, which uses the browser's own recognition.

| | This adapter | `WebSpeechDictationAdapter` |
| --- | --- | --- |
| The words appear | After the recording | While people speak |
| Browsers | Chromium, Firefox and WebKit | Chrome, Safari and, on computers, [Firefox since version 160](https://www.firefox.com/en-US/firefox/160.0/releasenotes/). In Edge it [fails on some computers](https://github.com/mdn/browser-compat-data/issues/22126) |
| Who hears it | Your server and the speech service, or nobody else | [A web service by default](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API) in some browsers |
| You pay | For each minute, or nothing in the browser | Nothing |

### If a recording must not get lost

assistant-ui has no button to try again, so a failed request costs the user what they said. Our [voice input](../components/voice-input.md) keeps the recording, and shows a waveform and the time. It works in assistant-ui as well, in place of the two buttons in your chat box:

```tsx
'use client';

import { useAui, useAuiState } from '@assistant-ui/react';
import { VoiceInput } from '@/components/voice-input';

export function ComposerVoiceInput() {
  const aui = useAui();
  const thread = useAuiState(state => state.threadListItem.id);
  const insert = (text: string) => {
    // The user has just opened another thread.
    if (aui.threads.getState().mainThreadId !== thread) return;
    const { text: draft } = aui.composer.getState();
    aui.composer.setText(`${draft} ${text}`.trim());
  };
  // The key ends a recording that belongs to another thread.
  return <VoiceInput key={thread} onTranscript={insert} />;
}
```
