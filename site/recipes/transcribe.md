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

  try {
    const recording = await readRecording(request);
    if (!recording) return refuse(413, 'Empty or too large');
    const form = new FormData();
    form.append(
      'file',
      new File(recording, `recording.${extension}`, { type }),
    );
    form.append('model', MODEL);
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

async function readRecording(request: Request) {
  // Refuse before reading: a browser that is still sending does not listen.
  if (Number(request.headers.get('content-length')) > MAX_BYTES) return null;
  // Count as well, because a proxy may drop the Content-Length.
  const reader = request.body?.getReader();
  const parts: BlobPart[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return size > 0 ? parts : null;
}

function refuse(status: number, error: string) {
  return Response.json({ error }, { status });
}
```

Put `OPENAI_API_KEY` in `.env.local`. Never send it to the browser.

When the user cancels, the request to the API ends too. On Vercel you have to [turn that on](https://vercel.com/docs/functions/functions-api-reference#cancel-requests) for the route.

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
  const [upload, setUpload] = useState<'none' | 'sending' | 'failed'>('none');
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
    setUpload('sending');
    try {
      const answer = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': mimeType },
        body: blob,
      });
      if (!answer.ok) throw new Error(`The server answered ${answer.status}`);
      setText((await answer.json() as { text: string }).text);
      setUpload('none');
    } catch {
      setUpload('failed');
    }
  }

  const toggle = () => (recording ? recorder.stop() : recorder.start());

  return (
    <div>
      <button
        disabled={upload === 'sending'}
        onClick={() => void toggle().catch(() => {})}
      >
        {recording ? 'Stop' : 'Record'}
      </button>
      {recorder.error && <p role="alert">{recorder.error.message}</p>}
      {upload === 'sending' && <p role="status">Writing it down…</p>}
      {upload === 'failed' && result && (
        <p role="alert">
          The recording could not be transcribed.{' '}
          <button onClick={() => void transcribe(result)}>Try again</button>
        </p>
      )}
      {text && <p>{text}</p>}
    </div>
  );
}
```

Four details matter here:

- **The upload starts from the `result` event**, not from the click on Stop. A recording that ends by itself at the three-minute limit is sent too.
- **The recording survives a failed request.** "Try again" sends the same audio, so nobody has to repeat what they said.
- **One recording at a time.** The button waits for the answer. Otherwise a slow answer to the first recording could replace the text of the second.
- **The limits match the server.** Vercel functions accept 4.5 MB by default. At 32 kbit/s, three minutes of speech take about 0.7 MB, but a browser may ignore that rate: WebKit 27.2 recorded at about 170 kbit/s when we asked for 32. Three minutes fit in 4 MiB even then. If a recording ever grows past `maxBytes`, it fails with `BUFFER_LIMIT` instead of being sent cut short.

## With the AI SDK

If your app uses the [AI SDK](https://ai-sdk.dev), its `transcribe` function can do the work. This command adds the same route on top of it:

```sh
npx shadcn@latest add trigger-xyz/recstead/transcribe-route-ai-sdk
```

It needs `ai` in version 7.0.128 or newer: `npm install ai@latest`. Earlier ones label recordings from Safari as WAV, or take silence for a failure.

The recording goes through Vercel's AI Gateway. On Vercel the route needs no key, only [credit for the gateway](https://vercel.com/docs/ai-gateway/pricing). Elsewhere, put a key of the gateway in `AI_GATEWAY_API_KEY`, in `.env.local`. To change the model, change `MODEL` at the top of the file. The new one has to take [recorded audio](https://vercel.com/docs/ai-gateway/modalities/speech-to-text), as WebM, Ogg and MP4. Not all of them do.

To go to a provider directly, install its package and take the model from there. This one is `@ai-sdk/openai`, and reads `OPENAI_API_KEY`:

```ts
import { openai } from '@ai-sdk/openai';

const MODEL = openai.transcription('gpt-transcribe');
```

The AI SDK recognizes the format from the audio itself, so this route takes every recording as it is. [Protect it](#the-route) like the other one.

## Other providers and longer recordings

`OPENAI_BASE_URL` points the route at any service that offers the same endpoint. Change `MODEL` to one of its models. For another API, change the request in the route; the component stays as it is.

For longer recordings, raise both limits and upload from the browser straight to storage, then transcribe from there. OpenAI accepts files up to 25 MB.

Next: [handle each failure by its code](../guide/integration.md#handle-failure-by-code), or read about [recording formats](../problems/recording-formats.md).
