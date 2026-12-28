---
title: Voice input for React and shadcn/ui
description: A microphone button for a chat box or any text field. It records, shows a live waveform, transcribes the speech and gives you the text. Installed with shadcn as source you own.
---

# Voice input

A microphone button for a chat box or any other text field. Press it, speak, and press the check mark. The words are added to the text, where they can still be corrected before anything is sent.

<ComponentPreview name="voice-input" title="A chat box with voice input" />

This site has no server, so the preview inserts a description of your recording instead of its words. The audio stays in the page.

## Install

In a Next.js app that uses [shadcn/ui](https://ui.shadcn.com/docs/installation):

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
npx shadcn@latest add trigger-xyz/recstead/transcribe-route
```

The first command copies the component and its waveform into your project, and installs `recstead`. The files are yours to change, texts and icons included. They work with each library that shadcn can build on: Base UI, Radix, React Aria and UI SDK.

The second adds the route `/api/transcribe`, and an empty `OPENAI_API_KEY` in `.env.local`. Put your key there. If your app uses the AI SDK, [`transcribe-route-ai-sdk`](../recipes/transcribe.md#with-the-ai-sdk) can take the place of `transcribe-route`. In an app without Next.js, leave this command out and see [your own server](#your-own-server). To do without a server and a key, [let the browser turn speech into text](../recipes/transcribe-in-browser.md).

::: warning Protect the route
Anyone who can call `/api/transcribe` spends your API credit. Check who the user is, and limit how often they can call it, before you deploy.
:::

## Use it

Give `VoiceInput` a function that takes the text:

```tsx
'use client';

import { useState } from 'react';
import { VoiceInput } from '@/components/voice-input';

export default function Composer() {
  const [draft, setDraft] = useState('');
  const insert = (text: string) =>
    setDraft(draft => `${draft} ${text}`.trim());

  return (
    <form className="mx-auto max-w-xl rounded-xl border p-2">
      <textarea
        aria-label="Message"
        className="w-full resize-none p-2"
        value={draft}
        onChange={event => setDraft(event.target.value)}
      />
      <div className="flex justify-end">
        <VoiceInput onTranscript={insert} />
      </div>
    </form>
  );
}
```

Add to the current text, as `insert` does here. People go on typing while a recording is transcribed.

## In an AI SDK chat

An existing chat needs the highlighted lines:

```tsx {5,10,11,33}
'use client';

import { useChat } from '@ai-sdk/react';
import { useState } from 'react';
import { VoiceInput } from '@/components/voice-input';

export default function Chat() {
  const [input, setInput] = useState('');
  const { messages, sendMessage } = useChat();
  const insert = (text: string) =>
    setInput(input => `${input} ${text}`.trim());

  return (
    <main>
      {messages.map(message => (
        <p key={message.id}>
          {message.parts.map(part => part.type === 'text' && part.text)}
        </p>
      ))}
      <form
        className="flex"
        onSubmit={event => {
          event.preventDefault();
          void sendMessage({ text: input });
          setInput('');
        }}
      >
        <input
          aria-label="Message"
          value={input}
          onChange={event => setInput(event.target.value)}
        />
        <VoiceInput onTranscript={insert} />
      </form>
    </main>
  );
}
```

Finished code for more chats:

- [Prompt Input of shadcn/ui](../recipes/shadcn-chat.md), its chatbot template, and AI Elements.
- [assistant-ui](../recipes/assistant-ui.md) has a microphone button of its own. One command turns it on.

## What people see

| Step | On the screen | They can |
| --- | --- | --- |
| Asking for the microphone | A spinner | Cancel. If they allow the microphone afterwards, it is released at once |
| Recording | A waveform and the time | Insert, or discard with the button or Escape |
| Three minutes have passed | The recording has ended | Insert or discard it |
| Transcribing | A spinner | Go on typing, or cancel |
| The request failed | "The recording could not be transcribed." | Try again with the same recording, without repeating what they said |
| The microphone was unplugged | "The microphone was disconnected." | Insert what was recorded until then |
| The microphone is blocked | How to allow it | Try again |

Nothing is uploaded before they press the check mark, and nothing is ever submitted for them.

One button leads through every step, so keyboard focus stays where it is. A double click counts as one. Each new state and each problem is announced to screen readers. Escape cancels the recording while the focus is on one of its buttons, where a click leaves it, and a dialog around the text field stays open. Pressed in the text field, the key does not concern the recording. For people who prefer less motion the waveform turns into a level meter that does not scroll.

## In a dialog or a tab

In a dialog that has been closed, nobody would see that the microphone is on. So the recording ends when no part of the component has been visible for a second. The microphone goes off as soon as the browser has delivered the last sound, and the recording is there when people come back.

- **What counts as hidden:** a closed `<dialog>`, `display: none` and `visibility: hidden`. What only covers the component, moves it off the screen or makes it transparent does not count.
- **What loses the recording:** a page that removes the component. The microphone goes off at once then. The dialogs and tabs of shadcn/ui usually remove what they hide. React's `<Activity>` has the same effect, and in development with strict mode so has a `<Suspense>` boundary that shows its fallback.

## Props

| Prop | Meaning |
| --- | --- |
| `onTranscript` | Receives the text of each recording, once. Not called when no speech was heard |
| `transcribe` | Turns a recording into text, in place of the request to `/api/transcribe` |
| `disabled` | Prevents a new recording. One that is running can still be finished |
| `className` | For the element around the buttons. While recording it takes the room that its row has left |

A row with many buttons gets crowded on a phone. [Let it wrap](../recipes/shadcn-chat.md#in-your-prompt-input), and the voice input takes a line of its own while people record.

The limits are constants in the file: `MAX_SECONDS` is three minutes, and `MAX_BYTES` is the 4 MiB that the route accepts. A Vercel function accepts 4.5 MB by default. Three minutes take about 0.7 MB in Chromium and Firefox. WebKit ignores the requested bitrate and needs about 3.8 MB.

## Your own server

Without a `transcribe` prop, the component sends the audio file as the body of a `POST` to `/api/transcribe`, with its format in `Content-Type`, and expects `{ "text": "…" }` back. The [transcription recipe](../recipes/transcribe.md) explains the route and how to use another provider.

With the prop, you make the request:

```tsx
<VoiceInput
  onTranscript={insert}
  transcribe={async ({ blob }, signal) => {
    const form = new FormData();
    form.append('file', blob);
    const response = await fetch('https://api.example.com/speech', {
      method: 'POST',
      body: form,
      signal,
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const { text } = await response.json() as { text: string };
    return text;
  }}
/>
```

The browser decides the format, and the engines do not agree: WebM in Chromium, Ogg in Firefox, MP4 in WebKit. `blob` is a file named to match, such as `recording.webm`, because many speech services read the format from the name. The signal aborts the request when the user cancels.

## The waveform alone

`LiveWaveform` also works with any other recorder you build on `useRecorder`:

```sh
npx shadcn@latest add trigger-xyz/recstead/live-waveform
```

```tsx
'use client';

import { useRecorder } from 'recstead/react';
import { LiveWaveform } from '@/components/live-waveform';

export default function Recorder() {
  const recorder = useRecorder();
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());

  return (
    <div className="flex items-center gap-3">
      <button type="button" onClick={() => void toggle().catch(() => {})}>
        {recording ? 'Stop' : 'Record'}
      </button>
      <LiveWaveform recorder={recorder} className="h-8 w-60 text-red-600" />
    </div>
  );
}
```

It takes the text color, and it reads a [copy of the microphone](../guide/api.md#listen-while-recording), so it cannot change the recording.

To keep or send the audio itself, use the [voice recorder](voice-recorder.md).

## Limits

- People press the check mark when they are done. With one more line it can [end by itself when they stop talking](../recipes/stop-on-silence.md#with-the-voice-input-component).
- The words appear when the recording ends, not while the person speaks. Live captions need a streaming speech service.
- Browsers give a page the microphone only in a [secure context](../problems/no-media-devices.md), usually HTTPS or `localhost`. A frame needs `allow="microphone"`, and a `Permissions-Policy` header [must not forbid it](../problems/permission-errors.md#a-header-forbids-it).
- The checks run in Chromium, Firefox and WebKit with generated audio. [Safari itself and mobile devices are not verified](../guide/testing.md#not-verified).
