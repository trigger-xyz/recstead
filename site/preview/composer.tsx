import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { VoiceInput, type VoiceInputProps } from '@/components/voice-input';

/** A chat's text field with voice input: the transcript joins what is already typed, and only Send sends. */
export function Composer({ note, ...options }: Pick<VoiceInputProps, 'transcribe' | 'disabled'> & { note?: string }) {
  const [draft, setDraft] = useState('');
  const [sent, setSent] = useState<string[]>([]);

  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-end gap-3 p-3">
      <p className="text-sm">{note || 'Press the microphone and tell me something.'}</p>
      <ul className="flex flex-col items-end gap-2" aria-label="Sent messages">
        {sent.map((text, index) => (
          <li key={index} className="max-w-[85%] rounded-2xl bg-muted px-3 py-2 text-sm wrap-anywhere">{text}</li>
        ))}
      </ul>
      <form
        className="rounded-2xl border bg-background p-2 focus-within:border-ring"
        onSubmit={event => {
          event.preventDefault();
          if (!draft.trim()) return;
          setSent(messages => [...messages, draft.trim()]);
          setDraft('');
        }}
      >
        <textarea
          aria-label="Message"
          placeholder="Message"
          rows={2}
          className="block w-full resize-none bg-transparent px-2 py-1 text-base outline-none placeholder:text-muted-foreground"
          value={draft}
          onChange={event => setDraft(event.target.value)}
        />
        <div className="flex flex-wrap items-center justify-end gap-1">
          <VoiceInput
            {...options}
            onTranscript={text => setDraft(draft.trim() ? `${draft.trimEnd()} ${text}` : text)}
          />
          <Button type="submit" disabled={!draft.trim()}>Send</Button>
        </div>
      </form>
    </main>
  );
}
