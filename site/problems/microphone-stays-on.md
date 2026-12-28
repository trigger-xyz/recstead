---
title: The microphone stays on after MediaRecorder stops
description: Why the browser still shows its recording indicator after recorder.stop(), and the four places where a microphone track is left running.
---

# The microphone stays on after MediaRecorder stops

You call `recorder.stop()`, the recording is finished, and the browser tab still shows that the microphone is in use.

`MediaRecorder` only reads the microphone. It does not own it. `getUserMedia()` turned the microphone on, and it stays on until every track from that call is stopped.

## Stop the tracks

```ts
const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
const recorder = new MediaRecorder(stream);
recorder.onstop = () => {
  for (const track of stream.getTracks()) track.stop();
};
```

Stop the tracks in `onstop`, after the recorder has delivered its last data. Pausing the recorder or removing the track from the stream does not turn the microphone off.

If it is still on, one of these is usually the reason.

## A track was cloned

`track.clone()` and `stream.clone()` make independent tracks. Stopping the original leaves the clone running. This happens when you clone a stream to draw a level meter. Stop the clones too.

## Permission arrived after the user left

`getUserMedia()` can wait for minutes while the permission prompt is open. If the user closes your dialog and then allows the microphone, your code receives a live stream that nothing is using. You cannot cancel the request, so check when it resolves:

```ts
let wanted = true;

async function open() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (!wanted) {
    for (const track of stream.getTracks()) track.stop();
    return null;
  }
  return stream;
}
```

Set `wanted` to `false` when the dialog closes.

## A React component unmounted

An effect that opens the microphone has to release it in its cleanup, also when the request has not settled yet. In development, StrictMode runs each effect twice, so a missing cleanup leaves one microphone on from the first run. Three popular recorder packages for React [do not release it here](../compare/react-audio-recorders.md).

```tsx
useEffect(() => {
  let stream: MediaStream | undefined;
  let active = true;
  const release = () => stream?.getTracks().forEach(track => track.stop());
  navigator.mediaDevices.getUserMedia({ audio: true }).then(granted => {
    stream = granted;
    if (!active) release();
  }, showProblem);
  return () => {
    active = false;
    release();
  };
}, []);
```

## Something threw first

`new MediaRecorder(stream, { mimeType })` throws if the format is not supported. By then the microphone is already on. Release the tracks when anything fails after `getUserMedia()`:

```ts
const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
try {
  const recorder = new MediaRecorder(stream, { mimeType });
  recorder.start();
} catch (error) {
  for (const track of stream.getTracks()) track.stop();
  throw error;
}
```

## With Recstead

Recstead owns the microphone it opens and releases it in all of these cases: stop, discard, failure, unmount and late permission.

```tsx
import { useRecorder } from 'recstead/react';

export function Recorder() {
  // Unmounting this component releases the microphone.
  const recorder = useRecorder();
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());
  return (
    <button type="button" onClick={() => void toggle().catch(() => {})}>
      {recording ? 'Stop' : 'Record'}
    </button>
  );
}
```

A test runs random sequences of commands and browser events, and checks after every step that no microphone is left on. See [testing and limits](../guide/testing.md), or start with the [guide](../guide/start.md).
