---
title: Record WAV in the browser
description: MediaRecorder does not record WAV. Convert a recording to a 16 kHz mono WAV file, or to samples for a speech model, in the browser and with or without a library.
---

# Record WAV in the browser

No browser engine we tested records WAV. A Blob with the type `audio/wav` is still WebM, Ogg or MP4 inside. But a browser can decode what it has recorded, so your page can convert the finished recording without a server.

## Check that you need it

A WAV file with 16,000 samples a second takes 256 kbit/s, about twice what Chromium and Firefox record by default. Many services take the recording as it is. Their own pages said this on December 22, 2026:

| Service | WebM from Chromium | Ogg from Firefox | MP4 from WebKit |
| --- | --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text) | Yes | Yes | Yes |
| [Amazon Transcribe](https://docs.aws.amazon.com/transcribe/latest/dg/how-input.html), files | Yes | Yes | Yes |
| [Google Cloud, API version 2](https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v2/projects.locations.recognizers) | Yes | Yes | Yes |
| [Google Cloud, API version 1](https://docs.cloud.google.com/speech-to-text/docs/encoding) | Yes | Yes | No |
| [Azure, fast transcription](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/fast-transcription-create) | Yes | Yes | Not listed |
| [Azure, REST for short audio](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-speech-to-text-short) | No | Yes | No |
| [Azure, SDK for JavaScript](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-use-codec-compressed-audio-input-streams) | No | No | No |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp), command line | No | No | No |

Where the answer is no, send WAV. You can also build whisper.cpp with FFmpeg, and it reads the others too.

A speech model that runs in the page takes [samples](#samples-for-a-model-in-the-page) instead of a file.

## Convert a recording

```sh
npm install recstead
```

```ts
import { toWav } from 'recstead/wav';

export async function send(recording: Blob) {
  const wav = await toWav(recording, 16_000);
  const response = await fetch('/api/speech', {
    method: 'POST',
    headers: { 'Content-Type': wav.type },
    body: wav,
  });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
}
```

You get a `File` with 16-bit samples in one channel, at the rate you ask for. Azure and whisper.cpp want 16,000 samples a second. `recording` can be any sound that the browser can play: from Recstead, from your own `MediaRecorder`, or from a file input.

<RecordingTool to="wav" />

With the recorder, the whole component is:

```tsx
'use client';

import { useState } from 'react';
import { useRecorder } from 'recstead/react';
import { toWav } from 'recstead/wav';

/** Records, and gives each recording as WAV to `onRecorded`. */
export function WavRecorder({ onRecorded }: {
  onRecorded: (wav: File) => void;
}) {
  const [failed, setFailed] = useState(false);
  const recorder = useRecorder({}, {
    onEvent: event => {
      if (event.type !== 'result') return;
      toWav(event.result.blob, 16_000).then(onRecorded, () => {
        setFailed(true);
      });
    },
  });
  const recording = recorder.status === 'recording';
  const toggle = () => {
    setFailed(false);
    return recording ? recorder.stop() : recorder.start();
  };

  return <>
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
      {recording ? 'Stop' : 'Record'}
    </button>
    {failed && <p role="alert">This recording cannot be converted.</p>}
    {recorder.error && <p role="alert">{recorder.error.message}</p>}
  </>;
}
```

It goes by the `result` event and not by the click on Stop, because a recording can also end by itself, such as after five minutes. `onRecorded` gets each recording once, and it is WAV already, so send it as it is. Keep it until it has arrived, so that you can send it again.

## Samples for a model in the page

Models that run in the browser take the samples themselves, as a `Float32Array`:

```ts
import { toSamples } from 'recstead/wav';

export const forModel = (recording: Blob) => toSamples(recording, 16_000);
```

If the model runs in a worker, call this in the page and send the result over. A worker does not have the browser's decoder.

## Without a library

`OfflineAudioContext` decodes the recording and changes its rate. The rest is a header of 44 bytes, followed by the samples:

```ts
async function toWav(recording: Blob, sampleRate: number) {
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await context.decodeAudioData(await recording.arrayBuffer());
  // WebKit finds nothing in a recording of a few hundredths of a second.
  if (!audio.length) throw new Error('The recording holds no sound.');
  const samples = audio.getChannelData(0);
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) =>
    [...value].forEach((letter, index) =>
      view.setUint8(at + index, letter.charCodeAt(0)));

  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // Size of this section.
  view.setUint16(20, 1, true); // Uncompressed.
  view.setUint16(22, 1, true); // One channel.
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Bytes per second.
  view.setUint16(32, 2, true); // Bytes per sample.
  view.setUint16(34, 16, true); // Bits per sample.
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const level = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + index * 2, level * 0x7fff, true);
  });

  return new Blob([view], { type: 'audio/wav' });
}
```

This reads the first channel only, which is all there is in most microphone recordings. `toWav` from `recstead/wav` mixes all channels.

## Size and time

At 16,000 samples a second, a minute of WAV takes 1.9 MB. Vercel functions accept 4.5 MB, so there a WAV of more than two minutes and 20 seconds needs an upload straight to storage.

Converting a recording of 70 seconds took 0.1 seconds in Chromium 159 and WebKit 27.2, and 0.3 seconds in Firefox 159.

This is for a finished recording. To recognize speech while someone is still talking, a service needs the sound as it comes: [`getAnalysisStream()`](../guide/api.md#listen-while-recording) gives you the live microphone for that.
