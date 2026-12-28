# Changelog

## 1.0.0

The first stable version. From here on, a breaking change needs a new major version; the reference says [what counts as one](https://github.com/trigger-xyz/recstead/blob/main/docs/api.md#versioning-and-support).

Every command and option of `1.0.0-beta.1` is still there. Some recordings that the browser cuts short now end in another way, as listed under "Core and React". TypeScript can ask for more, for example where your code

- implements or wraps a `Recorder`: it needs `getAnalysisStream()`, and a `stop()` whose return type you have written down has to promise `CompleteRecording | null`;
- builds a result by hand, as in a test: it needs a `File`, an `extension`, and a `reason` that fits its `completion`;
- builds a snapshot or an event by hand: its `result` and its `error` have to fit its `status` or `type`;
- has a value for every reason, such as a `Record<StopReason, string>`: there is a new one, `recorder-stopped`;
- extends `RecorderSnapshot` in an interface: it is a union now, so write `type Row = RecorderSnapshot & { title: string }`.

Components, which [shadcn](https://ui.shadcn.com/docs/cli) copies into your project:

- New [voice input](https://trigger-xyz.github.io/recstead/components/voice-input): a microphone button for a chat box or any text field, with a waveform, the time, and a message for each failure. A recording survives a failed request, so nobody has to repeat what they said.
- New [voice recorder](https://trigger-xyz.github.io/recstead/components/voice-recorder) for voice messages and notes: record, pause, listen, and then send or discard. It keeps the recording until your code has stored it.
- New `useSilence()` hook, which [ends a recording when the user stops talking](https://trigger-xyz.github.io/recstead/recipes/stop-on-silence). Its core is a plain function that takes any microphone.
- New `transcribeInBrowser()`, which turns speech into text [on the visitor's device](https://trigger-xyz.github.io/recstead/recipes/transcribe-in-browser), without a server or an API key. It runs Whisper in a worker, finds the language, usually returns nothing for silence, and loses much less of long recordings than the library does by itself.
- New adapter for [assistant-ui](https://trigger-xyz.github.io/recstead/recipes/assistant-ui), which turns on its microphone button. The text comes from your server or from the model in the browser.
- New transcription route for Next.js, the one that the recipe explains. It now says when the API key is missing, ends its request when the user cancels, does without a `Content-Length`, which a proxy may drop, and answers 502 when the speech service cannot be reached or sends no text. Your log then has the reason, without your key and without the recording. A second one does the same [with the AI SDK](https://trigger-xyz.github.io/recstead/recipes/transcribe#with-the-ai-sdk).
- Finished code for [the Prompt Input and the chatbot template of shadcn/ui](https://trigger-xyz.github.io/recstead/recipes/shadcn-chat), also in place of `SpeechInput` of AI Elements.
- New [voice notes app](https://trigger-xyz.github.io/recstead/recipes/voice-notes) to start from. It is made with Next.js, keeps the notes in the browser, writes down what was said, and asks for a password.

Installing:

- The package now fits projects that are not new. React 18.0 is enough instead of 18.3.1, and Node.js 18 instead of 22.12, which had made npm and Yarn refuse the installation.
- CommonJS files beside the ES modules. Jest loads Recstead without settings, where it used to fail with `Cannot use import statement outside a module`, and `require()` works on every supported Node.js.
- The import paths work in tools that do not read `exports`: Jest 27, which Create React App has, and TypeScript with `"moduleResolution": "node"`. The types work from TypeScript 4.5 on.
- The files have no syntax newer than ES2019, so older bundlers can read them without translating packages.

Core and React:

- New `getAnalysisStream()` on the recorder and on both hooks: the live microphone for a level meter, a waveform or speech detection. It returns a copy of the recorded track, which Recstead stops with the microphone. Nothing an application does to that copy can change the recording.
- `result.blob` is now a `File` named after its format: `recording.webm`, `recording.ogg` or `recording.m4a`. A form upload sends that name, which many servers and speech-to-text services read the format from. `result.extension` has the extension for a name of your own.
- New `useRecordingTime()` hook: a clock for the recording that leaves out pauses, and renders only when the time it shows changes.
- A complete WebM recording now gets an index as well as its length, so that players can seek in it. Before, Chrome loaded everything up to the place you chose, and did not play WebM from Firefox in an ordinary player. This also covers the WebM that WebKit records on request. `bytes` is larger than `receivedBytes` by about 70, and by 27 more for every two seconds. If `maxBytes` leaves no room for that, or the time to finish runs out, you get [the recording without it](https://github.com/trigger-xyz/recstead/blob/main/docs/api.md#results-and-failures).
- Firefox plays short WebM recordings at once. Before, it could wait 15 seconds before it started one of two to five seconds, because the length in the file was a few milliseconds more than Firefox finds out from the frames. This happened only if your application asked for WebM there. The length can now be up to 60 milliseconds less than the sound.
- TypeScript knows what a `status` means, in a snapshot and in what the hooks return: `ready` has a `result`, and `failed` has an `error`. Before, both needed a second check. A complete and a partial recording have types of their own, `CompleteRecording` and `PartialRecording`, so a function that sends recordings away can insist on a complete one.
- `result.reason` is `user` only if your call of `stop()` ended the recording. A recorder that the browser stops on its own has the new reason `recorder-stopped`. If another script has stopped the microphone track, the recording fails with `SOURCE_ENDED` and keeps its partial output, as when the device is gone, also if you call `stop()` right after that. Before, both counted as `user` and as complete, although WebKit then loses up to a second of sound.
- A microphone that goes after your call of `stop()`, while the last sound arrives, no longer makes the recording fail.
- A `pause()` or `resume()` just after the browser has stopped the recorder no longer makes the recording fail with `RECORDING_FAILED`. It counts as one that the browser has ended.
- Audio constraints that are an instance of a class reach the browser whole. Before, the values that came from its prototype were lost.
- Disposal is announced like every other change: one last call of the `subscribe` listeners and one last `state` event, with the status `disposed`. Before, a component that showed a recorder it did not own went on showing it as recording.

For recordings made without Recstead:

- New `fixWebmDuration()` in `recstead/webm`: adds the missing length and index to a WebM recording with sound or video, from your own `MediaRecorder` or from a file you have stored. H.264 from Chrome, which is Matroska, counts too. It works in the browser and in Node.js, takes files of any size, and finds the length in the recording itself. It corrects the length of 0.001 seconds that Chromium can leave behind [after `requestData()`](https://trigger-xyz.github.io/recstead/problems/no-duration#why-it-happens). For a video without sound, which can end on a still picture, you can pass the time that you measured. It also repairs files that the package `fix-webm-duration` [has made unplayable in WebKit](https://trigger-xyz.github.io/recstead/compare/fix-webm-duration), and adds the index to files that have only been given their length.
- New `toWav()` and `toSamples()` in `recstead/wav`: convert any recording that the browser can decode to a 16-bit WAV file, or to the samples that a speech model takes, at the rate you ask for.

Checks:

- The browser workflows also run in Google Chrome itself, and a release requires them to pass there.
- WebM recordings from Chromium, Firefox and WebKit are completed and then played twice in every engine, also after `requestData()`. They have to start at once. A video of 2.1 GB is completed too.
- A level meter runs in every engine, and the application stops its copy of the microphone in the middle of a recording.
- The lifecycle model asks for the live stream at random moments, stops it and removes its track. After every step it checks that no copy outlives its session.
- The components are tested in every engine on the documentation site. A separate workflow installs them with the current shadcn into a new Next.js application and into shadcn's chatbot template, builds the code from their pages and uses it.
- The browser suite runs in parallel on a machine with enough processors, with a server for each worker.

Documentation:

- The [site](https://trigger-xyz.github.io/recstead/) has a new design, with a recorder on the first screen that shows the sound as it comes in, and lists of all components, recipes and problems. Every address is the same as before.
- The integration guide has a complete level meter, with the two calls that WebKit needs.
- Problem pages repair a WebM recording that you choose, and the WAV page converts one. The file stays in the browser.
- New page about [recording in Vue and Nuxt](https://trigger-xyz.github.io/recstead/recipes/vue), with a recorder that runs on it.
- New page about [testing code that uses the microphone](https://trigger-xyz.github.io/recstead/recipes/testing), with Playwright in three engines, Jest and Vitest.
- New page that [tests how your browser records](https://trigger-xyz.github.io/recstead/problems/browser-test), on a phone too. A workflow of its own opens it in Safari, on a simulated iPhone and on an emulated Android phone.
- New pages on the site: [WebM from Firefox does not play in Chrome](https://trigger-xyz.github.io/recstead/problems/firefox-webm), [`navigator.mediaDevices` is undefined](https://trigger-xyz.github.io/recstead/problems/no-media-devices), [who can refuse the microphone](https://trigger-xyz.github.io/recstead/problems/permission-errors), and [how to record WAV](https://trigger-xyz.github.io/recstead/recipes/wav). The page about [missing lengths](https://trigger-xyz.github.io/recstead/problems/no-duration) measures what each fix does, and the one about [formats](https://trigger-xyz.github.io/recstead/problems/recording-formats) says which browser plays what.
- New [comparison of React audio recorders](https://trigger-xyz.github.io/recstead/compare/react-audio-recorders), measured by a script that anybody can run. For people who come from another library there are replacements with the same interface: for [`react-media-recorder`](https://trigger-xyz.github.io/recstead/compare/react-media-recorder), and for [`react-audio-voice-recorder`](https://trigger-xyz.github.io/recstead/compare/react-audio-voice-recorder) and [`react-audio-visualize`](https://trigger-xyz.github.io/recstead/compare/react-audio-visualize), which do not start with React 19.
- New guide for coding agents, installed with `npx skills add trigger-xyz/recstead`.

Removed from the repository, not from the package: the `test:browser:published` script and its pinned version. A release already runs these workflows on the version it published.

## 1.0.0-beta.1

Core:

- Recordings made in Chromium show their real duration. Before, a player reported an infinite length, because Chromium leaves the duration out of WebM that it delivers in chunks. Recstead now adds the missing header field to complete WebM/Opus recordings, so `bytes` can be 11 or 12 larger than `receivedBytes`. Firefox writes a length of zero when the application asks for WebM, and that is filled in too. The audio is not re-encoded, and the formats Firefox and WebKit choose themselves, Ogg and MP4, are unchanged.
- The microphone is released as soon as the native recorder finishes, before the output is prepared. `finalizing` can now last for a moment instead of being passed through at once.
- `isRecorderFailure` requires a valid `phase`, which its type always promised.
- Breaking for types: `SOURCE_CHANGED` is removed from `RecorderErrorCode`. No version ever raised it.
- Breaking for types: `Capabilities.mimeSupport` values include `undefined`, which a type that was not requested always read as.

React:

- `NOT_READY` is the same frozen failure as every other, with the message `The recorder is not mounted.`

Checks:

- A player check in every engine: duration against the decoded audio, seeking near the end and playing to it, for a paused recording and one longer than 30 seconds.
- The documentation is checked against the packed tarball: every TypeScript block compiles, every value in a public list is defined, and every version it names is the current one.
- Hosted CI packs one tarball and every later job installs that file, including a new one on Node.js 22.12.0, the oldest supported version. It also runs weekly, and explores five times as many lifecycle sequences.
- The lifecycle model covers reading the output back, including reads that fail, never finish, or finish after the session was discarded.

Release:

- This is the first version published from hosted CI, with npm provenance. The workflow publishes the tarball that passed the checks, compares it with what npm serves and repeats the browser workflows on it before `latest` moves.

Documentation:

- The API reference defines every status, event type, stop reason, warning code, failure phase and error code, including `INVALID_SOURCE` and `NOT_READY`.
- It states that `startedAt` and `activeSince` are `performance.now()` readings, and what `mimeSupport` holds for a type that was not requested.
- The README starts with a working React component, which the checks build and record with as written. Contributor setup moved to the contributing guide.
- New [documentation site](https://trigger-xyz.github.io/recstead/) with a live demo, a recipe for transcribing speech in Next.js, and pages on three common browser recording problems.
- New versioning and support section: what needs a major version, which lists may grow in a minor version, and which Node.js, React and TypeScript versions are declared and checked.
- New [security policy](https://github.com/trigger-xyz/recstead/security/policy) for private vulnerability reports.

## 1.0.0-beta.0

First candidate for the 1.0 API. The recorder commands, options, statuses and error codes are unchanged from `0.1.0-alpha.1`.

Core:

- A repeated native `start` event is ignored. Before, it restarted the session clock, extended the duration limit and turned a paused session back to `recording`.
- The option types accept an explicit `undefined`, which keeps the default as the reference says. `{ maxBytes: maybeLimit }` now compiles under `exactOptionalPropertyTypes`.

Package:

- The React entry now imports the core entry instead of bundling its own copy. `recstead/react` shrinks from 38 kB to 6 kB, and an application that uses both entries loads the core once.
- The export map uses the `default` condition, so `require('recstead')` works on Node.js 22.12 and newer.
- The declarations are built with TypeScript 7.0.2 and checked with TypeScript 5.0.4 and 7.0.2.

Examples:

- Voice notes are stored in IndexedDB as bytes with their MIME type. WebKit rejects Blob values there in private and other ephemeral sessions, which made every save fail. Notes saved by the alphas remain readable.

Checks:

- The application workflows run in Chromium, Firefox and WebKit against the installed tarball, each encoding with its own MediaRecorder: WebM/Opus, Ogg/Opus and MP4/AAC.
- A seeded lifecycle model test runs random command, permission, native-event and timer sequences. After every step it checks tracks, listeners, timers, command outcomes, the recorded bytes, active time, warnings and session identifiers.
- Repeated-session checks count live tracks, active recorders and object URLs in each engine.
- New consumers: a type-only project and a Next.js 16 production application covering server render, hydration, recording and route-change cleanup.
- A snapshot test guards the public exports, the declarations and the package entry points.
- Hosted CI runs the Node.js checks on Linux with Node.js 22, 24 and 26 and on macOS and Windows with Node.js 24, and the browser workflows on Linux and macOS.
- Release preparation requires a passing native-recording result for all three engines, bound to the tarball hash.
- Development uses React 19.3.1, TypeScript 7.0.2, Playwright 1.65.1 and jsdom 31. The React peer range is unchanged, and CI still tests React 18.3.1 and 19.0.0.

Documentation:

- New [integration guide](docs/integration.md).
- [Testing and limits](docs/testing.md) now lists the tested engine versions and what is not verified: physical microphones, permission UI, branded browsers and mobile devices.

## 0.1.0-alpha.1

- Replace the recorder control demos with a React voice-message app and a TypeScript voice-note workspace.
- Add a bounded local HTTP message endpoint with idempotent retry, explicit uncertain acceptance, and failure scenarios.
- Support seeking in sent-message playback with HTTP byte ranges, and keep long note titles within the workspace header.
- Save complete notes in IndexedDB with atomic capacity checks, retryable failures, downloads and deletion.
- Reconnect after unexpected IndexedDB closure, and let stalled conversation clears time out and retry without losing local recordings.
- Clear stale conversation errors when reloading, while reporting any new load failure.
- Add installed-package Chromium workflow tests, HTTP/IndexedDB regressions, strict example/test typing and lint checks.
- Add a Chromium workflow job to CI and retain testing of the published alpha baseline.
- Update development tooling and pin patched minimatch for the lint dependency tree. The recorder API is unchanged.

## 0.1.0-alpha.0

This is an experimental API and does not carry a qualified browser-support guarantee.

- Add a TypeScript microphone controller with explicit start, stop, pause, resume, cancel, reset and disposal commands.
- Release streams granted after a session has been cancelled.
- Assemble native final data before returning complete output, with bounded retained payload and explicit partial failures.
- Provide a React-free ESM core and separate React hooks for recording state and playback URLs.
- Include TypeScript and React sample apps, a native encoder fixture, deterministic lifecycle tests and package-consumer checks.
- Validate bitrate bounds before acquisition and preserve typed failure codes for unexpected native error names.
- Attach React controllers and event observers before consuming layout effects while preserving sessions during Suspense hiding.
- Build on ordinary npm packing and include public documentation with the package.

Chrome/Chromium has a reported physical-microphone cleanup pass. Permission edge cases, Firefox, Safari and mobile qualification remain incomplete. See [testing](docs/testing.md).
