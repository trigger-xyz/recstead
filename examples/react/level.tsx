import { useEffect, useRef } from 'react';
import type { RecorderView } from 'recstead/react';

/** How loud the microphone is while it records. */
export function LevelMeter({ recorder }: { recorder: RecorderView }) {
  const meter = useRef<HTMLMeterElement>(null);
  const { getAnalysisStream } = recorder;
  const recording = recorder.status === 'recording';

  useEffect(() => {
    const element = meter.current;
    const stream = recording ? getAnalysisStream() : null;
    if (!element || !stream) return;
    let context: AudioContext | undefined;
    let frame = 0;
    try {
      context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const draw = () => {
        analyser.getFloatTimeDomainData(samples);
        const power = samples.reduce((sum, sample) => sum + sample * sample, 0);
        const loudness = Math.sqrt(power / samples.length);
        // Speech rarely fills more than a quarter of the range.
        element.value = Math.min(1, loudness * 4);
        frame = requestAnimationFrame(draw);
      };
      draw();
      context.resume().catch(() => {});
    } catch { /* A recording is worth more than its meter. */ }
    return () => {
      cancelAnimationFrame(frame);
      element.value = 0;
      void context?.close();
    };
  }, [recording, getAnalysisStream]);

  return <meter ref={meter} aria-label="Microphone level" />;
}
