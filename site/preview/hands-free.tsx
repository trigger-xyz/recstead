import { useRecorder, useRecordingUrl } from 'recstead/react';
import { Button } from '@/components/ui/button';
import { useSilence } from '@/hooks/use-silence';

/** A recorder that stops by itself when nobody has spoken for two seconds. */
export function HandsFree() {
  const recorder = useRecorder({ maxActiveMs: 60_000 });
  const url = useRecordingUrl(recorder.result);
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());
  useSilence(recorder, () => void recorder.stop().catch(() => {}));

  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col items-start justify-center gap-4 p-6">
      <p className="text-sm" role="status">
        {recording ? 'Recording. It ends when you are quiet for two seconds.'
          : recorder.error ? recorder.error.message
          : recorder.result ? 'The recording has ended. Listen to it, or make another.' : 'Press Record and say something. You do not have to press Stop.'}
      </p>
      <Button onClick={() => void toggle().catch(() => {})}>{recording ? 'Stop' : 'Record'}</Button>
      {url && <audio controls src={url} aria-label="Your recording" className="h-10 w-full" />}
    </main>
  );
}
