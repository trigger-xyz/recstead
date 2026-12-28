import { useEffect, useState } from 'react';
import type { RecordingResult } from 'recstead';
import { Button } from '@/components/ui/button';
import { hasSpeechModel, loadSpeechModel, transcribeInBrowser } from '@/lib/transcribe-in-browser';
import { Composer } from './composer.js';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} seconds`;

/** The chat box with a speech model in the browser. It asks before the download, and says how fast this device is. */
export function InBrowser({ disabled }: { disabled: boolean }) {
  const [model, setModel] = useState<'missing' | 'loading' | 'ready' | 'failed'>('missing');
  const [part, setPart] = useState(0);
  const [speed, setSpeed] = useState('');

  // The browser keeps the model, so nobody is asked twice.
  useEffect(() => { void hasSpeechModel().then(kept => { if (kept) setModel('ready'); }); }, []);

  async function load() {
    setPart(0);
    setModel('loading');
    try {
      await loadSpeechModel(setPart);
      setModel('ready');
    } catch (error) {
      console.error(error);
      setModel('failed');
    }
  }

  async function transcribe(recording: RecordingResult, signal: AbortSignal) {
    const start = performance.now();
    const text = await transcribeInBrowser(recording, signal);
    setSpeed(`Your device turned ${seconds(recording.activeMs)} of sound into text in ${seconds(performance.now() - start)}.`);
    return text;
  }

  if (model === 'ready') return <Composer transcribe={transcribe} disabled={disabled} note={speed} />;
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col items-start justify-center gap-4 p-6">
      {model === 'loading' ? (
        <>
          <p className="text-sm" role="status">{part < 1 ? 'Downloading the speech model' : 'Starting the speech model'}</p>
          <progress value={part} aria-label="Download of the speech model" className="h-2 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary" />
        </>
      ) : (
        <>
          <p className="text-sm" role="status">
            {model === 'failed' ? 'The download failed.' : 'Speech becomes text on your own device. That needs one download of about 85 MB.'}
          </p>
          <Button onClick={() => void load()}>{model === 'failed' ? 'Try again' : 'Download and try it'}</Button>
        </>
      )}
    </main>
  );
}
