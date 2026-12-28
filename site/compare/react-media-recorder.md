---
title: Worker is not defined with react-media-recorder
description: Why react-media-recorder fails in Next.js, keeps the microphone on and calls sound recordings WAV by default. How to fix each, and a hook with the same interface for sound.
---

# react-media-recorder fails with "Worker is not defined"

In Next.js and everywhere else where React renders on a server, a page that imports `react-media-recorder` 1.7.2 fails:

```text
ReferenceError: Worker is not defined
```

The package loads a WAV encoder, and that starts a `Worker` as soon as it is imported. Node.js has no global `Worker`. `'use client'` does not help, because Next.js renders these components on the server too.

Two more problems are harder to notice: the [microphone stays on](#the-microphone-stays-on), and [the file is not a WAV](#the-file-is-not-a-wav). Each has a fix. If you record only sound, you can also [change one import](#the-same-interface-with-recstead).

## Load it only in the browser

Put the component that imports the package into a file of its own, such as `components/recorder.tsx`, and load that file only in the browser:

```tsx
'use client';

import dynamic from 'next/dynamic';

const Recorder = dynamic(() => import('@/components/recorder'), {
  ssr: false,
});

export default function Page() {
  return <Recorder />;
}
```

`ssr: false` is only allowed in a client component, so this file needs `'use client'` as well.

## The microphone stays on

If the user goes to another page of your app while it records, the component is gone and the microphone is still on. So is the sign for it in the browser. In its cleanup the package stops a copy of the microphone and not the microphone itself. Stop the recording in a cleanup of your own:

```tsx
const recorder = useReactMediaRecorder({ audio: true });
const stop = useRef(recorder.stopRecording);
useEffect(() => {
  stop.current = recorder.stopRecording;
});
useEffect(() => () => stop.current(), []);
```

This does not help if the user leaves while the browser still asks, and allows the microphone afterwards. The package then turns it on for nobody, and it stays on until the page is closed.

## The file is not a WAV

By default, every sound recording gets the type `audio/wav`. Unless you ask for a WAV, it contains what the browser made: WebM in Chromium, Ogg in Firefox and MP4 in WebKit. A server that believes the type refuses the file or stores it under a wrong name.

**To get a real WAV**, ask for it. The package then makes one in the browser. That takes about 6 MB for each minute, and the package writes an error about the type to the console, which you can ignore:

```tsx
const recorder = useReactMediaRecorder({
  audio: true,
  mediaRecorderOptions: { mimeType: 'audio/wav' },
});
```

**To keep the small file** and its real type, pass an empty `blobPropertyBag`:

```tsx
const recorder = useReactMediaRecorder({
  audio: true,
  blobPropertyBag: {},
});
```

Then [name the file after that type](../problems/recording-formats.md#name-the-file-after-its-type).

## The same interface with Recstead

This is for sound. Recstead does not record the camera or the screen: for these, stay with `react-media-recorder` and the fixes above.

```sh
npm install recstead
```

Save this as `media-recorder.tsx`, and import `useReactMediaRecorder` or `ReactMediaRecorder` from there:

```tsx
'use client';

import { useRef, useState, type ReactElement } from 'react';
import type {
  RecorderErrorCode,
  RecorderStatus,
  RecordingResult,
  StopReason,
} from 'recstead';
import { useRecorder } from 'recstead/react';
import { toWav } from 'recstead/wav';

// Recstead always has limits. These are an hour and 128 MB.
const LIMITS = { maxActiveMs: 3_600_000, maxBytes: 128 * 1024 * 1024 };

// The names that react-media-recorder uses.
const STATUS = {
  idle: 'idle',
  acquiring: 'acquiring_media',
  initializing: 'acquiring_media',
  recording: 'recording',
  paused: 'paused',
  stopping: 'stopping',
  finalizing: 'stopping',
  ready: 'stopped',
  failed: 'idle',
  disposed: 'idle',
} as const satisfies Record<RecorderStatus, string>;
const ERROR: Partial<Record<RecorderErrorCode, string>> = {
  PERMISSION_DENIED: 'permission_denied',
  DEVICE_NOT_FOUND: 'no_specified_media_found',
  DEVICE_UNAVAILABLE: 'media_in_use',
  CONSTRAINTS_UNSATISFIED: 'invalid_media_constraints',
};

interface Options {
  audio?: true | MediaTrackConstraints;
  mediaRecorderOptions?: MediaRecorderOptions;
  onStart?: () => void;
  /** `reason` says why it ended: `user`, or `duration-limit` for example. */
  onStop?: (blobUrl: string, blob: File, reason: StopReason) => void;
}

// A click at the wrong moment does nothing.
const ignore = () => {};

export function useReactMediaRecorder(options: Options = {}) {
  const { audio, mediaRecorderOptions = {}, onStart, onStop } = options;
  const { mimeType, audioBitsPerSecond } = mediaRecorderOptions;
  const wav = mimeType === 'audio/wav';
  const [saved, setSaved] = useState<{ url: string; sessionId: string }>();
  const latest = useRef<string | null>(null);
  const started = useRef<string | null>(null);

  async function deliver({ blob, reason, sessionId }: RecordingResult) {
    // If the browser cannot convert it, hand over what there is.
    const file = wav ? await toWav(blob, 48_000).catch(() => blob) : blob;
    const url = URL.createObjectURL(file);
    // Meanwhile it may have been cleared, or the next one has begun.
    if (sessionId === latest.current) setSaved({ url, sessionId });
    onStop?.(url, file, reason);
  }

  const recorder = useRecorder(
    {
      ...LIMITS,
      source: {
        kind: 'microphone',
        constraints: typeof audio === 'object' ? audio : undefined,
      },
      mime:
        mimeType && !wav
          ? { candidates: [mimeType], fallback: 'browser' }
          : undefined,
      audioBitsPerSecond,
    },
    {
      onEvent: event => {
        if (event.type === 'state') {
          const { status, sessionId } = event.snapshot;
          latest.current = sessionId;
          // It records again after each pause. That is no new start.
          if (status !== 'recording' || sessionId === started.current) return;
          started.current = sessionId;
          onStart?.();
        }
        if (event.type === 'result') return deliver(event.result);
        // The microphone was unplugged, or a limit reached. Keep the rest.
        if (event.type === 'error' && event.error.partial)
          return deliver(event.error.partial);
      },
    },
  );
  const { status, error, sessionId } = recorder;
  const ended = status === 'ready' || error?.partial;
  // It counts as stopped once the address is there.
  const waiting = ended && saved?.sessionId !== sessionId;
  return {
    status: waiting ? 'stopping' : ended ? 'stopped' : STATUS[status],
    error: error ? (ERROR[error.code] ?? 'recorder_error') : '',
    mediaBlobUrl: saved?.url,
    /** The microphone while it records, for a level meter. */
    get previewAudioStream() {
      return recorder.getAnalysisStream();
    },
    startRecording: () => void recorder.start().catch(ignore),
    stopRecording: () => void recorder.stop().catch(ignore),
    pauseRecording: () => void recorder.pause().catch(ignore),
    resumeRecording: () => void recorder.resume().catch(ignore),
    clearBlobUrl: () => {
      if (saved) URL.revokeObjectURL(saved.url);
      setSaved(undefined);
      recorder.reset().catch(ignore);
    },
  };
}

export function ReactMediaRecorder({
  render,
  ...options
}: Options & {
  render: (
    recorder: ReturnType<typeof useReactMediaRecorder>,
  ) => ReactElement | null;
}) {
  return render(useReactMediaRecorder(options));
}
```

| Before | Now |
| --- | --- |
| No limit | An hour or 128 MB: change `LIMITS`. What was recorded until then goes to `onStop`, and a third argument says why it ended: `user` if somebody stopped it, or `duration-limit`, `byte-limit`, or `source-ended` for a microphone that was unplugged |
| `mimeType: 'audio/wav'` | The recording is converted when it ends, to 48,000 samples a second in one channel. An hour makes 346 MB, and needs several times as much memory in the meantime, so take a lower `maxActiveMs`. If the browser cannot convert it, you get the original: look at `blob.type` |
| `blobPropertyBag` | Not needed. The recording is a `File` with its real type and a name that fits it |
| `previewAudioStream` | `null` unless it records. It is a copy of the microphone, and [goes off by itself](../guide/api.md#listen-while-recording) |
| `video`, `screen`, `customMediaStream`, `stopStreamsOnStop` | Not there |
| `askPermissionOnMount` | Not there. The browser asks when the user presses the button, so that they know why |
| `muteAudio`, `unMuteAudio` | Not there. Use `pauseRecording`, which also leaves the silence out |
| 76 KB of code, minified and compressed, without React | 10 KB |

The microphone goes off when the component that calls the hook goes away, and not when only its buttons do. As before, every address that `onStop` gives you keeps its recording in memory: call `URL.revokeObjectURL` when you no longer need one.

New code needs no such layer. [Getting started](../guide/start.md) shows `useRecorder` itself, the [voice recorder](../components/voice-recorder.md) is a finished component, and this is [how the libraries compare](react-audio-recorders.md).
