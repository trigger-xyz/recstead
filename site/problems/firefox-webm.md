---
title: WebM from Firefox does not play in Chrome
description: Chrome cannot play a WebM recording from Firefox in an ordinary audio element. It stops with "demuxer seek failed". The cause, and three fixes.
---

# WebM from Firefox does not play in Chrome

Someone records in Firefox, and someone else opens the recording in Chrome. They press play, and nothing happens. `audio.error` says:

```text
PipelineStatus::PIPELINE_ERROR_READ: FFmpegDemuxer: demuxer seek failed
```

Chrome cannot go back to the beginning of such a file. When it has to do that depends on how your page loads the recording:

| In your page | In Chrome |
| --- | --- |
| `<audio controls>`, as usual | It does not play |
| `preload="auto"` | It plays once, if people press play soon, within about 15 seconds |
| `preload="none"`, or `play()` right after you have set `src` | It plays once |

Where a sound recording plays, it stops with the same error as soon as someone jumps to another place. This is why it can work in a short test and fail for your users.

Do not rely on `play()` to notice it. Where the recording does not play at all, `play()` resolves nevertheless. Where it has played once, the next `play()` rejects with "The play() request was interrupted by a call to pause()", although nobody has called `pause()`. If the player is not in the page, it never answers. Look at `audio.error` instead.

In WebKit, the engine of Safari, the same recording has a length of zero at first. If your page sets `src` and calls `play()` in one step, the player can end at once and play nothing. That happened in 35 of 36 tries with a recording of 70 seconds, and in 15 of 36 with one of 3 seconds. An ordinary player plays the recording, but the first time it often does not send `ended`.

We saw this with Firefox 159, Chrome 158 and WebKit 27.2, in every WebM recording with sound. That is **every video with sound that Firefox records**, and a sound recording if your code asks for `audio/webm`. Firefox plays its own recordings, so you will not notice it there.

## Why it happens

`MediaRecorder` in Firefox leaves out what other players need to find their way through the file:

- **It writes a length of zero.** A missing length would tell a player to look for it. WebKit believes the zero.
- **It writes no index.** Without one, a player has to search for a place where it can start decoding.
- **It does not mark sound as a starting point.** A decoder can start at any packet of Opus sound, and Chromium and WebKit mark each of them. Firefox marks none. Chrome then finds no place to go back to, and gives up.

Marking the packets, or adding an index, is enough for Chrome to play the recording, as often as people like. We tried each on its own. Mozilla has an [open request for the index](https://bugzilla.mozilla.org/show_bug.cgi?id=1283464).

## Fix 1: let Firefox record Ogg

This works for sound. If you do not ask for a format, Firefox records Ogg, which has none of these problems. In our tests it played in all three engines. Safari plays Ogg [since version 18.4](https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes).

```ts
const recorder = new MediaRecorder(stream); // No mimeType.
```

Take the type from the first chunk, because each browser now gives you a different format. [Formats and uploads](recording-formats.md) explains how to name and send them.

## Fix 2: complete the file

This works for sound and video. `fixWebmDuration` writes the real length over the zero and adds the index. The sound and the picture stay as they are. A length alone, which is what [`fix-webm-duration`](../compare/fix-webm-duration.md) adds, does not help here.

```sh
npm install recstead
```

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(chunks: Blob[]) {
  return fixWebmDuration(new Blob(chunks, { type: chunks[0]?.type ?? '' }));
}
```

Do it before you upload or store the recording, so that everyone who receives it gets the complete file. After this, the recordings of all three engines played twice in each of them, with the right length. That is a [test](../guide/testing.md) which every release has to pass.

You can call it in every browser. It also completes what [Chromium leaves out](no-duration.md), and returns the same object when nothing is missing.

<RecordingTool to="webm" />

## Fix 3: repair stored files on a server

FFmpeg copies the recording into a complete file, without encoding it again:

```sh
ffmpeg -i recording.webm -c copy fixed.webm
```

`fixWebmDuration` does the same [in Node.js](no-duration.md#files-that-you-have-already-stored).

## With Recstead

Recstead records sound, and completes WebM recordings before you get them, unless [your limits](../guide/api.md#results-and-failures) for the size and for the time to finish leave no room for it. You can ask for WebM in every browser:

```ts
import { createRecorder } from 'recstead';

export const recorder = createRecorder({
  mime: { candidates: ['audio/webm;codecs=opus'], fallback: 'browser' },
});
```

See [getting started](../guide/start.md).
