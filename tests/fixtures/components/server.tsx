// check-consumers.mjs compiles this with the types of React 18, and runs it there as a server would.
import { renderToString } from 'react-dom/server';
import { useRecorder } from 'recstead/react';
import { VoiceInput } from '@/components/voice-input';
import { VoiceRecorder } from '@/components/voice-recorder';
import { useSilence } from '@/hooks/use-silence';

function HandsFree() {
  const recorder = useRecorder();
  useSilence(recorder, () => {});
  return <p>{recorder.status}</p>;
}

console.log(renderToString(<>
  <VoiceInput onTranscript={() => {}} />
  <VoiceRecorder onSave={() => {}} />
  <HandsFree />
</>));
