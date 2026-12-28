import { useState } from 'react';
import type { RecordingResult } from 'recstead';
import { useRecordingUrl } from 'recstead/react';
import { VoiceRecorder, type VoiceRecorderProps } from '@/components/voice-recorder';

/** A conversation of voice messages. A message joins it once `deliver` has finished. */
export function Messages({ deliver, label, disabled }: { deliver: VoiceRecorderProps['onSave']; label: string; disabled: boolean }) {
  const [messages, setMessages] = useState<RecordingResult[]>([]);

  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-end gap-3 p-3">
      <p className="text-sm">Leave me a voice message.</p>
      <ul className="flex flex-col items-end gap-2" aria-label="Sent messages">
        {messages.map((message, index) => <Message key={index} recording={message} />)}
      </ul>
      <div className="rounded-2xl border bg-background p-2">
        <VoiceRecorder
          saveLabel={label}
          disabled={disabled}
          onSave={async (message, signal) => {
            await deliver(message, signal);
            setMessages(messages => [...messages, message]);
          }}
        />
      </div>
    </main>
  );
}

function Message({ recording }: { recording: RecordingResult }) {
  const url = useRecordingUrl(recording);
  return <li className="max-w-full">{url && <audio controls src={url} aria-label="Voice message" className="h-10 max-w-full" />}</li>;
}
