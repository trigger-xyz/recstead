---
title: MediaRecorder formats, and why your MP3 is not an MP3
description: Which audio formats Chromium, Firefox and WebKit record, how to ask for one, and how to name the file so a server or transcription API accepts it.
---

# MediaRecorder formats, and why your MP3 is not an MP3

A server or a transcription API rejects your recording, although the file is named `recording.mp3` or `recording.wav`. The usual cause is that the file is not MP3 or WAV. No engine we tested records either one.

## What each engine records

Measured with Chromium 159, Firefox 159 and WebKit 27.2:

| Engine | Default | WebM | MP4 | Ogg |
| --- | --- | --- | --- | --- |
| Chromium | `audio/webm;codecs=opus` | Yes | Yes | No |
| Firefox | `audio/ogg; codecs=opus` | Yes | No | Yes |
| WebKit | `audio/mp4; codecs=mp4a.40.2` | Yes | Yes | No |

Older versions differ, and so can platforms, so ask the browser:

```ts
const supported = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
  .filter(type => MediaRecorder.isTypeSupported(type));
```

## Changing the type converts nothing

This is the common mistake:

```ts
const recording = new Blob(chunks, { type: 'audio/mp3' }); // Still WebM inside.
```

A Blob's `type` is a label. The bytes are whatever the recorder wrote, and a server that reads them will notice.

Read the real type from the first chunk. Do not read `recorder.mimeType` after the recorder has stopped, because it is empty in Firefox by then.

```ts
const recording = new Blob(chunks, { type: chunks[0]?.type });
```

## Name the file after its type

Many servers decide by the file's extension, and OpenAI recommends sending one that matches the audio. Derive it from the recorded type, without the codec part:

```ts
const extensions: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

function recordingFile(recording: Blob) {
  const type = recording.type.split(';')[0]?.trim() ?? '';
  const extension = extensions[type];
  if (!extension) throw new Error(`Unexpected recording format: ${recording.type || 'unknown'}`);
  return new File([recording], `recording.${extension}`, { type });
}
```

OpenAI's API accepts all three formats, so no conversion is needed there. The [transcription recipe](../recipes/transcribe.md) has a complete Next.js route.

## If you need one format everywhere

WebM with Opus is the one format that all three engines could record when asked:

```ts
const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
```

This throws `NotSupportedError` where the browser cannot do it, so check `isTypeSupported` first. Firefox's WebM, and Chromium's when recorded in chunks, [has no duration](no-duration.md) until you repair it.

If you need MP3 or WAV, convert on your server:

```sh
ffmpeg -i recording.webm recording.mp3
```

## With Recstead

The result carries the type the browser recorded, read from the audio chunks. It is empty if the browser reported none, never a guess. You can ask for a format and decide what happens where it is missing:

```ts
import { createRecorder } from 'recstead';

export const recorder = createRecorder({
  mime: { candidates: ['audio/webm;codecs=opus'], fallback: 'error' },
});
// start() rejects with UNSUPPORTED_FORMAT where the browser cannot record WebM.
```

See the [API reference](../guide/api.md) for the options and the [demo](../demo.md) for your own browser's format.
