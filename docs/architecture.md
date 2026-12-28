# Architecture

Recstead separates a browser recording controller from its React adapter. A controller owns one recording at a time. Each recording gets a session identifier so delayed work from an earlier recording cannot change the current one.

## Controller and native events

Commands express application intent. Native `MediaRecorder` events confirm what the browser has done. Recstead keeps these separate because `stop()` can return before the browser delivers the final audio data.

```text
idle -> acquiring -> initializing -> recording <-> paused
                                      |            |
                                      +--- stop ---+
                                              |
                                         finalizing
                                          /      \
                                       ready    failed
```

Cancellation returns to idle and discards output. Disposal is terminal. A stop during acquisition cancels that attempt and returns no recording.

Acquisition has its own pending-request guard. Browser microphone requests cannot be aborted through a standard signal. Cancelling invalidates the session immediately, then a continuation releases any stream granted later. Until that request settles, the controller rejects another acquisition attempt.

Native recorder listeners are attached before starting capture. Stop retains the data and completion listeners until the native stop event arrives or the deadline passes. Output is complete only after the final data is collected and that event arrives.

Finalization starts by releasing the microphone, the native recorder and every listener. Only then is the output prepared. For a WebM recording that means reading the Blob back, which is asynchronous, so the session keeps one timer: if the read fails or does not finish in time, the recording is published exactly as the browser delivered it. Cancelling or disposing during the read discards the output, and a read that finishes later has no effect.

## Ownership

| Resource | Owner and release |
| --- | --- |
| Acquired stream and tracks | Controller. Released when the native recorder finishes, and after startup failure, cancellation or disposal |
| Copy of the track for `getAnalysisStream()` | Session. Released with the microphone |
| Clones the application makes of that copy | Application |
| Recorder listeners and timers | Session. Removed when the session ends |
| Chunk references | Session until assembly or cancellation |
| Result retained by the controller | Cleared on a new recording, cancel, reset or disposal |
| Result retained by application code | Application |
| URL created by `useRecordingUrl` | Hook. Revoked on replacement or unmount |
| URL created directly by application code | Application |
| Upload request | Application |

A session keeps its own list of the tracks it must stop. It never reads that list back from a stream, because an application can remove a track from a stream it was given. A copy exists only once the application asks to listen, and is never the recorded track itself: disabling or stopping that one would silence or end the recording.

The library never performs an upload. Cancelling a recorder cannot cancel a request that the application already started.

## Output and errors

The chunk collector preserves arrival order and rejects an entire chunk when admitting it would exceed the byte limit. Failure output is a contiguous prefix marked partial. Native errors, empty output and finalization timeouts cannot silently become complete results.

The first fatal failure remains primary. Later observations can supply context but do not replace that cause. Native MIME evidence determines the Blob label; changing a label cannot convert audio. The package provides no encoder or transcoder.

Recstead changes a recording in one case only: a complete WebM file that the browser delivered in chunks. Such a recorder cannot return to the start of the file to write the length and an index there, and Recstead needs chunks to enforce the byte limit while recording. It adds both and changes no frame. `recstead/webm` runs the same code on recordings made elsewhere.

- The length comes from the timestamps in the file and from the last packet's own duration, not from a clock. It never says more than what Firefox derives from the timestamps alone, which is that the last frame is as long as the one before. With a millisecond more, Firefox waits for data that never comes: for 15 seconds, before it plays a recording of two to five seconds from a `blob:` address.
- Browsers store no picture while nothing moves. So a video without sound can take a longer time from a clock: the one in the file, or the one that the application passes. It has to have a picture after five seconds, where Firefox no longer waits, or only one.
- A file counts as finished if an index, or a list of what is where, comes before the first cluster. What the file says about its length does not count. Chromium writes one millisecond to keep the place, which stays after `requestData()`, and other software adds a length without an index.
- The index goes in front of the first cluster. WebKit writes one behind the last, where no tested player looks, so that one is replaced.
- The index lists frames where a decoder can start: the first one, then one about every two seconds, taken from the picture if there is one. The first entry names every track, because each of them can be read from where the recording starts.
- The second such frame is always listed, because Chromium ignores an index with a single entry. Without this, Chrome cannot return to the start of a short recording from Firefox, which does not mark its sound as key frames. If a recording has only one packet, its entry is there twice.
- The whole file has to match a layout that Chromium, Firefox or WebKit writes, up to the last byte. Anything unknown leaves the recording as it is: a checksum, for example, which the change would make wrong, or a frame that states its own duration.
- The file is read in pieces of 256 KB. The time this takes grows with the size of the file and never faster, and the index has at most 100,000 entries, so a file made to do harm cannot use up a server's memory.
- A read or a layout that fails can never cost the recording. The browser's own file is published instead, within the finalization deadline.

Snapshots are immutable and cached. State transitions trigger subscription updates; audio chunks and elapsed-time ticks do not cause repeated React updates. Observer callbacks run after the controller has established its internal state and resource invariants.

## React lifetime

The owned hook binds stable actions to the currently mounted controller. Effect cleanup detaches and disposes that generation. StrictMode effect replay creates a fresh controller, so the replay cannot reuse a terminally disposed instance. A stale action cannot start capture after unmount.

The subscription hook leaves controller ownership with the application. This lets an application keep a controller above a route while a view mounts or unmounts. It does not allow borrowed media tracks.

Core imports have no browser side effects and do not import React. Browser APIs are read when an operation needs them. The React entry has its own client directive, an external React peer dependency, and imports the built core entry instead of carrying a second copy.

## Boundaries

Recstead handles foreground microphone recordings. Screen and camera capture, externally supplied streams, live uploads, persistent chunk storage, recovery after page loss, transcoding and device switching during capture are outside this implementation.

Browser suspension can delay events and timers. Payload limits do not establish a process-memory ceiling. A native API support result does not establish permission, hardware availability, codec interoperability or tested browser support. See [testing](testing.md) for those distinctions.
