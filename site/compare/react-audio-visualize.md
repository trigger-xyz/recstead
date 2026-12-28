---
title: ReactCurrentDispatcher error with react-audio-visualize
description: Why react-audio-visualize fails with React 19 and Next.js 15 or later, and two short components that draw the same waveforms there.
---

# react-audio-visualize does not work with React 19

With React 19, a page that imports `react-audio-visualize` 1.2.0 fails with a `TypeError`:

- `Cannot read properties of undefined (reading 'ReactCurrentDispatcher')` in development
- `Cannot read properties of undefined (reading 'ReactCurrentOwner')` in a production build. In Next.js, `next build` stops with "Error occurred prerendering page"

Firefox and WebKit word it differently, but name the same two.

Nothing is wrong in your project. The package contains a copy of React 18's JSX runtime, and that copy looks for a part of React that version 19 no longer has. npm does not warn you, because the package declares that it works with every version from 16.2 on.

1.2.0 is the latest version, from September 2024. [The issue](https://github.com/samhirtarif/react-audio-visualize/issues/33) and [a pull request with a fix](https://github.com/samhirtarif/react-audio-visualize/pull/36) are open. [`react-audio-voice-recorder`](react-audio-voice-recorder.md) has the same problem.

React 18 still works. But it does not help in the App Router of Next.js 15 and later, which always uses its own React 19, whatever your `package.json` says.

The two components are short enough to have in your project. These work with React 18 and 19.

## A recording as bars

`AudioVisualizer` takes a `Blob` from any recorder. Decoding it takes a few lines more than drawing it, so this one uses [`toSamples`](../recipes/wav.md#samples-for-a-model-in-the-page):

```sh
npm install recstead
```

```tsx
'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { toSamples } from 'recstead/wav';

/** How loud each bar is, from 0 to 1 for the loudest. */
async function measure(blob: Blob, bars: number) {
  // Samples a second. Enough for a drawing.
  const rate = 8000;
  const samples = await toSamples(blob, rate);
  const step = samples.length / bars;
  const levels = Array.from({ length: bars }, (_, bar) => {
    const part = samples.subarray(bar * step, (bar + 1) * step);
    let power = 0;
    for (const sample of part) power += sample * sample;
    return Math.sqrt(power / (part.length || 1));
  });
  const loudest = Math.max(0.01, ...levels);
  return {
    blob,
    levels: levels.map(level => level / loudest),
    seconds: samples.length / rate,
  };
}
type Measured = Awaited<ReturnType<typeof measure>>;

export function AudioVisualizer({
  blob,
  width,
  height,
  barWidth = 2,
  gap = 1,
  barColor = 'rgb(184, 184, 184)',
  barPlayedColor = 'rgb(160, 198, 255)',
  currentTime = 0,
  style,
}: {
  blob: Blob;
  width: number;
  height: number;
  barWidth?: number;
  gap?: number;
  barColor?: string;
  barPlayedColor?: string;
  currentTime?: number;
  style?: CSSProperties;
}) {
  const bars = Math.max(1, Math.floor(width / (barWidth + gap)));
  const [measured, setMeasured] = useState<Measured>();
  useEffect(() => {
    let current = true;
    measure(blob, bars).then(
      result => {
        if (current) setMeasured(result);
      },
      () => {}, // The browser cannot decode it.
    );
    return () => {
      current = false;
    };
  }, [blob, bars]);
  // Never the bars of another recording.
  const sound = measured?.blob === blob ? measured : undefined;

  return (
    <svg width={width} height={height} style={style} aria-hidden="true">
      {sound?.levels.map((level, bar) => {
        const barHeight = Math.max(barWidth, level * height);
        const played = (bar / bars) * sound.seconds < currentTime;
        return (
          <rect
            key={bar}
            x={bar * (barWidth + gap)}
            y={(height - barHeight) / 2}
            width={barWidth}
            height={barHeight}
            rx={barWidth / 2}
            fill={played ? barPlayedColor : barColor}
          />
        );
      })}
    </svg>
  );
}
```

With a player, give it the time:

```tsx
function Recording({ blob, url }: { blob: Blob; url: string }) {
  const [time, setTime] = useState(0);
  return (
    <>
      <AudioVisualizer blob={blob} width={300} height={40} currentTime={time} />
      <audio
        controls
        src={url}
        onTimeUpdate={event => setTime(event.currentTarget.currentTime)}
      />
    </>
  );
}
```

It draws an SVG where the old one had a canvas, so it is sharp on every screen, and `ref` is not there.

## While it records

`LiveAudioVisualizer` takes a `MediaRecorder` and draws while it records. It needs no package:

```tsx
'use client';

import { useEffect, useRef } from 'react';

export function LiveAudioVisualizer({
  mediaRecorder,
  width = 300,
  height = 60,
  barWidth = 2,
  gap = 1,
  barColor = 'rgb(160, 198, 255)',
}: {
  mediaRecorder: MediaRecorder;
  width?: number;
  height?: number;
  barWidth?: number;
  gap?: number;
  barColor?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current?.getContext('2d');
    if (!canvas) return;
    let audio: AudioContext | undefined;
    let frame = 0;
    const end = () => {
      cancelAnimationFrame(frame);
      canvas.clearRect(0, 0, width, height);
      audio?.close().catch(() => {});
      audio = undefined;
    };
    const begin = () => {
      end();
      audio = new AudioContext();
      // Outside of a click it can start suspended.
      audio.resume().catch(() => {});
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.4;
      analyser.minDecibels = -90;
      analyser.maxDecibels = -10;
      audio.createMediaStreamSource(mediaRecorder.stream).connect(analyser);
      // From low tones to high ones, each from 0 to 255.
      const tones = new Uint8Array(analyser.frequencyBinCount);
      const bars = Math.min(tones.length, Math.floor(width / (barWidth + gap)));
      const draw = () => {
        frame = requestAnimationFrame(draw);
        // The microphone goes on during a pause. The picture does not.
        if (mediaRecorder.state !== 'recording') return;
        analyser.getByteFrequencyData(tones);
        canvas.clearRect(0, 0, width, height);
        canvas.fillStyle = barColor;
        for (let bar = 0; bar < bars; bar++) {
          const tone = tones[Math.floor((bar / bars) * tones.length)] ?? 0;
          const barHeight = Math.max(1, (tone / 255) * height);
          const top = (height - barHeight) / 2;
          canvas.fillRect(bar * (barWidth + gap), top, barWidth, barHeight);
        }
      };
      draw();
    };
    if (mediaRecorder.state !== 'inactive') begin();
    // The same recorder can record again.
    mediaRecorder.addEventListener('start', begin);
    mediaRecorder.addEventListener('stop', end);
    return () => {
      mediaRecorder.removeEventListener('start', begin);
      mediaRecorder.removeEventListener('stop', end);
      end();
    };
  }, [mediaRecorder, width, height, barWidth, gap, barColor]);

  return (
    <canvas ref={canvasRef} width={width} height={height} aria-hidden="true" />
  );
}
```

## If you record with Recstead

There is no `MediaRecorder` to pass on. `recorder.getAnalysisStream()` gives you [a copy of the microphone](../guide/api.md#listen-while-recording) for any drawing, and two are ready:

- [`LiveWaveform`](../components/voice-input.md#the-waveform-alone) moves with the voice. It is installed with shadcn.
- [A level meter](../guide/integration.md#show-that-the-microphone-hears-something) in plain React.
