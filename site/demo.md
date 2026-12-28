---
title: Demo
description: Record with your microphone, play it back and see the format your browser recorded. The audio stays in the page.
---

# Demo

Record something, then play it, download it, and see the format your browser chose. Open the page in another browser to compare.

<RecorderDemo />

## The code

This demo uses three hooks. `useRecorder` owns the recording and releases the microphone when the component unmounts. `useRecordingTime` is the clock, and `useRecordingUrl` makes the finished file playable.

```tsx
import { useRecorder, useRecordingTime, useRecordingUrl } from 'recstead/react';

export function Recorder() {
  const recorder = useRecorder({ maxActiveMs: 120_000 });
  const seconds = useRecordingTime(recorder, 1000) / 1000;
  const url = useRecordingUrl(recorder.result);
  const run = (command: Promise<unknown>) => void command.catch(() => {});

  return <>
    <p role="status">{recorder.status}</p>
    <p>{seconds} s</p>
    <button type="button" onClick={() => run(recorder.start())}>Record</button>
    <button type="button" onClick={() => run(recorder.pause())}>Pause</button>
    <button type="button" onClick={() => run(recorder.resume())}>Resume</button>
    <button type="button" onClick={() => run(recorder.stop())}>Stop</button>
    <button type="button" onClick={() => run(recorder.cancel())}>Discard</button>
    {recorder.error && <p role="alert">{recorder.error.message}</p>}
    {url && <audio controls src={url} />}
  </>;
}
```

For a finished component, take the [voice recorder](components/voice-recorder.md). The [full source of this demo](https://github.com/trigger-xyz/recstead/blob/main/site/demo/recorder.tsx) adds the microphone indicator, a waveform and the details of the file. Two larger applications, a voice-message composer and a voice-notes workspace, are in the [examples](https://github.com/trigger-xyz/recstead/tree/main/examples).
