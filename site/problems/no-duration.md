---
title: MediaRecorder duration is Infinity, and how to fix it
description: A recording made with MediaRecorder shows no length, or 0.001 seconds, and does not seek. Why that is, and four fixes, with and without a library.
---

<!-- The heading of the first version, which other pages may link to. -->
<div id="mediarecorder-audio-has-no-duration-in-chrome"></div>

# MediaRecorder duration is Infinity, and how to fix it

You record with `MediaRecorder`, play the result, and `audio.duration` is `Infinity`. If your code calls `start()` without a number and then `requestData()`, Chromium can also make it `0.001`. The player shows no total time, and its seek bar does not work until the recording has played to the end. Video has the same problem.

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

`recorder.requestData()` has the same effect, and it is harder to recognise. After a `start()` without chunks, Chromium fills in one millisecond to keep the place, and wants to correct it at the end. A `requestData()` during the recording hands that start over. Chrome and Firefox then take the recording for 0.001 seconds long, and nobody can jump beyond that. Chrome may show more after a moment, above all for a video, but still too little.

This is the length that Chrome 159 showed for recordings from Chromium 159, Firefox 159 and WebKit 27.2. The last column is a `start()` without chunks and a call of `requestData()`:

| Engine | Format | `start()` | `start(1000)` | `requestData()` |
| --- | --- | --- | --- | --- |
| Chromium | WebM, the default | Correct | `Infinity` | 0.001 seconds |
| Chromium | MP4, on request | Correct | Correct | Correct |
| Firefox | Ogg, the default for sound | Correct | Correct | Correct |
| Firefox | WebM, the default for video | `Infinity` | `Infinity` | `Infinity` |
| WebKit | MP4, the default | Correct | Correct | Correct |
| WebKit | WebM, on request | `Infinity` | `Infinity` | `Infinity` |

Other players find the length on their own once they have loaded the whole file. The same recording can therefore look right in one browser and wrong in another. WebM from Firefox has [more problems than its length](firefox-webm.md).

## Fix 1: do not ask for chunks

If you only need the file at the end, call `start()` without an argument, and never `requestData()`. Chromium then writes a complete file.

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

This repairs one player, not the file. Anyone who downloads the recording, or plays it from your server, has the same problem. It also does not work in Firefox 159, which ignores the seek and learns the length of a WebM recording only after playing it once. And it does not help against 0.001 seconds: a player that believes in them cannot be sent beyond.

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

- It finds the length in the recording. You do not have to measure the time, and a pause cannot make it wrong. It also corrects the 0.001 seconds that Chromium can leave there.
- It takes what Chromium, Firefox and WebKit record as WebM, sound and video. That includes H.264 from Chrome, which is stored as Matroska, and sound that is not compressed. No frame is changed or encoded again.
- A video without sound counts up to the start of its last picture. Browsers store no new one while nothing moves, so a recording that ends on a still picture gets too short a length. If yours can do that, measure the time without its pauses and pass it: `fixWebmDuration(recording, milliseconds)`. It counts if it is at least a second longer. If there are several pictures, the last one also has to come after five seconds or more: in a shorter video, Firefox would [start 15 seconds late](../compare/fix-webm-duration.md#why-firefox-starts-late). Chrome and Firefox then show your time, although they still stop playing after the last picture that was stored. WebKit goes by the pictures alone.
- The length can be up to 60 milliseconds shorter than the sound. If a file says even a little more than Firefox can find out from its frames, a short recording starts late there, too.
- It returns the same object when nothing is missing, or when it does not know the layout, so you can call it on every recording.
- It reads the recording in pieces, so a video of several gigabytes needs little memory.
- It has no dependencies, and adds about 3 KB to your page once minified and compressed.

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

If you use `fix-webm-duration`, [change the import, and use the promise](../compare/fix-webm-duration.md#fix-2-change-the-import) instead of a callback. The duration can stay in the call. It is worth the change: 7 of our 9 recordings [no longer played in WebKit](../compare/fix-webm-duration.md) after that package, and above 2 GB it repaired nothing.

We ran both packages below on [twelve recordings](https://github.com/trigger-xyz/recstead/tree/main/tests/fixtures/recordings) and played the results in Google Chrome 159 and WebKit 27.2, on December 24, 2026. Nine were made with `start(1000)`, three in each engine: sound, video with sound, and a canvas. The other three are from Chromium, after `start()` without a number, with `requestData()` just before `stop()`.

| Package | Right length in Chrome | The same after `start()` and `requestData()` | Seeks and plays twice in Chrome | The same in WebKit |
| --- | --- | --- | --- | --- |
| None | 0 of 9 | 0 of 3 | 7 of 9 | 9 of 9 |
| `fix-webm-duration` 1.0.6 | 9 of 9, as long as you measured it well | 0 of 3 | 7 of 9 | 2 of 9 |
| `webm-duration-fix` 1.0.4 | 8 of 9 | 2 of 3 | 8 of 9 | 9 of 9 |
| `recstead/webm` 1.0.0 | 9 of 9 | 3 of 3 | 9 of 9 | 9 of 9 |

In Chrome, recordings with sound from Firefox [need the index](firefox-webm.md) to play. `webm-duration-fix` left one of the two unplayable, and found no length for a canvas from Chromium.

## With Recstead

If you record with Recstead, this is already done, unless [your limits](../guide/api.md#results-and-failures) for the size and for the time to finish leave no room for it.

```ts
import { createRecorder } from 'recstead';

const recorder = createRecorder();

export const start = () => recorder.start();

export async function finish() {
  const result = await recorder.stop();
  return result?.blob;
}
```

See [getting started](../guide/start.md), or record something in the [demo](../demo.md) and look at the player.
