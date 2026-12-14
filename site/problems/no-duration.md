---
title: MediaRecorder audio has no duration in Chrome
description: Why audio.duration is Infinity for a recording made with MediaRecorder, and four ways to fix it.
---

# MediaRecorder audio has no duration in Chrome

You record with `MediaRecorder`, play the result, and `audio.duration` is `Infinity`. The player shows no total time, and its seek bar does not work until the recording has played to the end.

The audio is fine. The length is missing from the file's header.

## Why it happens

A WebM file states its length near the start. If you ask `MediaRecorder` for chunks, with `recorder.start(1000)` for example, the browser hands over the start of the file before it knows how long the recording will be. It cannot go back to fill the length in.

This is what each engine did when we measured it, with Chromium 159, Firefox 159 and WebKit 27.2:

| Engine | Format | `start()` | `start(1000)` |
| --- | --- | --- | --- |
| Chromium | WebM, the default | Correct | `Infinity` |
| Chromium | MP4, on request | Correct | Correct |
| Firefox | Ogg, the default | Correct | Correct |
| Firefox | WebM, on request | `Infinity` | `Infinity` |
| WebKit | MP4, the default | Correct | Correct |

## Fix 1: do not ask for chunks

If you only need the file at the end, call `start()` without an argument. Chromium then writes the length itself.

```ts
const recorder = new MediaRecorder(stream);
const chunks: Blob[] = [];
recorder.ondataavailable = event => chunks.push(event.data);
recorder.onstop = () => {
  const recording = new Blob(chunks, { type: chunks[0]?.type });
  player.src = URL.createObjectURL(recording);
};
recorder.start(); // Not start(1000).
```

You give up two things: you cannot limit the size while recording, and if the recorder fails you have nothing to recover.

## Fix 2: make the player find the length

When you seek far past the end, Chromium reads the whole file and learns its length. Then go back to the start.

```ts
function findDuration(audio: HTMLAudioElement) {
  audio.addEventListener('loadedmetadata', () => {
    if (audio.duration !== Infinity) return;
    audio.addEventListener('durationchange', function found() {
      if (audio.duration === Infinity) return;
      audio.removeEventListener('durationchange', found);
      audio.currentTime = 0;
    });
    audio.currentTime = Number.MAX_SAFE_INTEGER;
  });
}
```

Call it before you set `audio.src`.

This repairs one player, not the file. Anyone who downloads the recording, or plays it from your server, has the same problem. It also does not work in Firefox 159, which ignores the seek and learns the length of a WebM recording only after playing it once. Let Firefox record Ogg, its default, and you will not need it.

## Fix 3: record MP4

Chromium can record MP4, which does not have this problem. Ask first, because not every version and platform supports it:

```ts
const mimeType = MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : undefined;
const recorder = new MediaRecorder(stream, { mimeType });
```

## Fix 4: write the length into the file

This is the only fix that also helps everyone who receives the file. It means editing the WebM header after the recording ends. You can do it with a library that edits the header, or on a server with `ffmpeg -i in.webm -c copy out.webm`, which copies the audio into a new file without encoding it again.

Recstead does this for you when a recording completes. It reads the length from the encoded audio and changes nothing else:

```ts
import { createRecorder } from 'recstead';

const recorder = createRecorder();

export const start = () => recorder.start();

export async function finish() {
  const result = await recorder.stop();
  return result?.blob; // Plays with its real length, also after an upload.
}
```

See [getting started](../guide/start.md), or record something in the [demo](../demo.md) and look at the player.
