---
title: Record and transcribe speech in Next.js
description: Record the microphone in a React component, send it to a Next.js route handler, and get text back from a speech-to-text API.
---

# Record and transcribe speech in Next.js

The browser records, your server adds the API key and forwards the audio, and the text comes back. Both files below are built and run in a real Next.js application on every change, with a stand-in for the API.

To put a microphone button into a chat box, use the finished [voice input component](../components/voice-input.md). This page shows how it works underneath, in a plain component that you can build on. If the recording should not leave the device, or you have no server, [a model in the browser](transcribe-in-browser.md) can write the text.

## The route

The route accepts the three formats browsers record and gives the file a matching name, which OpenAI recommends. Copy it, or add it with `npx shadcn@latest add trigger-xyz/recstead/transcribe-route`.

```ts
// app/api/transcribe/route.ts
const API = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
const MODEL = 'gpt-transcribe';
const MAX_BYTES = 4 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
};

export async function POST(request: Request) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    console.error('Put your key in OPENAI_API_KEY, in .env.local.');
    return refuse(500, 'The server has no API key');
  }
  const type = request.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
  const extension = EXTENSIONS[type];
  if (!extension) return refuse(415, 'Unsupported audio format');
  const length = request.headers.get('content-length');
  if (!length) return refuse(411, 'The request does not say how long it is');
  if (!(Number(length) > 0 && Number(length) <= MAX_BYTES))
    return refuse(413, 'Empty or too large');

  const form = new FormData();
  form.append(
    'file',
    new File([await request.arrayBuffer()], `recording.${extension}`, { type }),
  );
  form.append('model', MODEL);
  try {
    const answer = await fetch(`${API}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: request.signal,
    });
    if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`);
    const { text } = await answer.json() as { text?: unknown };
    if (typeof text !== 'string') throw new Error('The answer has no text');
    return Response.json({ text });
  } catch (error) {
    // When the user cancels, that is no failure, and nobody reads this answer.
    if (!request.signal.aborted) console.error('Transcription failed', error);
    return refuse(502, 'Transcription failed');
  }
}

function refuse(status: number, error: string) {
  return Response.json({ error }, { status });
}
```

Put `OPENAI_API_KEY` in `.env.local`. Never send it to the browser.

::: warning Protect this route
Anyone who can call it spends your API credit. Check who the user is, and limit how often they can call it, before you deploy.
:::

## The component

```tsx
// app/transcriber.tsx
'use client';

import { useState } from 'react';
import type { RecordingResult } from 'recstead';
import { useRecorder } from 'recstead/react';

export function Transcriber() {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const recorder = useRecorder(
    {
      audioBitsPerSecond: 32_000,
      maxActiveMs: 3 * 60_000,
      maxBytes: 4 * 1024 * 1024,
    },
    {
      onEvent: event => {
        if (event.type === 'result') void transcribe(event.result);
      },
    },
  );
  const { result, status } = recorder;
  const recording = status === 'recording';

  async function transcribe({ blob, mimeType }: RecordingResult) {
    setText('');
    setProblem('');
    try {
      const answer = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': mimeType },
        body: blob,
      });
      if (!answer.ok) throw new Error(`The server answered ${answer.status}`);
      setText((await answer.json() as { text: string }).text);
    } catch {
      setProblem('The recording could not be transcribed.');
    }
  }

  const toggle = () => (recording ? recorder.stop() : recorder.start());

  return (
    <div>
      <button onClick={() => void toggle().catch(() => {})}>
        {recording ? 'Stop' : 'Record'}
      </button>
      {recorder.error && <p role="alert">{recorder.error.message}</p>}
      {problem && result && (
        <p role="alert">
          {problem}{' '}
          <button onClick={() => void transcribe(result)}>Try again</button>
        </p>
      )}
      {text && <p>{text}</p>}
    </div>
  );
}
```

Three details matter here:

- **The upload starts from the `result` event**, not from the click on Stop. A recording that ends by itself at the three-minute limit is sent too.
- **The recording survives a failed request.** "Try again" sends the same audio, so nobody has to repeat what they said.
- **The limits match the server.** Vercel functions accept 4.5 MB by default. At 32 kbit/s, three minutes of speech take about 0.7 MB, but a browser may ignore that rate: WebKit 27.2 recorded at about 170 kbit/s when we asked for 32. Three minutes fit in 4 MiB even then. If a recording ever grows past `maxBytes`, it fails with `BUFFER_LIMIT` instead of being sent cut short.

## Other providers and longer recordings

`OPENAI_BASE_URL` points the route at any service that offers the same endpoint. Change `MODEL` to one of its models. For another API, change the request in the route; the component stays as it is.

For longer recordings, raise both limits and upload from the browser straight to storage, then transcribe from there. OpenAI accepts files up to 25 MB.

Next: [handle each failure by its code](../guide/integration.md#handle-failure-by-code), or read about [recording formats](../problems/recording-formats.md).
