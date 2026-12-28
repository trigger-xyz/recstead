---
title: Stop recording when the user stops talking
description: End a microphone recording by itself after two seconds of silence. A small React hook, the plain function inside it for your own MediaRecorder, and what to use in a loud place.
---

# Stop recording when the user stops talking

`MediaRecorder` records until somebody calls `stop()`. It does not notice silence. This page adds that: people press one button, speak, and the recording ends two seconds after their last word.

<ComponentPreview name="use-silence" title="A recorder that stops by itself" />

## In React

In a project with [shadcn/ui](https://ui.shadcn.com), this adds the hook and installs `recstead`:

```sh
npx shadcn@latest add trigger-xyz/recstead/use-silence
```

Without shadcn, install `recstead` and copy [use-silence.ts](https://github.com/trigger-xyz/recstead/blob/main/registry/use-silence.ts).

Give the hook your recorder and what to do:

```tsx
'use client';

import { useRecorder, useRecordingUrl } from 'recstead/react';
import { useSilence } from '@/hooks/use-silence';

export default function HandsFree() {
  const recorder = useRecorder({ maxActiveMs: 120_000 });
  const url = useRecordingUrl(recorder.result);
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());

  useSilence(recorder, () => void recorder.stop().catch(() => {}));

  return (
    <div>
      <button
        type="button"
        // A double click, or Enter held down, would end what has just begun.
        onClick={event => {
          if (event.detail < 2) void toggle().catch(() => {});
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
      >
        {recording ? 'Stop' : 'Record'}
      </button>
      {recording && <p>Speak. The recording ends when you are quiet.</p>}
      {url && <audio controls src={url} />}
    </div>
  );
}
```

Keep the button for stopping. In a loud place the recording may not end by itself, and `maxActiveMs` is the last resort.

The third argument is the number of seconds, 2 by default. People pause to think, so give them 3 or more for anything longer than a command.

### With the voice input component

[Voice input](../components/voice-input.md) can insert the text without a second click. The file is yours, so import the hook in `voice-input.tsx`, and add one line above the function `cancel`:

```text
useSilence(recorder, () => void send())
```

## How it works

This is the function inside the hook. It takes any live microphone, so it also works without React and without Recstead:

```ts
export function watchSilence(
  stream: MediaStream,
  onSilence: () => void,
  seconds = 2,
): () => void {
  let context: AudioContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const audio = new AudioContext();
    context = audio;
    const analyser = audio.createAnalyser();
    audio.createMediaStreamSource(stream).connect(analyser);
    const [track] = stream.getAudioTracks();
    // Ten times a second, it looks at the last third of a second.
    const length = Math.round(audio.sampleRate / 3);
    analyser.fftSize = 2 ** Math.min(Math.ceil(Math.log2(length)), 15);
    const all = new Float32Array(analyser.fftSize);
    const samples = all.subarray(-length);
    // Every voice is louder than this, at least once.
    const faint = 0.01;
    let loudest = 0;
    let least = Infinity;
    let heard = 0;
    let quiet = 0;
    let spoken = false;
    let before = 0;
    timer = setInterval(() => {
      const passed = audio.currentTime - before;
      before += passed;
      // A phone call mutes the microphone, and a hidden tab may listen too
      // rarely. Neither is silence.
      const missed = passed > length / audio.sampleRate;
      const deaf = missed || !track?.enabled || track.muted;
      if (deaf) heard = quiet = 0;
      if (deaf || !passed) return;
      analyser.getFloatTimeDomainData(all);
      // At the start there are only zeros in front.
      const filled = samples.length - samples.findIndex(Boolean);
      const power = samples.reduce((sum, sample) => sum + sample * sample, 0);
      const level = Math.sqrt(power / filled);
      if (level && filled > audio.sampleRate / 10)
        least = Math.min(least, level);
      // This fades, so that a slammed door is soon forgotten. In a long silence
      // it stops, or the room itself would count as sound in the end.
      if (!spoken || quiet < 2) loudest *= 0.99;
      loudest = Math.max(level, loudest, faint);
      const sound = level > loudest * 0.15;
      quiet = sound ? 0 : quiet + passed;
      // A voice is louder than the room, and for longer than a click. A steady
      // noise does not get louder while the browser learns to remove it.
      const voice = sound && loudest > faint && level > least * 1.5;
      heard = voice ? heard + passed : 0;
      if (heard > 0.48) spoken = true;
      if (spoken && quiet >= seconds) {
        spoken = false;
        onSilence();
      }
    }, 100);
    // WebKit starts this suspended, and refuses if the watch ends first.
    audio.resume().catch(() => {});
  } catch {
    // Without this, people still have the button.
  }
  return () => {
    clearInterval(timer);
    context?.close().catch(() => {});
  };
}
```

Many examples compare the level with a fixed number. That number is wrong for the next microphone, because volumes differ by a factor of ten and more. This compares each moment with the loudest one of the last seconds instead: under 15% of it counts as silence.

That is less than you may expect, because browsers adjust the volume while somebody speaks. In Chrome the first two seconds came out three times as loud as the rest, or more. With a limit of 30%, 15 of the 34 people below were cut off in the middle of their sentence.

It waits until somebody has spoken. Until then nothing ends the recording, however long they think. A click does not count, because a word lasts longer. Neither does a steady noise that is there from the start: browsers learn to remove it within a second or two, and it does not get louder in that time. A fan that starts later counts as a voice.

What it cannot hear is no silence. If a phone call mutes the microphone, it starts to count again afterwards. The same holds for a tab in the background if the browser runs its timers less often. Chrome 158 does not do that to a page that records.

With your own `MediaRecorder`:

```ts
const recorder = new MediaRecorder(stream);
const stopWatching = watchSilence(stream, () => recorder.stop());
recorder.addEventListener('stop', stopWatching);
recorder.start();
```

Stop the microphone yourself in that case, because [the recorder does not](../problems/microphone-stays-on.md). If people can pause, end the watch on `pause` and start another one on `resume`: the microphone stays on in between. The hook does all this for you.

## How well it works

We measured this once, in December 2026, and gave recordings to Chrome 158 as its microphone. The voices begin a second after the start:

| What it hears | The recording ended |
| --- | --- |
| 34 people who read a sentence, in eight languages and at three volumes | About 2 seconds after the last word |
| The same over steady noise or typing, 15 to 25 decibels quieter than the voice | About 2 seconds after the last word |
| 42 short answers such as "Yes", from computer voices | About 2 seconds after the last word |
| Somebody else talks as well, 20 decibels quieter | The same in 17 of 24 cases. The others went on |
| Somebody else talks as well, 12 decibels quieter | The same in 1 of 7 cases. The others went on |
| Nobody speaks: silence, a click, or noise that was there from the start | It went on, as it should |
| Nobody speaks, but somebody types | It ended, because typing sounds like speech here |

Nobody lost a word. If somebody already speaks when the microphone goes on, a short answer can be missed, and the button has to end the recording. The people are from [FLEURS](https://huggingface.co/datasets/google/fleurs), which is available under CC BY 4.0. We have not measured Firefox and Safari with speech.

Browsers help here. By default they remove steady noise from a microphone before your page hears it. If you turn `noiseSuppression` off, expect less.

## In a loud place

A speech model knows a voice from a noise, such as typing. [`@ricky0123/vad-web`](https://github.com/ricky0123/vad) runs one in the browser, and it can listen to the same recording:

```ts
import { MicVAD } from '@ricky0123/vad-web';
import type { Recorder } from 'recstead';

/** Call this once it records, and destroy() the result afterwards. */
export async function stopAfterSpeech(recorder: Recorder) {
  const stream = recorder.getAnalysisStream();
  if (!stream) return null;
  const vad = await MicVAD.new({
    getStream: async () => stream,
    onSpeechEnd: () => { void recorder.stop(); },
    redemptionMs: 2_000,
    minSpeechMs: 200,
    // Where you serve the files of the two packages.
    baseAssetPath: '/vad/',
    onnxWASMBasePath: '/vad/',
  });
  await vad.start();
  return vad;
}
```

`getAnalysisStream()` returns a [copy of the microphone](../guide/api.md#listen-while-recording), so the model can stop it without ending your recording. With noise only 6 decibels quieter than the speech, it ended seven of seven recordings at the right moment. The price is a download of about 17 MB before compression. Somebody else who talks is a voice for the model too.
