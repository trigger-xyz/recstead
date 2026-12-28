---
layout: home
title: Microphone recording for React and TypeScript
titleTemplate: Recstead
hero:
  name: Recstead
  text: Microphone recording for the web
  tagline: For React, Next.js and TypeScript. You get a complete audio file in its real format, errors you can act on, and the microphone released when you are done.
  actions:
    - theme: brand
      text: Get started
      link: /guide/start
    - theme: alt
      text: GitHub
      link: https://github.com/trigger-xyz/recstead
---

<main class="home-body">

## Voice input for a chat box

<ComponentPicture name="voice-input" alt="A chat box with a microphone button. While someone speaks, a waveform moves and a clock counts. Then the words appear in the text field." />

A microphone button for your text field, installed as source with shadcn. It shows the sound while someone speaks, puts the words where they can still be corrected, and never loses a recording to a failed request. [Try it and see how to use it](./components/voice-input.md).

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
```

The text comes from a [route on your server](./recipes/transcribe.md) or, without a server and an API key, from [a speech model in the browser](./recipes/transcribe-in-browser.md). There is finished code for [shadcn's Prompt Input and chatbot template](./recipes/shadcn-chat.md), and an adapter for [assistant-ui](./recipes/assistant-ui.md).

For voice messages and notes, the [voice recorder](./components/voice-recorder.md) adds pause, playback, and a decision to send or discard. Start from a complete [voice notes app](./recipes/voice-notes.md) if you like.

## A recorder in one component

```sh
npm install recstead
```

```tsx
'use client';

import { useRecorder, useRecordingUrl } from 'recstead/react';

export function VoiceRecorder() {
  const recorder = useRecorder({ maxActiveMs: 60_000 });
  const url = useRecordingUrl(recorder.result);
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());

  return <>
    <button onClick={() => void toggle().catch(() => {})}>
      {recording ? 'Stop' : 'Record'}
    </button>
    {recorder.error && <p role="alert">{recorder.error.message}</p>}
    {url && <audio controls src={url} />}
  </>;
}
```

The core works without React and has no dependencies.

## What goes wrong with MediaRecorder

The browser's own recorder is easy to start. These are the parts that fail later, and what Recstead does about each.

<ul class="handled">
<li><strong>The player shows no length</strong><span>Chromium leaves the length and the index out of a recording it delivers in pieces. Recstead writes both into the file. <a href="./problems/no-duration">Why it happens, and fixes without a library</a></span></li>
<li><strong>It does not play in Chrome</strong><span>Firefox leaves things out of its WebM recordings that Chrome needs. In an ordinary player such a recording does not even start. Recstead repairs it. <a href="./problems/firefox-webm">What Firefox leaves out</a></span></li>
<li><strong>The microphone stays on</strong><span>Stopping the recorder does not stop the microphone. Recstead releases it after stop, discard, failure and unmount, and when permission arrives too late. <a href="./problems/microphone-stays-on">How to release it yourself</a></span></li>
<li><strong>The server refuses the file</strong><span>Chromium, Firefox and WebKit do not record the same format by default, and none records MP3 or WAV. Recstead reports the format you really got. <a href="./problems/recording-formats">Formats by browser engine</a></span></li>
<li><strong>The end is missing</strong><span>The last audio arrives after <code>stop()</code> has returned. With Recstead, <code>await recorder.stop()</code> resolves when the file is complete.</span></li>
<li><strong>Something failed, but what?</strong><span>A refused permission, a missing microphone and an insecure page each have their own <a href="./guide/api#results-and-failures">error code</a>, so you can tell people what to do. <a href="./problems/permission-errors">What each browser error means</a></span></li>
</ul>

## Tested in three browser engines

Every release records in Chromium, Firefox and WebKit, each with its own encoder, then plays, decodes and uploads the result. The checks use generated audio and automation builds of the engines. Physical microphones, Safari itself and mobile devices are [not verified](./guide/testing#not-verified).

</main>
