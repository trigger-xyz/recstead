---
title: MediaRecorder duration is Infinity, and how to fix it
description: A recording made with MediaRecorder shows no length and does not seek. Why that is, and four fixes, with and without a library.
---

# MediaRecorder duration is Infinity, and how to fix it

You record with `MediaRecorder`, play the result, and `audio.duration` is `Infinity`. The player shows no total time, and its seek bar does not work until the recording has played to the end. Video has the same problem.

The recording itself is fine. Two things are missing from the start of the file: its length, and the index that a player needs to jump to another place.

## The quick fix

```sh
npm install recstead
```

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(chunks: Blob[]) {
  return fixWebmDuration(new Blob(chunks, { type: chunks[0]?.type ?? '' }));
}
```

This adds both to the file, for sound and video. [How it works](#fix-4-write-the-length-into-the-file) is below, after three fixes that need no library.

<RecordingTool to="webm" />

## Why it happens

A WebM file states its length near the start. If you ask `MediaRecorder` for chunks, with `recorder.start(1000)` for example, the browser hands over the start of the file before it knows how long the recording will be. It cannot go back to fill the length in.

This is the length that Chrome 158 showed for recordings from Chromium 159, Firefox 159 and WebKit 27.2:

| Engine | Format | `start()` | `start(1000)` |
| --- | --- | --- | --- |
| Chromium | WebM, the default | Correct | `Infinity` |
| Chromium | MP4, on request | Correct | Correct |
| Firefox | Ogg, the default for sound | Correct | Correct |
| Firefox | WebM, the default for video | `Infinity` | `Infinity` |
| WebKit | MP4, the default | Correct | Correct |
| WebKit | WebM, on request | `Infinity` | `Infinity` |

Other players find the length on their own once they have loaded the whole file. The same recording can therefore look right in one browser and wrong in another. WebM from Firefox has [more problems than its length](firefox-webm.md).

## Fix 1: do not ask for chunks

If you only need the file at the end, call `start()` without an argument. Chromium then writes a complete file.

```ts
const recorder = new MediaRecorder(stream);
const chunks: Blob[] = [];
recorder.ondataavailable = event => chunks.push(event.data);
recorder.onstop = () => {
  const recording = new Blob(chunks, { type: chunks[0]?.type ?? '' });
  player.src = URL.createObjectURL(recording);
};
recorder.start(); // Not start(1000).
```

You give up two things. You cannot limit the size while recording, and if the page closes or crashes, everything is lost, because your code has not received anything yet. It also does not help with WebM from Firefox or WebKit.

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

This repairs one player, not the file. Anyone who downloads the recording, or plays it from your server, has the same problem. It also does not work in Firefox 159, which ignores the seek and learns the length of a WebM recording only after playing it once.

## Fix 3: record MP4

Chromium can record MP4, which states its length. Ask first, because not every version and platform supports it. With an empty type the browser chooses:

```ts
const mp4 = MediaRecorder.isTypeSupported('audio/mp4');
const recorder = new MediaRecorder(stream, {
  mimeType: mp4 ? 'audio/mp4' : '',
});
```

Chrome puts Opus sound into its MP4, not the usual AAC, so try the result wherever it has to play. In our tests Firefox 159 and WebKit 27.2 played it, but Firefox showed a length of less than a tenth of a second.

## Fix 4: write the length into the file

This fix also helps everyone who receives the file. `fixWebmDuration` takes the finished recording and returns it with its length and an index at the start:

- It finds the length in the recording. You do not have to measure the time, and a pause cannot make it wrong.
- It takes what Chromium, Firefox and WebKit record as WebM, sound and video. That includes H.264 from Chrome, which is stored as Matroska. No frame is changed or encoded again.
- A video without sound counts up to the start of its last frame, because the browser does not write how long that one lasts.
- It returns the same object when nothing is missing, or when it does not know the layout, so you can call it on every recording.
- It reads the recording in pieces, so a video of several gigabytes needs little memory.
- It has no dependencies, and adds less than 3 KB to your page once minified and compressed.

The index is what makes seeking fast. We served a recording of 70 seconds at 100 KB per second and jumped to its 60th second:

| Player | As recorded | After `fixWebmDuration` |
| --- | --- | --- |
| Chromium 159 | 9.8 s, after loading 1,010 KB | 0.5 s, after loading 100 KB |
| Firefox 159 | Not possible. It took the recording for 2.2 seconds long until more had arrived | 10.2 s |
| WebKit 27.2 | 9.9 s, and no length | 10.0 s |

### Files that you have already stored

The same function works in Node.js 22.12 or newer. `openAsBlob` reads a file piece by piece, so a long recording does not have to fit in memory:

```ts
import { openAsBlob } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { fixWebmDuration } from 'recstead/webm';

const recording = await openAsBlob('recording.webm');
const fixed = await fixWebmDuration(recording);
if (fixed !== recording) await writeFile('fixed.webm', fixed.stream());
```

FFmpeg does it too. This copies the sound and the picture into a new file without encoding them again:

```sh
ffmpeg -i recording.webm -c copy fixed.webm
```

### Coming from another package

If you use `fix-webm-duration`, the function has the same name. Remove the duration from the call: this one reads it from the recording. It is worth the change, because [that package breaks playback in WebKit](../compare/fix-webm-duration.md) and does nothing above 2 GB.

We ran both packages below on [nine recordings](https://github.com/trigger-xyz/recstead/tree/main/tests/fixtures/recordings) and played the results in Google Chrome 158 and WebKit 27.2, on December 23, 2026. There are three from each engine: sound, video with sound, and a canvas.

| Package | Right length in Chrome | Seeks and plays twice in Chrome | The same in WebKit |
| --- | --- | --- | --- |
| None | 0 of 9 | 7 of 9 | 9 of 9 |
| `fix-webm-duration` 1.0.6 | 9 of 9, as long as you measured it well | 7 of 9 | 2 of 9 |
| `webm-duration-fix` 1.0.4 | 8 of 9 | 8 of 9 | 9 of 9 |
| `recstead/webm` 1.0.0 | 9 of 9 | 9 of 9 | 9 of 9 |

In Chrome, recordings with sound from Firefox [need the index](firefox-webm.md) to play. `webm-duration-fix` left one of the two unplayable, and wrote a length of zero for a canvas from Chromium.

## With Recstead

If you record with Recstead, this is already done:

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
