# Testing and limits

Every check behind a Recstead release is automated. This page lists what those checks cover for `1.0.0`, how to run them, and what they do not cover.

## Tested engines

The example applications run against the packed tarball, installed into a separate project with no source aliases. Each engine records through its own `MediaRecorder`, and the tests decode the output.

| Engine | Version | Host | Recorded format | Audio source |
| --- | --- | --- | --- | --- |
| Chromium | 159.0 | macOS, Linux | `audio/webm;codecs=opus` | Engine test device |
| Google Chrome | 158.0 or newer | macOS, Linux | `audio/webm;codecs=opus` | Engine test device |
| Firefox | 159.0 | Linux | `audio/ogg; codecs=opus` | Engine test device |
| WebKit | 27.2 | macOS | `audio/mp4; codecs=mp4a.40.2` | Generated tone |

Google Chrome is the released browser, in the version that GitHub's machines carry when a release is checked. The others are the builds shipped with Playwright 1.65.1. Chrome, Chromium and Firefox generate their own microphone input. The WebKit build has no capture device, so the tests supply a Web Audio tone when the application asks for the microphone; WebKit's recorder still encodes it.

The WebKit build for Linux has no `MediaRecorder`. On Linux the WebKit run checks two things: both applications report `UNSUPPORTED_ENVIRONMENT` and never request capture, and their layouts fit a narrow viewport.

In December 2026 we also ran the workflows once in three older builds of WebKit: 26.0, 18.5 and 18.2, which was two years old by then. Recording, pausing, playing, converting, sending and saving worked in all three, with three exceptions. WebKit 18.2 records no WebM. In a private window it keeps an empty entry after a failed save, and the notes example cannot read its notes until you clear them. WebKit 18.5 does not play a video from Chromium a second time, nor one that ffmpeg or mkvmerge has repaired. No release repeats this run.

Played a second time, a WebM recording sometimes ends again at once in WebKit, or hangs at the start. It happened about 5 times in 100, and as often with the bytes that WebKit's own recorder had delivered. The next press on Play starts it over, so the tests press again. The MP4 recordings that WebKit makes by default did not do that in 100 tries.

## What the checks cover

Browser workflows, in every engine above:

- Record, pause, resume and stop, then decode the result. Final-only output and output in several chunks.
- Play a paused recording and one longer than 30 seconds from their Blob URLs. The player's duration is within 100 ms of the decoded audio, it seeks to half a second before the end, plays to the end, and plays again. Ogg and MP4 recordings are byte for byte what the browser delivered; WebM gains its length and an index in front of the same frames. The same player check runs on WebM requested by the application, which every engine can record.
- Complete nine small WebM files with `fixWebmDuration`: sound, video with sound, and a canvas, each recorded in Chromium, Firefox and WebKit. Every engine shows the right length for all nine, seeks near the end, plays to the end and plays again. So does each with three files from Chromium that say they last a millisecond, because the application had called `requestData()`, with four that `fix-webm-duration` and `@fix-webm-duration/fix` had made unplayable for WebKit, and with two from Firefox that had been given their length and no index. Google Chrome does the same with one of its own H.264 recordings. A video without sound also takes a longer length that the application measured, and a recording of a single packet, which Firefox makes if somebody stops at once, plays twice.
- Record in the engine itself with a call of `requestData()` in between, and complete that.
- Press Play some time after completed recordings were loaded, among them short ones. Each starts at once. Firefox waits 15 seconds if a file says that it lasts longer than its frames do.
- Complete a video of 2.1 GB, more than Chrome can load as a whole. Its pictures are random bytes, so this checks the length and the size of the index, and not the playback.
- Convert the sound of those files, an Ogg file from Firefox, an MP4 file from WebKit and a recording made in the engine itself with `toWav`. The WAV file has the requested rate, and the length and pitch of the recording. A file in which the engine finds no sound is refused.
- Send a voice message over HTTP, including a lost response, a rejected upload, a stopped request and a send still pending when its composer closes. Retries reuse the same bytes without another microphone request, and the server's copy matches the recording byte for byte.
- Save, reload, replay, download and delete voice notes in IndexedDB, including a failed save and unavailable storage. Stored notes and downloads match the recording byte for byte.
- Discard, close or navigate while the permission request is pending, then grant it. The late stream is released and nothing is recorded.
- A denied request, followed by a successful retry.
- Upload a recording in a form. Its file name and type match the recorded format, also on a page whose `File` was replaced, as `cordova-plugin-file` does.
- A recorder error during capture. The partial output cannot be sent or saved as complete.
- A level meter that listens to `getAnalysisStream()`. The application then stops the copy it was given, and the recording still holds everything said afterwards. Firefox starts no Web Audio on a machine without a sound output, such as GitHub's. There the test checks the copy and not the meter.
- Twelve consecutive sessions in each application, ending with no live track, no active recorder and no retained object URL.

Two checks run in fewer engines. Forcing IndexedDB closed needs the Chromium DevTools protocol, so that workflow runs in Chromium and Chrome only. The generated-tone encoder page needs Web Audio too; without it, Firefox's other workflows cover its encoder. The container described below has a silent output, so there Firefox runs everything but the first.

Core and hooks, in Node.js with controllable browser substitutes:

- WebM tests on the recordings above, on one from Chromium that is cut at every byte, on 2,500 that are damaged at random, and on constructed files: other layouts, timestamp scales, packet lengths, uncompressed sound, pictures with transparency and a ten-minute recording. Finished files stay as they are, and only their start is read. A separate reader checks the length and every entry of the index, that no frame has changed, and that a second pass finds nothing to do. A stored file is completed from disk.
- WAV tests on the file header, the sample rate, the limits of the samples, and the mixing of channels.
- Deterministic tests for delayed acquisition, cancellation, native event order, limits, timeouts and MIME evidence.
- A lifecycle model test. It runs 400 seeded random sequences of commands, permission outcomes, native events and timer advances. After every step it checks that only the active session holds a live track, listeners or timers, that every command settles with the right outcome, that `result.reason` names what ended the recording, that an earlier session or a late permission answer cannot change the current state, that the output holds exactly the audio delivered, and that active time matches the clock. Hosted CI runs 20,000 more sequences with new seeds on every run.
- React tests for StrictMode, Suspense, layout effects and URL ownership, on React 18.0.0, 18.3.1, 19.0.0 and 19.3.1.
- A snapshot of the public exports, declarations and package entry points, so an API change cannot happen by accident.

Package consumers, from the same tarball:

- The documentation itself: every TypeScript block compiles, every value in a public list is defined in the API reference, and every version it names is the current one. The site's pages about recording problems are compared with the engines they describe, also in their tables.
- A core-only project with no React and no browser globals, loaded with `import` and with `require()`.
- The hooks, rendered on a server by React 18.0.0 on Node.js 18.0.0, with `import` and with `require()`.
- A type-only project compiled by TypeScript 4.5.5, 5.0.4 and 7.0.2, with each way to resolve modules that they know. With `nodenext`, as an ES module and as CommonJS.
- Three projects as they already exist, with React 18.2.0 and Jest 27.5.1, which does not read `exports`, with Jest 30.5.2, and with React 19.3.1 and Vitest 5.1.2. Components record there, among them the one from the [transcription recipe](https://trigger-xyz.github.io/recstead/recipes/transcribe), and the test from the [page about testing](https://trigger-xyz.github.io/recstead/recipes/testing) passes.
- A Next.js 16.4.6 application with React 19.3.1: production build, server render, hydration without errors, a recording through the hooks, and release of the microphone when the route changes. It also builds the React example from the README and the [transcription recipe](https://trigger-xyz.github.io/recstead/recipes/transcribe) as written, and records with both. A local stand-in answers for the transcription API.

Components, which shadcn copies into a project and the package does not contain:

- [Voice input](https://trigger-xyz.github.io/recstead/components/voice-input) in Chromium, Firefox and WebKit, in the chat box on its page. The transcript joins what was typed while it was on its way. A failed request and a broken answer are repeated with the same bytes. Cancelling works in every step, and nothing arrives afterwards. Silence, the limits of length and size, and a refused, muted or disconnected microphone each show what the page says. Escape leaves a dialog around the chat box open. If the dialog closes in another way, or a style makes the component invisible, the recording ends after a second and is there when it shows up again. What is only laid out in another way goes on. Two chat boxes on one page do not disturb each other, and a key that is held down counts as one press. Every step fits a screen 320 pixels wide and narrower rows, and no button covers another. The script simulates what the microphone reports.
- [Voice recorder](https://trigger-xyz.github.io/recstead/components/voice-recorder) in the same engines: recording, pausing, listening and sending with the keyboard alone, sending while it still records, a failed request that is repeated with the same bytes, discarding in every step, both limits, and what the page says about the microphone. Each button keeps its place when a recording ends by itself: on one row, on two, from right to left, and with a text too long for the button. A double click counts as one, and so does a key that is held down. If the dialog around it closes, or a style makes it invisible, recording and playing end after a second, also in a pause, and the recording is kept. A recorder on a page that was left starts afresh when the page is shown again.
- [Stop on silence](https://trigger-xyz.github.io/recstead/recipes/stop-on-silence) with a tone in place of a voice: pauses, a quiet voice, one that the browser turns down, a click, and a noise that fades. What its page says about real speech was measured once, and no check repeats it.
- [Speech to text in the browser](https://trigger-xyz.github.io/recstead/recipes/transcribe-in-browser) in the same engines, with its worker and a stand-in for the model: the download, its progress and its failure, cancelling, and the samples that reach the model. Tests in Node.js have the rules of the worker: the language, silence, where a long recording is cut, and what goes after five minutes. What its page says about speed and mistakes was measured once.
- [The adapter for assistant-ui](https://trigger-xyz.github.io/recstead/recipes/assistant-ui) in Node.js: every way in which a recording can end, what assistant-ui learns of it, and what happens when the user opens another thread or deletes this one.
- [The composable for Vue](https://trigger-xyz.github.io/recstead/recipes/vue) in the same engines: it records, says what went wrong, waits for the permission, and turns the microphone off with its component, also inside `<KeepAlive>`.
- Both components and an example of `useSilence()`, compiled with the types of React 18 and rendered on a server by React 18.2.0 without a warning. The strict React Compiler, which must not find anything to complain about, also takes the list of the voice notes app, the recorder from the README and the transcription recipe. Five examples from the README, the guide and the recipes compile with TypeScript 4.5.5. This belongs to `check:consumers`, so a release waits for it.
- Both components in jsdom, with the stand-ins from [the page about testing](https://trigger-xyz.github.io/recstead/recipes/testing): they record, hand over the text or the recording, and turn the microphone off when they leave.
- The files for Playwright from the same page, in each engine. Only the address of the server is changed, and on macOS Firefox gets a home folder of its own, as the page advises. They pass with a plain recorder and fail with one that leaves the microphone on.
- The code that the site offers in place of [other libraries](https://trigger-xyz.github.io/recstead/compare/react-audio-recorders), run as it stands on the pages: the same states, errors and callbacks as the library, and a microphone that goes off when the component leaves.
- The first React example, in each engine: it says that the browser still waits for an answer after a cancel, and starts nothing before that or before the last recording is finished.
- The example for [choosing a microphone](integration.md#let-people-choose-a-microphone) in Chromium and Firefox, with their test microphones: it lists them, records from the chosen one, and says when that one is gone.
- The transcription route with every recorded format, and with each request it must refuse. The one for the AI SDK has to keep the same limits.
- The installation, as the pages describe it: the current shadcn creates a Next.js application and adds the components, the code on their pages is pasted unchanged, and the result is built and used in Chromium. A local stand-in answers for the speech service. The speech model in the browser is the real one, and has to write down a recorded sentence that Chromium plays as its microphone. The current assistant-ui records with the adapter in its own chat box, in several threads, also while the next one is still loading. shadcn's own [chatbot template](https://trigger-xyz.github.io/recstead/recipes/shadcn-chat) gets the change from its page, with the route for the AI SDK, and takes a recording on a wide screen and on a narrow one. The [voice notes app](https://trigger-xyz.github.io/recstead/recipes/voice-notes) is installed and built from its folder. It has to refuse everybody without the password, keep a note through a reload and a refusal of the speech service, and play it. If two tabs turn the same note into words, no answer may erase the words of another. The components also compile on the other three libraries that shadcn can build on. This runs weekly and after a change, in a workflow of its own. It needs other people's servers, so no release waits for it.

Hosted CI runs on every push to `main`, on pull requests and once a week. It packs the tarball once. The browser workflows on Linux in all three engines and Chrome, and on macOS in Chromium, Chrome and WebKit, the package consumers, and a load on Node.js 18.0.0, the oldest supported version, all install that file. The Node.js checks run on Linux with Node.js 22, 24 and 26, and on macOS and Windows with Node.js 24. A last job accepts the run only when every engine has passed with the same tarball and skipped nothing beyond the checks named above.

A release runs those same jobs and publishes the tarball they checked. It then compares the file that npm serves with that tarball, verifies its provenance and repeats the browser workflows on the version installed from npm, before `latest` moves to it.

## Not verified

No check uses a physical microphone, answers a real permission prompt or observes an operating-system capture indicator. Treat the following as untested:

- Hardware behavior: device disconnection, device switching, sample-rate changes and operating-system audio interruptions.
- Browser permission UI, including a prompt left unanswered. The tests delay and reject the request in script instead.
- Safari itself, Edge, and Firefox as Mozilla ships it. Firefox and WebKit above are automation builds.
- Mobile browsers: backgrounding, screen lock, calls and other interruptions.
- Whether a third-party service accepts a recorded container or codec.

Recstead fails with a typed error when the environment lacks the APIs it needs. It makes no promise beyond the engines in the table.

See for yourself what your browser records, and what Recstead makes of it: open the [browser test](https://trigger-xyz.github.io/recstead/problems/browser-test). Once a week a [workflow of its own](https://github.com/trigger-xyz/recstead/actions/workflows/devices.yml) opens the same page in Safari, on a simulated iPhone and in Chrome on an emulated Android phone. The sound is a tone there, and no release waits for the result.

## Run the checks

Use Node.js 22.22.2 or newer in the 22.x line, 24.15 or newer in the 24.x line, or 26 and newer.

```sh
npm ci
npm run check
```

`check` lints, type-checks, builds, runs the Node.js tests, verifies that no private file is visible to Git, inspects the packed tarball and checks the documentation against it.

```sh
npx playwright install chromium firefox webkit
npm run test:browser
npm run check:consumers
```

`test:browser` runs the workflows in every engine that can launch on your machine, and in Google Chrome if it is installed, and reports the others as unavailable. A machine with enough processors runs several tests at once, each worker with its own server. Pass `-- --project=chromium` to choose engines. Set `RECSTEAD_REQUIRE_ENGINES=chromium,firefox,webkit` to fail unless each of them runs. `check:consumers` runs the TypeScript and Next.js fixtures. `npm run check:all` runs all three commands.

```sh
npm run test:browser:container
```

This runs the three Linux engines in Playwright's container image against the tarball already packed on your machine. It needs Docker. Use it when an engine does not launch natively. The container has a sound output that nobody hears, for the tests in Firefox that need one.

```sh
npm run check:site
npm run check:registry
```

`check:site` builds the documentation site, checks its links, and tests it and the components in each engine. `check:registry` installs the components into a new application and needs the network. It takes the package from npm, or before a release the tarball that `npm run check` packed.

Reports, traces and screenshots are written to `.artifacts/`, which Git ignores. Each run records the engine versions, the outcome counts and the SHA-256 of the tarball it tested.

To explore other lifecycle sequences:

```sh
RECSTEAD_MODEL_SEED=7 RECSTEAD_MODEL_RUNS=20000 node --test tests/model.test.mjs
```

A failure prints its seed and the shortest sequence that still reproduces it.

## Known limits

- Browser permission prompts have no standard cancellation API. Recstead cancels its own session and releases a later grant.
- Timers and data events may be delayed when a page is hidden, suspended or under load.
- The byte cap covers retained payload, not total browser memory. Large native chunks can still be allocated before Recstead sees them.
- Observed active time differs from decoded audio duration.
- A partial WebM recording has no length and no index, because Recstead delivers it as it came. `fixWebmDuration` adds them.
- MIME support reports do not prove that a particular backend accepts the encoded output.
- A partial recording may be unplayable.

## Report a problem

Supply a minimal reproduction, exact package, browser and operating-system versions, the command sequence, the expected result, the observed state or error code, and whether the issue also occurs with the native browser APIs. Use generated audio. Remove account identifiers, tokens, native error causes containing private data and personal media before sharing logs.
