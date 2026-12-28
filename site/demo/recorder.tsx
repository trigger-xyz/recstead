import { useRef, useState } from 'react';
import { getCapabilities, type RecorderStatus } from 'recstead';
import { useRecorder, useRecordingTime, useRecordingUrl } from 'recstead/react';
import { canStart, canStop, errorMessage, formatBytes } from '../../examples/shared/recording.js';

const LIMIT_MS = 120_000;

/** What the microphone is doing. The track is live from the grant until the session ends. */
const MICROPHONE: Record<RecorderStatus, string> = {
  idle: 'Microphone off', acquiring: 'Waiting for your permission', initializing: 'Microphone on', recording: 'Microphone on',
  paused: 'Microphone on, paused', stopping: 'Microphone on, finishing', finalizing: 'Microphone off',
  ready: 'Microphone off', failed: 'Microphone off', disposed: 'Microphone off',
};

function clock(ms: number): string {
  const tenths = Math.floor(ms / 100);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

export function RecorderDemo() {
  const recorder = useRecorder({ maxActiveMs: LIMIT_MS });
  const url = useRecordingUrl(recorder.result);
  const elapsed = useRecordingTime(recorder);
  const [message, setMessage] = useState('');
  const [supported] = useState(() => { const found = getCapabilities(); return found.mediaRecorder && found.microphone; });
  const { status, result } = recorder;
  const primary = useRef<HTMLButtonElement>(null);
  const running = canStop(status);
  const blocked = !running && (recorder.permissionPending || !canStart(status));

  function run(action: () => Promise<unknown>): void {
    setMessage('');
    void action().catch(error => setMessage(errorMessage(error)));
  }

  if (!supported) return <div className="recorder"><p className="recorder-note">This browser, or this page's address, does not allow microphone recording.</p></div>;

  return <section className="recorder" aria-label="Recorder">
    <p className={`recorder-microphone ${running && status !== 'acquiring' ? 'on' : ''}`} role="status">{MICROPHONE[status]}</p>
    <p className="recorder-clock" aria-label="Recording time">{clock(elapsed)}</p>
    <div className="recorder-actions">
      {/* One button that changes its name keeps keyboard focus where it is. */}
      <button ref={primary} className="primary" aria-disabled={blocked} onClick={() => { if (!blocked) run(running ? recorder.stop : () => recorder.start()); }}>
        {running ? 'Stop' : result ? 'Record again' : 'Record'}
      </button>
      {(status === 'recording' || status === 'paused') &&
        <button onClick={() => run(status === 'paused' ? recorder.resume : recorder.pause)}>{status === 'paused' ? 'Resume' : 'Pause'}</button>}
      {(running || result) && <button onClick={() => { run(recorder.cancel); primary.current?.focus(); }}>Discard</button>}
    </div>
    {(message || recorder.error) && <p className="recorder-error" role="alert">{message || recorder.error?.message}</p>}
    {url && result && <div className="recorder-result">
      <audio controls src={url} aria-label="Your recording" />
      <dl>
        <div><dt>Format</dt><dd><code>{result.mimeType || 'not reported'}</code></dd></div>
        <div><dt>Size</dt><dd>{formatBytes(result.bytes)}</dd></div>
        <div><dt>Result</dt><dd>{result.completion}</dd></div>
      </dl>
      <a href={url} download={result.blob.name}>Download the file</a>
    </div>}
    <p className="recorder-note">The audio stays in this tab. Nothing is uploaded.</p>
  </section>;
}
