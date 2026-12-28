import { useRecorder } from 'recstead/react';

/** Records until the second click, then shows the name of the file. */
export function VoiceButton() {
  const { status, result, error, start, stop } = useRecorder();
  const recording = status === 'recording';
  return (
    <button onClick={() => { (recording ? stop() : start()).catch(() => {}); }}>
      {recording ? 'Stop' : result?.blob.name ?? error?.code ?? status}
    </button>
  );
}
