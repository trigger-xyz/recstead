# API reference

These APIs describe `1.0.0`. Type declarations shipped with the package are the complete type reference. For patterns built on these APIs, read the [integration guide](integration.md).

## Entry points

| Import | Exports |
| --- | --- |
| `recstead` | `createRecorder`, `getCapabilities`, `isRecorderFailure` and core types |
| `recstead/core` | The same core exports |
| `recstead/react` | `useRecorder`, `useRecorderSession`, `useRecordingTime`, `useRecordingUrl` and hook types |
| `recstead/webm` | [`fixWebmDuration`](#fix-a-webm-recording) |
| `recstead/wav` | [`toWav` and `toSamples`](#convert-to-wav-or-samples) |

The core has no React dependency. Importing it or creating a controller does not request permission or create browser resources. Recording requires a secure browser context with `getUserMedia` and `MediaRecorder`; server rendering cannot record audio.

The last two entries work on any recording, also on one made without Recstead. The recorder does not load them.

The package has ES modules, and the same functions as CommonJS for `require()` and Jest, which needs no settings for it. The import paths also work in tools that do not read `exports` in a `package.json`, such as Jest 27 and TypeScript with the `node` resolution. The React entry imports the core entry of its own format, so an application that uses both loads one copy of the core. If one process loads Recstead with `import` and also with `require()`, it has two. They do not disturb each other, and `isRecorderFailure` recognizes the failures of both.

## Create a controller

```ts
import { createRecorder } from 'recstead';

const recorder = createRecorder({
  source: { kind: 'microphone', constraints: { echoCancellation: true } },
  maxBytes: 16 * 1024 * 1024,
  maxActiveMs: 300_000,
});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `source` | `{ kind: 'microphone' }` | Audio constraints for the microphone request, for example [which microphone](integration.md#let-people-choose-a-microphone). External streams are not accepted |
| `mime` | Browser choice | `{ candidates: readonly string[], fallback: 'browser' \| 'error' }` |
| `audioBitsPerSecond` | Browser choice | Requested bitrate, not a guaranteed output rate |
| `maxBytes` | `16 * 1024 * 1024` | Maximum retained Blob payload |
| `maxActiveMs` | `300_000` | Recording-time limit excluding observed pauses |
| `initializationTimeoutMs` | `10_000` | Deadline after acquisition for native initialization and pause/resume transitions |
| `finalizationTimeoutMs` | `10_000` | Deadline after stop or failure for native completion and for preparing the output |

When `maxActiveMs` is reached, Recstead ends the recording. The file can last a few hundredths of a second longer, so leave some room below a limit that your server enforces.

Limits must be positive safe integers. `audioBitsPerSecond` must also be no greater than 4,294,967,295, the native unsigned-long maximum. Timeouts must be between 1,000 and 120,000 milliseconds. These deadlines need the browser event loop to run; they are not guarantees during suspension.

Options passed to `start(options)` override controller defaults for that recording. Nested `source` and `mime` options replace the corresponding defaults. Explicit `undefined` keeps the default. Changing a caller-owned options object cannot reconfigure a recording already in progress.

To request a format:

```ts
const recorder = createRecorder({
  mime: {
    candidates: ['audio/webm;codecs=opus', 'audio/mp4'],
    fallback: 'browser',
  },
});
```

The first candidate reported as supported is selected. When none is, `fallback: 'browser'` lets the browser choose the format, and `fallback: 'error'` rejects `start()` with `UNSUPPORTED_FORMAT` before requesting the microphone. Browser support reports are advisory; actual initialization can still fail.

## Commands

| Method | Outcome |
| --- | --- |
| `start(options?)` | Resolves to `SessionInfo` after the native start event |
| `stop()` | Resolves to the completed result, or `null` when no recording started. Rejects on failure |
| `pause()` | Resolves after pausing. Already paused is a no-op unless another transition is pending |
| `resume()` | Resolves after resuming. Already recording is a no-op unless another transition is pending |
| `cancel()` | Discards output and releases owned resources without waiting for native final events |
| `reset()` | Clears terminal output and errors. Rejects while a recording is active |
| `dispose()` | Releases resources and permanently disables this controller. Repeated disposal is safe |

A no-argument `start()` while starting or recording shares the current session outcome. It does not continue a paused recording; `resume()` does. Supplying options during that session rejects `BUSY`. Starting while stopping or finalizing also rejects `BUSY`.

Repeated `stop()` calls share the outcome and the same result object. Do not depend on promise identity. Stop, cancel and disposal preempt pending pause/resume commands. A cancelled command rejects `CANCELLED`; catch command rejections in application code.

There is no permission timeout. An unanswered permission request can remain pending after logical cancellation. `permissionPending` stays true until the browser request settles. A new microphone start rejects `ACQUISITION_PENDING` during that interval. A late granted stream is released without constructing a recorder.

Cancel and disposal discard output, including any output still being finalized. Neither revokes object URLs created by your application. Commands after disposal reject `DISPOSED`, except repeated `dispose()`.

## Observe state

```ts
const unsubscribe = recorder.subscribe(() => {
  const snapshot = recorder.getSnapshot();
  renderRecordingState(snapshot);
});

const removeEventListener = recorder.onEvent(event => {
  if (event.type === 'result') {
    showReview(event.result);
  }
});

// Release these subscriptions when their consumer goes away.
unsubscribe();
removeEventListener();
```

`getSnapshot()` returns a cached immutable snapshot until state changes. It contains `status`, `sessionId`, `result`, `error`, `permissionPending`, `trackMuted` and timing information.

Check the `status` before you use a `result`, because a failed recording keeps its partial output there too. TypeScript follows the check: after `status === 'ready'` there is a `result`, and after `status === 'failed'` an `error`. The same holds for what the hooks return.

| Status | Meaning |
| --- | --- |
| `idle` | No recording. The initial state, and the state after `cancel()` or `reset()` |
| `acquiring` | The microphone has been requested and the browser has not answered |
| `initializing` | A stream was granted and the native recorder is starting. Bounded by `initializationTimeoutMs` |
| `recording` | The native recorder confirmed that it started or resumed |
| `paused` | The native recorder confirmed a pause |
| `stopping` | The recording is ending, by command, limit, source end or failure. Final data is still arriving. Bounded by `finalizationTimeoutMs` |
| `finalizing` | The native recorder has stopped, or its deadline passed. The microphone is released and the output is being prepared, within the same `finalizationTimeoutMs`. `ready` or `failed` follows |
| `ready` | `result` holds a complete recording |
| `failed` | `error` holds the failure. `result` holds the partial output, if any audio was kept |
| `disposed` | Terminal. Every command except `dispose()` rejects |

`stopping` is not yet a complete result. React may batch transient state updates.

`timing` holds three numbers in milliseconds. `startedAt` and `activeSince` are readings of `performance.now()` in the window that loaded Recstead, not dates. `startedAt` is when the native recorder started. `activeSince` is when the current stretch of recording began; it is `null` while paused and when no recording is running. `activeMs` is the recording time accumulated before that stretch. While `activeSince` is set, the live recording time is `activeMs + (performance.now() - activeSince)`; otherwise it is `activeMs`. `SessionInfo.startedAt` uses the same clock.

| Event `type` | Carries | Sent |
| --- | --- | --- |
| `state` | `snapshot` | After every change to the snapshot. Disposal is the last one, and no event follows it |
| `result` | `result` | Once, when a recording completes, including one that ends at `maxActiveMs` |
| `error` | `error` | Once, when a recording fails. Partial output is in `error.partial`, and no `result` event follows |
| `warning` | `warning` | When a [warning](#results-and-failures) is recorded |

Notifications are not emitted on every audio chunk or timer tick. A refused or cancelled command rejects its own promise and sends no `error` event. Result and error events identify their recording session; a callback must not assume that a historical event is the latest snapshot.

## Listen while recording

`getAnalysisStream()` returns the live microphone as a `MediaStream`, for a level meter, a waveform or speech detection. It returns `null` unless the status is `recording` or `paused`, and also when the track has ended or the browser cannot copy it. It never asks for permission.

```ts
const stream = recorder.getAnalysisStream();
if (stream) {
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(stream).connect(analyser);
  await context.resume(); // WebKit starts a context suspended when no click created it.
}
```

- The stream holds a copy of the recorded track. Muting, stopping or removing that copy never changes the recording.
- Every call during a recording returns the same stream, so any number of meters share one copy. If you stopped its track or changed what the stream holds, the next call returns a new stream.
- Recstead stops the copy together with the microphone. Clones you make of it are yours to stop: one that you forget keeps the microphone on.
- A pause does not silence it. The microphone stays on while a recording is paused.

The [integration guide](integration.md#show-that-the-microphone-hears-something) has a complete level meter.

## Results and failures

A successful result includes:

| Field | Meaning |
| --- | --- |
| `sessionId` | Controller-local recording identifier |
| `blob`, `bytes` | The audio as a `File`, and its size. The file is named after its format, such as `recording.webm` |
| `receivedBytes` | Bytes the native recorder delivered, including rejected overflow data |
| `mimeType` | The format of the output. Empty when the browser did not report one |
| `extension` | The usual file extension for `mimeType`, without a dot: `webm`, `ogg` or `m4a`. A replacement for `MediaRecorder` can also give `mp3`, `wav`, `aac` or `flac`. `bin` for any other format |
| `mimeSource` | Where `mimeType` was read: `chunk` for the audio data, `recorder` for the native recorder, `unknown` for neither |
| `recorderMimeType` | Cached native recorder MIME type |
| `completion` | `complete`, or `partial` for output kept from a recording that failed |
| `reason` | Why the recording ended |
| `activeMs`, `wallMs` | Observed recording time and elapsed time including pauses |
| `warnings` | Bounded interruption and MIME observations |

| `reason` | The recording ended because | `completion` |
| --- | --- | --- |
| `user` | `stop()` was called while it was running | `complete` |
| `duration-limit` | `maxActiveMs` was reached | `complete` |
| `recorder-stopped` | The browser stopped the recorder on its own, without an error | `complete` |
| `source-ended` | The microphone track ended: the device is gone, the user took back the permission, or another script stopped the track | `partial` |
| `byte-limit` | A chunk would have exceeded `maxBytes` | `partial` |
| `recorder-error` | The native recorder reported an error, did not confirm a pause or resume in time, or delivered conflicting formats | `partial` |
| `finalization-timeout` | The native recorder did not finish within `finalizationTimeoutMs` | `partial` |

What ended the recording first is the reason. If the microphone has gone, or the browser has stopped the recorder, just before the time limit or your call of `stop()`, `pause()` or `resume()`, the result says so. A microphone that goes after `stop()` is no failure. An error of the recorder, a last chunk that exceeds `maxBytes`, and a recorder that does not finish in time still are.

TypeScript has a type for each `completion`. A recording from `stop()`, from a `result` event or in a `ready` snapshot is a `CompleteRecording`. `stop()` can also resolve with `null`, if there is none. If a recording fails after some sound was kept, the `failed` snapshot and `error.partial` hold a `PartialRecording`. Without any sound they hold nothing. Both types are a `RecordingResult`. If a function that sends recordings away takes a `CompleteRecording`, no code can hand it half of one by mistake.

The types share no reason: `reason` is `user`, `duration-limit` or `recorder-stopped` in a `CompleteRecording`, and `source-ended`, `byte-limit`, `recorder-error` or `finalization-timeout` in a `PartialRecording`.

| Warning | Observed |
| --- | --- |
| `track-muted`, `track-unmuted` | The microphone track reported a mute or an unmute |
| `track-disabled` | The track's `enabled` flag was off, so silence was being recorded |
| `page-hidden` | The page was hidden while the session was active |
| `mime-unknown` | Neither the chunks nor the recorder reported a MIME type |
| `mime-disagreement` | The chunks and the recorder reported incompatible MIME types. The result uses the chunk type |

A result keeps one warning per code, the most recent. `atActiveMs` is the recording time at which it was observed.

A browser that delivers WebM in chunks cannot go back to write the length and an index into the start of the file. A player then shows no length, seeks slowly or not at all, and in one case [does not play the recording](https://trigger-xyz.github.io/recstead/problems/firefox-webm). Recstead finds both in the encoded audio and adds them to a complete WebM recording. The audio is not changed or re-encoded.

This makes `bytes` larger than `receivedBytes`: by about 70 for a short recording, and by 27 more for every two seconds. What is added counts against `maxBytes`. If there is no room for it, the index is left out first, then the length.

Every other result is exactly what the browser delivered: Ogg and MP4, partial recordings, and a WebM recording that could not be read back within `finalizationTimeoutMs` or has a layout Recstead does not know.

Timing measures event observations, not decoded audio duration. Results retain actual MIME evidence. Empty metadata remains unknown; Recstead does not invent a format. Conflicting chunk formats reject `MIME_MISMATCH`.

A failure rejects `stop()` with a `RecorderFailure`. Use `isRecorderFailure(error)` before inspecting its `code`, `phase`, `sessionId` or optional `partial`. The same partial result appears in the snapshot for an application that wants to offer recovery. Partial output may not decode.

| Code | `phase` | Raised when |
| --- | --- | --- |
| `UNSUPPORTED_ENVIRONMENT` | `capability` | There is no browser, `getUserMedia` or `MediaRecorder` |
| `INSECURE_CONTEXT` | `capability` | The page is not a secure context |
| `UNSUPPORTED_FORMAT` | `capability`, `initialize` | No `mime` candidate is supported and `fallback` is `'error'`, or the native recorder refused the format |
| `PERMISSION_DENIED` | `acquire` | The user or a browser policy refused the microphone |
| `DEVICE_NOT_FOUND` | `acquire` | No microphone matches the request |
| `DEVICE_UNAVAILABLE` | `acquire` | The microphone could not be opened |
| `CONSTRAINTS_UNSATISFIED` | `acquire` | `source.constraints` cannot be met |
| `INVALID_SOURCE` | `initialize` | The granted stream is not exactly one live audio track |
| `INITIALIZATION_TIMEOUT` | `initialize` | The native recorder did not start within `initializationTimeoutMs` |
| `SOURCE_ENDED` | `record` | The microphone track ended during the session |
| `BUFFER_LIMIT` | `record` | The output would exceed `maxBytes` |
| `MIME_MISMATCH` | `record` | Chunks arrived in incompatible formats |
| `RECORDING_FAILED` | `acquire`, `initialize`, `record`, `finalize` | Any other native failure, including a pause or resume that was not confirmed in time |
| `EMPTY_OUTPUT` | `finalize` | The recorder finished without audio data |
| `FINALIZATION_TIMEOUT` | `finalize` | The native recorder did not finish within `finalizationTimeoutMs` |
| `BUSY` | `command` | `start(options)` during a session, `start()`, `pause()` or `resume()` while stopping, or `reset()` during a session |
| `INVALID_STATE` | `command` | `pause()` or `resume()` before a recording has started |
| `INVALID_OPTIONS` | `command` | An option is malformed or out of range |
| `CANCELLED` | `command` | The session a command belonged to was cancelled, stopped or disposed |
| `ACQUISITION_PENDING` | `command` | `start()` while an earlier permission request is still unanswered |
| `DISPOSED` | `command` | Any command after disposal, except `dispose()` |
| `NOT_READY` | `command` | A hook action was called while its component is not mounted |

A minor version may add codes. A list of messages that is `Partial`, with a fallback, still compiles then:

```ts
import type { RecorderErrorCode, RecorderFailure } from 'recstead';

const MESSAGES: Partial<Record<RecorderErrorCode, string>> = {
  PERMISSION_DENIED: 'Allow the microphone for this site, then try again.',
  DEVICE_NOT_FOUND: 'Connect a microphone, then try again.',
};

export const describe = (error: RecorderFailure) => MESSAGES[error.code] ?? error.message;
```

| `phase` | The failure happened |
| --- | --- |
| `capability` | Before the microphone was requested, while checking the environment and the formats |
| `acquire` | While requesting the microphone |
| `initialize` | After the microphone was granted, while starting the native recorder |
| `record` | During the recording |
| `finalize` | After the recording ended, while collecting and preparing its output |
| `command` | In the command itself, which was refused or cancelled. The snapshot holds no `error` for it |

The first fatal failure remains the primary error. Later cleanup or finalization failures do not turn it into success or replace its cause. Native causes are retained locally; do not serialize them into telemetry without reviewing their contents.

The byte cap rejects an overflowing chunk in full and keeps only the preceding contiguous output. The final chunk has to fit too. This bounds library-retained payload, not native encoder memory or recordings held by the application. Zero-byte output fails with `EMPTY_OUTPUT`.

## React hooks

```ts
const view = useRecorder(options, { onEvent });
const sharedView = useRecorderSession(existingController, { onEvent });
const elapsedMs = useRecordingTime(view);
const url = useRecordingUrl(view.result);
```

Both recorder hooks return the snapshot plus stable `start`, `stop`, `pause`, `resume`, `cancel`, `reset` and `getAnalysisStream` functions.

`useRecorder` owns a controller for the mounted component. It creates a fresh controller when React StrictMode replays effect setup and cleanup. Cleanup disposes that generation. Retained actions invoked after unmount reject `NOT_READY`, and `getAnalysisStream` returns `null`. The latest committed options apply to the next recording; they do not change a running session.

React also runs that cleanup when it hides the component with `<Activity mode="hidden">`, so hiding it ends the recording. To keep recording in a hidden part of the page, create the controller outside that part and use `useRecorderSession`.

`useRecorderSession` observes a controller supplied by the application. Unmounting only detaches the hook; it does not stop or dispose the controller, and retained functions keep working on it. The application owns that controller's lifetime. This hook does not add support for externally supplied media streams.

`useRecordingTime(view, stepMs)` returns the recording time so far in milliseconds, without the pauses, rounded down to `stepMs`. The default step is 100, and a step below 1 throws a `RangeError`. The component that calls it renders again when the value changes, and only while recording, so call it in the component that shows the clock. A step of 1000 gives a clock in whole seconds that renders once a second. The hook reads the clock of its own window, so the recorder must come from the same window.

`useRecordingUrl(result)` creates an object URL in an effect. It returns `null` before setup and when no result exists. Replacement and unmount revoke only URLs created by that hook. Keep the result itself if it must survive component cleanup.

The React entry preserves its `'use client'` directive. In frameworks with server components, use these hooks inside a client component. Do not pass live controllers or media streams across a server boundary.

## Capabilities

`getCapabilities(mimeTypes?)` reports what the environment offers. It is not permission approval or proof that recording will succeed.

| Field | Meaning |
| --- | --- |
| `environment` | `browser`, or `server` when there is no `window` |
| `secureContext` | Whether the page is a secure context. `null` when that cannot be read, as on a server |
| `mediaRecorder`, `microphone` | Whether `MediaRecorder` and `getUserMedia` exist |
| `mimeSupport` | Support for the MIME types you passed |

`mimeSupport` has one entry for each type you passed: `true` or `false` as the browser reports it, and `null` when there is no `MediaRecorder` to ask or the query failed. A type you did not pass has no entry.

## Fix a WebM recording

`fixWebmDuration(recording, milliseconds?)` adds the missing length and index to a recording that was made elsewhere. Recstead [does the same](#results-and-failures) for its own recordings.

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(chunks: Blob[]) {
  return fixWebmDuration(new Blob(chunks, { type: chunks[0]?.type ?? '' }));
}
```

- It finds the length in the recording, so you do not have to measure it. The exception is a video without sound that can end on a still picture. Browsers store no new picture while nothing moves, so the recording does not say how long the last one was there. Pass how many milliseconds you recorded. The number counts only without sound, and only if it is at least a second longer than what the recording shows. It does not count if there are several pictures and the last one comes within the first five seconds, because Firefox would then [start 15 seconds late](https://trigger-xyz.github.io/recstead/compare/fix-webm-duration#why-firefox-starts-late).
- It takes sound and video, as Chromium, Firefox and WebKit record them. That includes H.264 from Chrome, whose recordings are Matroska, WebM's parent format, and sound that is not compressed. No frame is changed or re-encoded.
- It also corrects the length of one millisecond that Chromium can leave in a file [after `requestData()`](https://trigger-xyz.github.io/recstead/problems/no-duration#why-it-happens).
- The length can be up to 60 milliseconds shorter than the sound. If it says even a little more than Firefox can find out from the frames, a short recording starts 15 seconds late there.
- It reads the recording in pieces of 256 KB, so the size does not matter: Chrome cannot load a recording above 2 GB as a whole. The index covers the first two days.
- It also repairs recordings that the packages `fix-webm-duration` and `@fix-webm-duration/fix` [have made unplayable in WebKit](https://trigger-xyz.github.io/recstead/compare/fix-webm-duration). A recording that has been given its length, and no index, gets the index.
- A `File` comes back as a `File` with the same name, a `Blob` as a `Blob`. One of another implementation, such as the package `node-fetch` has, is loaded as a whole first and comes back as one of the browser or of Node.js.
- You get the same object back if nothing is missing, and for any file that is not built the way these browsers build one: another format, for example, or the output of most other software.
- A recording that breaks off, such as `error.partial.blob`, keeps its sound and picture and gets the length of its complete part. A file that had an index before it was cut comes back as it is.
- It rejects only if the recording cannot be read. With `.catch(() => recording)` behind the call, your code goes on with the recording as it was.
- It also works in Node.js, for files you have already stored. There, `openAsBlob()` from `node:fs` opens a file without loading all of it. Node.js 18 has no global `File`, so to return one the function needs the `FormData` that comes with the built-in `fetch`.

## Convert to WAV or samples

Browsers record compressed sound. Some speech software takes only uncompressed sound.

```ts
import { toSamples, toWav } from 'recstead/wav';

export const forService = (recording: Blob) => toWav(recording, 16_000);
export const forModel = (recording: Blob) => toSamples(recording, 16_000);
```

| Function | Resolves to |
| --- | --- |
| `toWav(recording, sampleRate)` | A WAV `File` with 16-bit samples in one channel, named after the recording. The rate must be a whole number |
| `toSamples(recording, sampleRate)` | A `Float32Array` with samples between -1 and 1 in one channel |

- Both take any sound that the browser can decode, including the sound of a video. Several channels are mixed into one.
- The rate has no default, because it depends on who reads the result. Most speech software wants 16,000 samples a second. Every browser supports at least 8,000 to 96,000.
- They reject with the browser's own error if it cannot decode the recording or does not support the rate. A recording without any sound counts as one that cannot be decoded. WebKit makes one if you stop it within about 30 milliseconds.
- They need a page. A worker and Node.js do not have the browser's decoder.
- The whole result is in memory. At 16,000 samples a second, a minute takes 1.9 MB as WAV and 3.8 MB as samples.

Many services take what the browser records, which is smaller. [Record WAV in the browser](https://trigger-xyz.github.io/recstead/recipes/wav) says which ones do not.

## Versioning and support

From 1.0.0 Recstead follows semantic versioning. The contract is the exports, the type declarations, the defaults and the documented outcome of each command.

A major version is required to:

- Remove or rename an export, an import path, a command, an option, a status, or a field of a result, snapshot, event or failure.
- Change a default limit or timeout, or when a command resolves or rejects.
- Refuse an option value that was valid.
- Remove a React major version from the peer range.

A minor version may add an export, an optional option or a field. It may also add values to four open lists: error codes, stop reasons, warning codes and event types. Write a default branch when you switch on those. Every other list of values is closed, including the statuses and the failure phases: adding a value there needs a major version.

A minor version may stop supporting a Node.js release line that has reached its end of life.

A deprecated API keeps working until the next major version. Fixes are released for the latest version only.

| Requirement | Declared | Checked on every release |
| --- | --- | --- |
| Node.js, for server rendering, tests and tools | 18 or newer | Loading and server rendering on 18.0.0. Everything on current 22.x, 24.x and 26.x releases |
| React, for `recstead/react` | `^18.0.0 \|\| ^19.0.0` | 18.0.0, 18.3.1, 19.0.0 and 19.3.1 |
| TypeScript, for the declarations | Not declared | 4.5.5 with `node` resolution, 5.0.4 with `node`, `bundler` and `nodenext`, and 7.0.2 with the last two |
| JavaScript syntax of the files | ES2019 | Every file, for tools that do not translate packages, such as webpack 4 |
| Browser engines | Not declared | The engines in [testing and limits](testing.md) |
