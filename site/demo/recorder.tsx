import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { getCapabilities, type RecorderStatus } from 'recstead';
import { useRecorder, useRecordingTime, useRecordingUrl } from 'recstead/react';
import { canStart, canStop, errorMessage, formatBytes } from '../../examples/shared/recording.js';
import { Waveform } from './waveform.js';

const LIMIT_MS = 120_000;

/** What the microphone is doing. The track is live from the grant until the session ends. */
const MICROPHONE: Record<RecorderStatus, string> = {
  idle: 'Microphone off', acquiring: 'Waiting for your permission', initializing: 'Microphone on', recording: 'Microphone on',
  paused: 'Microphone on, paused', stopping: 'Microphone on, finishing', finalizing: 'Microphone off',
  ready: 'Microphone off', failed: 'Microphone off', disposed: 'Microphone off',
};

function clock(ms: number): string {
  const tenths = Math.floor(ms / 100);
  return `${String(Math.floor(tenths / 600)).padStart(2, '0')}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

export function RecorderDemo() {
  const recorder = useRecorder({ maxActiveMs: LIMIT_MS });
  const url = useRecordingUrl(recorder.result);
  const elapsed = useRecordingTime(recorder);
  const [message, setMessage] = useState('');
  // On the server this renders the recorder as it looks at first.
  const [supported] = useState(() => { const found = getCapabilities(); return typeof window === 'undefined' || (found.mediaRecorder && found.microphone); });
  const { status, result } = recorder;
  const primary = useRef<HTMLButtonElement>(null);
  const last = useRef({ touch: -Infinity, click: -Infinity });
  const running = canStop(status);
  const blocked = !running && (recorder.permissionPending || !canStart(status));

  function run(action: () => Promise<unknown>): void {
    setMessage('');
    void action().catch(error => setMessage(errorMessage(error)));
  }

  // A browser may keep a page that was left, for the way back. It does not go on listening there.
  const listening = running || status === 'stopping';
  useEffect(() => {
    if (!listening) return;
    const leave = () => { void recorder.cancel().catch(() => {}); };
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, [listening, recorder.cancel]);

  if (!supported) return <p className="recorder-note">This browser, or this page’s address, does not allow microphone recording.</p>;

  const pausable = status === 'recording' || status === 'paused';
  // While Enter is held down it presses a button again and again. The search can also hand over the focus with the key still down.
  const pressOnce = (event: KeyboardEvent) => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); };
  /** Whether this is the second half of a double click. In WebKit and Firefox, two quick taps are two single clicks. */
  const again = ({ detail, timeStamp: now }: MouseEvent): boolean => {
    const { touch, click } = last.current;
    last.current.click = now;
    return detail > 1 || (now - touch < 500 && now - click < 500);
  };
  return <section className="recorder" aria-label="Recorder" onKeyDownCapture={pressOnce}>
    <div className="machine">
      <div className="display">
        <div className="readout">
          <p className={`recorder-microphone ${pausable ? 'on' : ''}`} role="status">{MICROPHONE[status]}</p>
          <p className="recorder-clock" aria-label="Recording time">{clock(elapsed)}</p>
        </div>
        <Waveform status={status} stream={recorder.getAnalysisStream} />
        <div className="ruler" aria-hidden="true" />
      </div>
      <div className="recorder-actions">
        {/* One button that changes its name keeps keyboard focus where it is. A double click on it counts as one. */}
        <button ref={primary} className="primary" aria-disabled={blocked} onTouchEnd={({ timeStamp }) => { last.current.touch = timeStamp; }}
          onClick={event => { if (!again(event) && !blocked) run(running ? recorder.stop : () => recorder.start()); }}>
          <span className={running ? 'stop' : 'circle'} aria-hidden="true" />
          {running ? 'Stop' : result ? 'Record again' : 'Record'}
        </button>
        <button disabled={!pausable} aria-label={status === 'paused' ? 'Resume' : 'Pause'} title={status === 'paused' ? 'Resume' : 'Pause'} onClick={() => run(status === 'paused' ? recorder.resume : recorder.pause)}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d={status === 'paused' ? 'M6 3l14 9-14 9z' : 'M5 4h5v16H5zm9 0h5v16h-5z'} />
          </svg>
        </button>
        <button disabled={!running && !result} aria-label="Discard" title="Discard" onClick={() => { run(recorder.cancel); primary.current?.focus(); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 6h16M9 6V3h6v3m3 0-1 14H7L6 6m4 4v6m4-6v6" />
          </svg>
        </button>
        <div className="speaker" aria-hidden="true" />
      </div>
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
  </section>;
}
