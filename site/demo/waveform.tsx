import { useEffect, useRef } from 'react';
import type { RecorderStatus } from 'recstead';

// What the display shows while the microphone is off.
const ILLUSTRATION = [
  2, 4, 8, 5, 12, 21, 14, 26, 19, 10, 5, 3, 5, 8, 14, 22, 38, 29, 48, 34,
  25, 30, 18, 12, 7, 4, 6, 12, 8, 5, 3, 4, 8, 16, 20, 33, 25, 18, 29, 20,
  12, 8, 5, 7, 11, 17, 26, 40, 31, 46, 34, 20, 26, 15, 9, 6, 4, 3, 5, 8,
  5, 3, 6, 12, 18, 29, 22, 34, 21, 16, 10, 6, 4, 6, 10, 7, 4, 3, 2, 2,
];
const BARS = ILLUSTRATION.length;
const BAR_MS = 45;

function bars(levels: number[]): string {
  return levels.map((height, index) => `M${index * 6 + 3} ${50 - height}v${2 * height}`).join('');
}

/** The last seconds, with the newest sound on the right. */
function latest(levels: number[]): string {
  return bars(Array.from({ length: BARS }, (_, bar) => levels[levels.length - BARS + bar] ?? 1));
}

/** The whole recording, once nothing more is coming. */
function whole(levels: number[]): string {
  return bars(Array.from({ length: BARS }, (_, bar) =>
    Math.max(1, ...levels.slice(Math.floor(bar * levels.length / BARS), Math.ceil((bar + 1) * levels.length / BARS)))));
}

export function Waveform({ status, stream }: { status: RecorderStatus; stream: () => MediaStream | null }) {
  const path = useRef<SVGPathElement>(null);
  const levels = useRef<number[]>([]);

  useEffect(() => {
    const draw = (shape: string) => { path.current?.setAttribute('d', shape); };
    if (status === 'finalizing' || status === 'ready') { if (levels.current.length) draw(whole(levels.current)); return; }
    if (status !== 'recording') {
      if (status === 'paused' || status === 'stopping') return;
      levels.current = [];
      draw(bars(ILLUSTRATION));
      return;
    }
    const heard = levels.current;
    draw(latest(heard));
    const input = stream();
    if (!input) return;
    const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let context: AudioContext | undefined;
    let timer: number | undefined;
    try {
      context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(input).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      timer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const peak = samples.reduce((loudest, sample) => Math.max(loudest, Math.abs(sample)), 0);
        heard.push(Math.min(48, 1 + Math.round(68 * Math.sqrt(peak))));
        if (!lessMotion.matches) draw(latest(heard));
      }, BAR_MS);
      // Safari starts this suspended, and refuses if the effect ends first.
      context.resume().catch(() => {});
    } catch { /* A recording is worth more than its waveform. */ }
    return () => {
      clearInterval(timer);
      context?.close().catch(() => {});
      draw(latest(heard));
    };
  }, [status, stream]);

  return <svg className="signal" viewBox="0 0 480 100" preserveAspectRatio="none" aria-hidden="true">
    <path ref={path} d={bars(ILLUSTRATION)} stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" />
  </svg>;
}
