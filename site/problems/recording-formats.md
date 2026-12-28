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
| WebKit | `audio/mp4; codecs=mp4a.40.2` | Yes. In Safari [since 18.4](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/) | Yes | No |

Older versions differ, and so can platforms, so ask the browser:

```ts
const supported = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
  .filter(type => MediaRecorder.isTypeSupported(type));
```

Firefox records video as WebM, also when you do not ask for it.

## Which browser plays it

We played recordings from each engine in Chrome 158, Firefox 159 and WebKit 27.2, twice, with an ordinary `<audio controls>`:

| Recording | Chrome | Firefox | WebKit |
| --- | --- | --- | --- |
| WebM from Chromium | Yes | Yes | Yes |
| Ogg from Firefox | Yes | Yes | Yes. In Safari [since 18.4](https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes) |
| MP4 from WebKit | Yes | Yes | Yes |
| MP4 from Chrome | Yes | Yes, but shows a wrong length | Yes |
| WebM from Firefox | [No](firefox-webm.md) | Yes | [Not reliably](firefox-webm.md) |

WebM that was recorded in chunks also [shows no length](no-duration.md) in some players. Both problems go away when you complete the file.

## Changing the type converts nothing

This is the common mistake:

```ts
// Still not MP3 inside.
const recording = new Blob(chunks, { type: 'audio/mp3' });
```

A Blob's `type` is a label. The bytes are whatever the recorder wrote, and a server that reads them will notice.

Read the real type from the first chunk. Do not read `recorder.mimeType` after the recorder has stopped, because it is empty in Firefox by then.

```ts
const recording = new Blob(chunks, { type: chunks[0]?.type ?? '' });
```

## Name the file after its type

Many servers decide by the file's extension, and OpenAI recommends sending one that matches the audio. Derive it from the recorded type, without the codec part:

```ts
const extensions: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
};

function recordingFile(recording: Blob) {
  const type = recording.type.split(';')[0]?.trim() ?? '';
  const extension = extensions[type];
  if (!extension) throw new Error(`Unexpected format: ${recording.type}`);
  return new File([recording], `recording.${extension}`, { type });
}
```

OpenAI's API accepts all three formats, so no conversion is needed there. The [transcription recipe](../recipes/transcribe.md) has a complete Next.js route.

## If you need one format everywhere

WebM with Opus is the one format that all three engines could record when asked:

```ts
const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
```

This throws `NotSupportedError` where the browser cannot do it, so check `isTypeSupported` first. Then complete the finished recording, or it will not play well outside the browser that made it:

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(chunks: Blob[]) {
  return fixWebmDuration(new Blob(chunks, { type: chunks[0]?.type ?? '' }));
}
```

If you need WAV, your page can [convert the recording](../recipes/wav.md) itself. For MP3, convert it on your server:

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
