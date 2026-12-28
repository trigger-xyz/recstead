---
title: Voice input for shadcn/ui Prompt Input
description: Add a microphone button to the Prompt Input of shadcn/ui or to its chatbot template, with a transcription route for the AI SDK. It can also replace SpeechInput of AI Elements.
---

# Voice input for shadcn/ui Prompt Input

[Prompt Input](https://ui.shadcn.com/docs/ai-elements/base/prompt-input) is the chat box of shadcn/ui. With the [voice input component](../components/voice-input.md), people can speak into it. The words go into the text field, where they can still be corrected before the message is sent.

<ComponentPicture name="shadcn-chat" still :width="624" :height="112" alt="The chat box of the shadcn/ui chatbot template while someone speaks. Between the choice of the model and the send button are a waveform, the time, and the buttons to cancel and to insert the text." />

This page adds it to your own Prompt Input, to the [chatbot template](https://github.com/shadcn-ui/chatbot-template), and to a chat with the older AI Elements.

## Install

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
npx shadcn@latest add trigger-xyz/recstead/transcribe-route-ai-sdk
```

If the first command asks whether to overwrite `button.tsx`, answer no. The component takes the look of the button you have.

The second command adds the route `/api/transcribe` for Next.js. It gives the recording to `gpt-transcribe` through the [AI SDK](https://ai-sdk.dev), in version 7.0.128 or newer, and Vercel's [AI Gateway](https://vercel.com/docs/ai-gateway). That cost USD 0.0045 per minute in December 2026. On Vercel the route needs no key, only [credit for the gateway](https://vercel.com/docs/ai-gateway/pricing). Elsewhere, put a key of the AI Gateway in `AI_GATEWAY_API_KEY`, in `.env.local`.

To use your own OpenAI key instead, [take the other route](transcribe.md). To do without a server, [let the browser turn speech into text](transcribe-in-browser.md).

::: warning Protect the route
Anyone who can call `/api/transcribe` spends your credit. Check who the user is, and limit how often they can call it, before you deploy.
:::

## In your Prompt Input

`VoiceInput` goes in front of the send button. This is a complete chat box, with the additions highlighted. If your project does not have shadcn's Input Group yet, add it with `npx shadcn@latest add input-group`.

```tsx {5,15,16,45-48}
'use client';

import { useState } from 'react';
import { ArrowUpIcon } from 'lucide-react';
import { VoiceInput } from '@/components/voice-input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group';

export function PromptInput({ onSend }: { onSend(text: string): void }) {
  const [text, setText] = useState('');
  const insert = (words: string) =>
    setText(text => `${text} ${words}`.trim());

  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        if (!text.trim()) return;
        onSend(text);
        setText('');
      }}
    >
      <InputGroup>
        <InputGroupTextarea
          aria-label="Message"
          className="p-3"
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <InputGroupAddon align="block-end">
          <VoiceInput
            className="ms-auto [&_button]:rounded-full"
            onTranscript={insert}
          />
          <InputGroupButton
            type="submit"
            size="icon-sm"
            variant="default"
            className="rounded-full"
            aria-label="Send"
            disabled={!text.trim()}
          >
            <ArrowUpIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
```

Add to the current text, as `insert` does here. People go on typing while a recording is transcribed. If your project uses React Aria, write `isDisabled` in place of `disabled`.

If the row also has buttons for attachments or a menu for the model, it gets crowded on a phone. Let the row wrap, and keep the microphone and the send button together:

```tsx
<InputGroupAddon align="block-end" className="flex-wrap">
  {/* Your other buttons and menus */}
  <div className="flex grow items-center justify-end gap-2">
    <VoiceInput onTranscript={insert} />
    {/* Your send button */}
  </div>
</InputGroupAddon>
```

Where there is no room beside the others, these two then take a line of their own while people record.

## In the chatbot template

The template needs a change in one file, `components/prompt-form.tsx`. Import the component:

```tsx
import { VoiceInput } from '@/components/voice-input';
```

Then replace the whole `InputGroupAddon`. This is the row from above, with the template's buttons:

```tsx {1,7-12,34}
<InputGroupAddon align="block-end" className="flex-wrap">
  <ModelSelect
    models={models}
    value={model}
    onValueChange={onModelChange}
  />
  <div className="flex grow items-center justify-end gap-2">
    <VoiceInput
      onTranscript={(text) =>
        setInput((input) => `${input} ${text}`.trim())
      }
    />
    {isBusy ? (
      <InputGroupButton
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label="Stop generating"
        onClick={onStop}
      >
        <SquareIcon />
      </InputGroupButton>
    ) : (
      <InputGroupButton
        type="submit"
        size="icon-sm"
        variant="default"
        aria-label="Send message"
        disabled={!input.trim()}
      >
        <ArrowUpIcon />
      </InputGroupButton>
    )}
  </div>
</InputGroupAddon>
```

## With the older AI Elements

The [AI Elements from Vercel](https://elements.ai-sdk.dev) have moved to shadcn/ui, which has built them anew. What you copied before keeps working. In the older `PromptInput`, the voice input goes into the footer:

```tsx
<PromptInputFooter>
  <VoiceInput className="ms-auto" onTranscript={insert} />
  <PromptInputSubmit />
</PromptInputFooter>
```

This `insert` is the one from above, if you keep the text in a state of your own and give it to `PromptInputTextarea` as `value`. In a chat inside `PromptInputProvider`, the provider keeps the text. Put this component into the footer instead:

```tsx
export function PromptVoiceInput() {
  const { textInput } = usePromptInputController();
  return (
    <VoiceInput
      className="ms-auto"
      onTranscript={words =>
        textInput.setInput(`${textInput.value} ${words}`.trim())
      }
    />
  );
}
```

### Instead of `SpeechInput`

shadcn/ui lists `SpeechInput` among the [elements without a replacement](https://ui.shadcn.com/docs/ai-elements#elements-without-a-replacement). `VoiceInput` can take its place, but it works in a different way:

| | `SpeechInput` | `VoiceInput` |
| --- | --- | --- |
| Where the text comes from | The browser's own speech recognition. In a browser without it, your speech service, if you pass `onAudioRecorded` | Your speech service or a model in the browser, whichever browser it is |
| The words appear | Phrase by phrase while people speak. From your service, after the recording | After the recording |
| Who hears it | [A web service by default](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API) in some browsers | Your server and the speech service, or nobody else |
| You pay | Nothing for the browser's recognition. Your service costs what it costs | For each minute, or nothing in the browser |
| If something fails | The button says nothing | It says what happened. After a failed request, people can try again with the same recording |

If the words have to appear while people speak, keep `SpeechInput`. Otherwise, these props change:

- `onTranscriptionChange` becomes `onTranscript`.
- `onAudioRecorded` becomes `transcribe`, which gets the audio as `blob` in its first argument. With the route from above you need neither.
- `lang` is gone, because `gpt-transcribe` finds out the language. To name the languages you expect, add `providerOptions: { openai: { languages: ['en', 'de'] } }` to the call of `transcribe` in the route.
- The props of `Button` are gone too. The button is in `voice-input.tsx`, where you can change it.

## Limits

The [limits of the voice input](../components/voice-input.md#limits) apply here too: a recording ends after three minutes, and browsers give the microphone only to pages on HTTPS and on `localhost`.
