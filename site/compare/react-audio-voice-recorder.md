---
title: ReactCurrentDispatcher error with react-audio-voice-recorder
description: Why react-audio-voice-recorder fails with React 19 and Next.js 15 or later, and a hook and a component with the same interface that work there.
---

# react-audio-voice-recorder does not work with React 19

With React 19, a page that imports `react-audio-voice-recorder` 2.2.0 fails with a `TypeError`:

- `Cannot read properties of undefined (reading 'ReactCurrentDispatcher')` in development
- `Cannot read properties of undefined (reading 'ReactCurrentOwner')` in a production build. In Next.js, `next build` stops with "Error occurred prerendering page"

Firefox and Safari word it differently, but name the same two.

Nothing is wrong in your project. The package contains a copy of React 18's JSX runtime, and that copy looks for a part of React that version 19 no longer has. npm does not warn you, because the package declares that it works with every version from 16.2 on.

2.2.0 is the latest version, from September 2023. [The issue](https://github.com/samhirtarif/react-audio-recorder/issues/136) is open since December 2024. Its companion [`react-audio-visualize`](react-audio-visualize.md) has the same problem.

## What you can do

- **Stay on React 18.** This does not help in the App Router of Next.js 15 and later: it always uses its own React 19, whatever your `package.json` says.
- **Use a copy that was built again.** `@fixhq/react-audio-voice-recorder` 2.2.100 works with React 19, as long as you leave out `showVisualizer`: the waveform is still the one that fails.
- **Replace it**, and change only the import. The code is below.

With the first two, the microphone [stays on](react-audio-recorders.md#if-you-keep-one-of-the-others) if the user leaves the page while it records.

## The same interface with Recstead

```sh
npm install recstead
```

Save this as `audio-recorder.tsx`, and import `useAudioRecorder` and `AudioRecorder` from there:

```tsx
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { RecordingResult, StopReason } from 'recstead';
import { useRecorder, useRecordingTime } from 'recstead/react';

// Recstead always has limits. These are an hour and 128 MB.
const LIMITS = { maxActiveMs: 3_600_000, maxBytes: 128 * 1024 * 1024 };

// A click at the wrong moment does nothing.
const ignore = () => {};

export function useAudioRecorder(
  audioTrackConstraints?: MediaTrackConstraints,
  onNotAllowedOrFound?: (error: DOMException) => void,
  mediaRecorderOptions: MediaRecorderOptions = {},
) {
  const { mimeType, audioBitsPerSecond } = mediaRecorderOptions;
  const [recording, setRecording] = useState<RecordingResult>();
  const recorder = useRecorder(
    {
      ...LIMITS,
      source: { kind: 'microphone', constraints: audioTrackConstraints },
      mime: mimeType
        ? { candidates: [mimeType], fallback: 'browser' }
        : undefined,
      audioBitsPerSecond,
    },
    {
      onEvent: event => {
        if (event.type === 'result') setRecording(event.result);
        if (event.type !== 'error') return;
        const { partial, cause, code, message } = event.error;
        // The microphone was unplugged, or a limit reached. Keep the rest.
        if (partial) setRecording(partial);
        else if (cause instanceof DOMException) onNotAllowedOrFound?.(cause);
        else onNotAllowedOrFound?.(new DOMException(message, code));
      },
    },
  );
  const { status, start, stop, cancel, pause, resume } = recorder;
  const isPaused = status === 'paused';
  const isRecording = isPaused || status === 'recording';
  const seconds = useRecordingTime(recorder, 1000) / 1000;
  const controls = useMemo(
    () => ({
      startRecording: () => void start().catch(ignore),
      stopRecording: () => void stop().catch(ignore),
      cancelRecording: () => void cancel().catch(ignore),
      togglePauseResume: () =>
        void (isPaused ? resume() : pause()).catch(ignore),
    }),
    [start, stop, cancel, pause, resume, isPaused],
  );
  return {
    ...controls,
    isRecording,
    isPaused,
    recordingTime: isRecording ? seconds : 0,
    recordingBlob: recording?.blob,
    /** Why it ended: `user`, or `duration-limit` for example. */
    stopReason: recording?.reason,
  };
}

export function AudioRecorder({
  onRecordingComplete,
  onNotAllowedOrFound,
  audioTrackConstraints,
  mediaRecorderOptions,
  recorderControls,
}: {
  onRecordingComplete?: (blob: File, reason: StopReason) => void;
  onNotAllowedOrFound?: (error: DOMException) => void;
  audioTrackConstraints?: MediaTrackConstraints;
  mediaRecorderOptions?: MediaRecorderOptions;
  recorderControls?: ReturnType<typeof useAudioRecorder>;
}) {
  const own = useAudioRecorder(
    audioTrackConstraints,
    onNotAllowedOrFound,
    mediaRecorderOptions,
  );
  const recorder = recorderControls ?? own;
  const { isRecording, isPaused, recordingTime } = recorder;
  const { recordingBlob, stopReason = 'user' } = recorder;
  const complete = useRef(onRecordingComplete);
  useEffect(() => {
    complete.current = onRecordingComplete;
  });
  // Each recording once. One that was there before this component is not new.
  const delivered = useRef(recordingBlob);
  useEffect(() => {
    if (!recordingBlob || recordingBlob === delivered.current) return;
    delivered.current = recordingBlob;
    complete.current?.(recordingBlob, stopReason);
  }, [recordingBlob, stopReason]);

  return (
    <div role="group" aria-label="Audio recorder">
      <button
        type="button"
        onClick={isRecording ? recorder.stopRecording : recorder.startRecording}
      >
        {isRecording ? 'Save' : 'Record'}
      </button>
      {isRecording && (
        <>
          <button type="button" onClick={recorder.togglePauseResume}>
            {isPaused ? 'Resume' : 'Pause'}
          </button>
          <button type="button" onClick={recorder.cancelRecording}>
            Discard
          </button>
          <span>
            {Math.floor(recordingTime / 60)}:
            {String(recordingTime % 60).padStart(2, '0')}
          </span>
        </>
      )}
    </div>
  );
}
```

The component has plain buttons for you to style. The old one draws images that react to the mouse and not to the keyboard.

## What is different

| Before | Now |
| --- | --- |
| The microphone stays on after the component is gone | It goes off, also if the user allows it only after that |
| No limit | An hour or 128 MB: change `LIMITS`. What was recorded until then is kept, and a second argument of `onRecordingComplete` says why it ended: `user` if somebody stopped it, or `duration-limit`, `byte-limit`, or `source-ended` for a microphone that was unplugged |
| `recordingBlob` is a `Blob` without a name | It is a [`File`](../problems/recording-formats.md) whose name fits its format, such as `recording.webm` |
| `mediaRecorder` | Not there. Draw a waveform with [`LiveWaveform`](../components/voice-input.md#the-waveform-alone), or [another way](react-audio-visualize.md#while-it-records) |
| `downloadFileExtension` for MP3 and WAV, on pages with special headers | [`toWav`](../recipes/wav.md) for WAV, on every page. There is no MP3 |
| `showVisualizer`, `classes` | Change the file. It is yours |

**If you use `recorderControls`,** the recording belongs to the component that calls `useAudioRecorder`, and ends when that one goes away. When you only close a dialog with the `AudioRecorder` in it, call `cancelRecording()` too, or `stopRecording()` to keep the recording.

New code needs no such layer. [Getting started](../guide/start.md) shows `useRecorder` itself, which also tells you why a recording failed.

## A finished recorder

If your project uses [shadcn/ui](https://ui.shadcn.com/docs/installation), one command installs a recorder with a waveform, pause, playback before sending, and a message for each problem:

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-recorder
```

This is the real component. Try it:

<ComponentPreview name="voice-recorder" title="A conversation with voice messages" />

[Its page](../components/voice-recorder.md) has the code around it. To see what else there is, [compare the libraries](react-audio-recorders.md).
