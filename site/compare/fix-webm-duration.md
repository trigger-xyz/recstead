---
title: fix-webm-duration breaks playback in WebKit, Safari's engine
description: Most of our recordings no longer played in WebKit after a repair with fix-webm-duration, and above 2 GB it repaired nothing. The cause, a short fix, and a function that also repairs the broken files.
---

# fix-webm-duration breaks playback in WebKit

You record with `MediaRecorder`, add the missing length with `fix-webm-duration`, and the result plays in Chrome. In WebKit, the engine of Safari, the player gives up with an error, and `decodeAudioData` rejects with an `EncodingError`. The same recording plays there if you leave it as the browser made it.

This happens to recordings that are longer than a few seconds and were made in chunks, with `recorder.start(1000)` for example, or in Firefox. Without chunks Chrome writes a complete file, and the package leaves it alone. In our tests it was 7 of 9 recordings of 4.3 seconds. The other two consist of a single piece, and still played.

There are four more limits:

- **Above 2 GB it repairs nothing.** In Chrome and Firefox you get the recording back as it was, without an error.
- **Below that it needs a lot of memory.** In Chrome it takes five times the size of the recording: 5 GB for 1 GB.
- **It leaves Chromium's one millisecond as it is.** If you call `requestData()` during a recording that began with `start()` without a number, Chromium's file can say that it lasts [one millisecond](../problems/no-duration.md#why-it-happens). The package replaces only a length that is missing or zero.
- **Firefox can start a short recording 15 seconds late**, if you measured a little too much. [More about this](#why-firefox-starts-late) is below.

`@fix-webm-duration/fix`, by the same author, does all of this too. We measured the latest versions of both, 1.0.6 and 1.0.1, between December 23 and 27, 2026: in Chrome 158 and 159, Firefox 159, and Playwright's builds of WebKit 18.2, 18.5, 26.0 and 27.2. We have not tested Safari itself. The author of radio-room, a chat for internet radio, met the fault there: ["Safari rejects that file"](https://github.com/albatrocity/radio-room/blob/e65bc5e39ab29466585cc2ce78846ebc8cd745b5/packages/voicemail-inbox/src/repairWebm.ts#L1-L10), with the same cause.

## Why it happens

A WebM recording is a row of *clusters*, each with up to a few seconds. When the browser begins one, it does not know yet how long it will get, so it marks the size as unknown. The package replaces that mark in the first cluster with a number, and the number reaches to the end of the file. All the other clusters now lie inside the first one, where the format has no place for them. Chrome and Firefox play the file nevertheless. WebKit does not. When we put this one mark back, every recording played again. [An open pull request](https://github.com/yusitnikov/fix-webm-duration/pull/30) for the package does that, but there is no release with it.

The limit has another cause. The package loads the whole recording into memory, and makes the repaired one from there in one piece. Above 2 GB Chrome refuses to load it, and Firefox to make the new one. The package catches the error and returns what it was given. [Its author calls this a known limitation](https://github.com/yusitnikov/fix-webm-duration/issues/25). The authors of Screenity, a screen recorder, [measured the same need for memory](https://github.com/alyssaxuu/screenity/blob/6eea82338e18cae108c76a4d3ffc821a3cc130ac/src/pages/Editor/utils/fixWebmDurationHeader.js#L1-L9) when their editor crashed with long recordings.

A video with 8 Mbit/s has 2 GB after 36 minutes, and one with 25 Mbit/s after 11.

### Why Firefox starts late

The package writes the time that you measured. That is often a little more than the recording holds, because a recorder needs some time to start. Firefox adds up on its own how much it has, and sees that something is missing. It then waits for 15 seconds, although nothing more can come, and plays.

This happens to recordings of two to five seconds that a page plays from a `blob:` address, as most previews do, when somebody presses Play some time after the player has loaded. One millisecond too much is enough. A player with `preload="auto"` starts at once.

## Fix 1: give the package only the start

The length belongs into the first few hundred bytes of the file. So it is enough to repair the part in front of the first cluster, and to put the rest behind it as it was:

```ts
import { fixWebmDuration } from '@fix-webm-duration/fix';

export async function fixLongRecording(
  recording: Blob,
  milliseconds: number,
) {
  const { type } = recording;
  const start = await recording.slice(0, 65_536).arrayBuffer();
  const bytes = new DataView(start);
  for (let at = 0; at <= start.byteLength - 8; at++) {
    // A cluster, followed by the mark for an unknown size.
    if (bytes.getUint32(at) !== 0x1f43b675) continue;
    if (bytes.getUint32(at + 4) !== 0x01ffffff) continue;
    const head = await fixWebmDuration(
      recording.slice(0, at, type),
      milliseconds,
      { logger: false },
    );
    return new Blob([head, recording.slice(at)], { type });
  }
  return recording; // Not made in chunks, or not WebM.
}
```

Take the newer package for this, `@fix-webm-duration/fix`. The older one also writes a size for the file as a whole, and that would end in front of the sound.

This takes a few milliseconds, even for a recording of 2.2 GB, and WebKit plays the result. We tried that with small recordings: from a `blob:` address, Playwright's WebKit opens nothing above about 100 MB, repaired or not. The last two limits from above stay. There is still no index, so it can take long to jump to another place, and Firefox may not do it at all. And [recordings from Firefox](../problems/firefox-webm.md) still do not play in Chrome.

## Fix 2: change the import

```sh
npm install recstead
```

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(chunks: Blob[]) {
  const type = chunks[0]?.type ?? '';
  return fixWebmDuration(new Blob(chunks, { type }));
}
```

This function is part of Recstead, the library that this site is about. It has no dependencies and adds about 3 KB to your page.

If your call passes the duration, that can stay. Three other things have to change, and only TypeScript tells you: the function is a named export, it always returns a promise and takes no callback, and it has no options, because it logs nothing.

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(recording: Blob, upload: (repaired: Blob) => void) {
  // Before: fixWebmDuration(recording, 4_300, upload, { logger: false });
  upload(await fixWebmDuration(recording, 4_300));
}
```

If the browser cannot read the recording, the promise rejects. The package gives you the recording back as it was. `.catch(() => recording)` behind the call does the same.

The function does more than the package:

- It reads the recording in pieces of 256 KB, so any size works, and with little memory.
- It finds the length in the recording, so a pause cannot make it wrong, and Firefox does not wait. Your own measurement counts only for a video without sound, because that can end on a still picture, and browsers store no new one while nothing moves. It has to be at least a second longer. If there are several pictures, the last one also has to come after five seconds or more, or Firefox would start late. There it is up to you to leave out the pauses.
- It corrects that one millisecond of Chromium.
- It adds an index, which players need [to jump to another place quickly](../problems/no-duration.md#fix-4-write-the-length-into-the-file).
- It makes [recordings from Firefox play in Chrome](../problems/firefox-webm.md), because of that index.
- It also takes Matroska, which is what Chrome records with H.264.

## Repair the files that are already broken

`fixWebmDuration` from `recstead/webm` recognizes what the package has done to a file. It puts the marks back, corrects the length and adds the index. Files that somebody has repaired with fix 1, or by hand, get the index too. In our tests all of them then played in Chromium, Chrome, Firefox and WebKit. Try it with one of yours:

<RecordingTool to="webm" />

This does the same with a stored file, in Node.js 22.12 or newer:

```ts
import { openAsBlob } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { fixWebmDuration } from 'recstead/webm';

/** Writes the repaired recording into a new file, if anything was wrong. */
export async function repairFile(path: string, target: string) {
  const recording = await openAsBlob(path);
  const repaired = await fixWebmDuration(recording);
  // The same object: nothing was wrong with this one.
  if (repaired === recording) return false;
  const { mode } = await stat(path);
  // "wx" fails if there is a file already.
  await writeFile(target, repaired.stream(), { flag: 'wx', mode });
  return true;
}
```

Play some of the results before you replace the old files.

## Compared

Nine recordings, three from each engine, and longer ones of 1 to 2.2 GB. Three more are from Chromium, after `start()` without a number and a `requestData()`. WebKit is Playwright's build of version 27.2:

| | `fix-webm-duration` 1.0.6 | Fix 1 | `webm-duration-fix` 1.0.4 | `recstead/webm` 1.0.0 |
| --- | --- | --- | --- | --- |
| Right length in Chrome | 9 of 9 | 9 of 9 | 8 of 9 | 9 of 9 |
| The same after `start()` and `requestData()` | 0 of 3 | 0 of 3 | 2 of 3 | 3 of 3 |
| Seeks and plays twice in Chrome | 7 of 9 | 7 of 9 | 8 of 9 | 9 of 9 |
| The same in Firefox | 8 of 9 | 8 of 9 | 9 of 9 | 9 of 9 |
| The same in WebKit | 2 of 9 | 9 of 9 | 9 of 9 | 9 of 9 |
| Ends with an error in WebKit | 7 of 9 | 0 of 9 | 0 of 9 | 0 of 9 |
| Starts at once in Firefox | 4 of 9 | 4 of 9 | 8 of 9 | 9 of 9 |
| Repairs up to, in Chrome and Firefox | 2 GB | Any size | Any size | Any size |
| Repairs up to, in WebKit | 100 MB | Any size | 100 MB | Any size |
| More memory for 1.9 GB in Chrome | 9.5 GB | Too little to measure | 0.2 GB | 0.2 GB |
| Who measures the length | You | You | It does | It does |
| Index | No | No | Yes | Yes |

- **2 GB** is 2,048 MB. In Chrome 159 and Firefox 159 the package repaired a recording of 2,043 MB, and gave one of 2,050 MB back as it was.
- **Any size** means that 2.2 GB worked, and that nothing in the code depends on the size. We read the length and the structure of the large files, and played only the start.
- **100 MB in WebKit** is what Playwright's build allows. Safari itself may allow more.
- `webm-duration-fix` is another package. It reads the recording in pieces too. Its latest version is from April 2022, and it found no length for a canvas from Chromium.
- [Mediabunny](https://mediabunny.dev/) is a whole toolkit for media files, and writes the recording anew. All nine recordings then played in every browser. It adds about 100 KB to your page for this, and above 2 GB you have to let it write to a file and not to memory. Take it if you also cut recordings or turn them into MP4.

[The script](https://github.com/trigger-xyz/recstead/blob/main/scripts/compare-webm.mjs) behind this table installs the packages from npm and prints what it finds. Run it with `npm run compare:webm`.
