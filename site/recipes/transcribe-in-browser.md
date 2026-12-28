---
title: Speech to text in the browser with Whisper
description: Turn a microphone recording into text on the visitor's own device, with Whisper in a web worker. No server, no API key, no price per minute. For React, Next.js and plain TypeScript.
---

# Speech to text in the browser with Whisper

A speech model can run in the browser itself. The recording stays on the device, there is no API key to protect, and nobody pays by the minute. In return, people download 85 MB once and wait two seconds or more for the text, and a small model makes more mistakes than a large one on a server.

<ComponentPreview name="transcribe-in-browser" title="Voice input that recognizes speech on this device" />

The preview asks other servers for nothing until you press the button. Then the model comes from Hugging Face, and the program for it from jsDelivr. Your recording stays in the page.

## Install

In a project with [shadcn/ui](https://ui.shadcn.com/docs/installation):

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
npx shadcn@latest add trigger-xyz/recstead/transcribe-in-browser
```

The first command adds a [microphone button](../components/voice-input.md). The second puts two files into `lib`: a function for your page, and the worker that runs the model beside it. It also installs [Transformers.js](https://huggingface.co/docs/transformers.js), which takes 500 MB in `node_modules`. Your visitors get 7 MB of that if your server compresses WebAssembly, and 27 MB if it does not.

On Linux the installation fetches another 236 MB for NVIDIA cards, which a web page cannot use. Set `ONNXRUNTIME_NODE_INSTALL=skip` where you build, such as on Vercel or GitHub.

Without shadcn, install `recstead` and `@huggingface/transformers`, and copy [transcribe-in-browser.ts](https://github.com/trigger-xyz/recstead/blob/main/registry/transcribe-in-browser.ts) and [speech-worker.ts](https://github.com/trigger-xyz/recstead/blob/main/registry/speech-worker.ts) into one folder. They work with Vite, and with Next.js on Turbopack and on webpack.

## Use it

Give the function to the voice input:

```tsx
<VoiceInput onTranscript={insert} transcribe={transcribeInBrowser} />
```

The first recording waits for the download. After that the browser has the model, also on the next visit.

The function takes any sound that the browser can play, so it also transcribes a file:

```ts
const text = await transcribeInBrowser({ blob: file });
```

## Ask before the download

The model has 80 MB, and the program that runs it 5 MB or more. That can be expensive on a phone. This version asks first, and shows how far the download is:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { VoiceInput } from '@/components/voice-input';
import {
  hasSpeechModel,
  loadSpeechModel,
  transcribeInBrowser,
} from '@/lib/transcribe-in-browser';

export default function PrivateComposer() {
  const [draft, setDraft] = useState('');
  const [model, setModel] = useState('missing');
  const [part, setPart] = useState(0);
  const insert = (text: string) =>
    setDraft(draft => `${draft} ${text}`.trim());

  // Whoever has downloaded the model before is not asked again.
  useEffect(() => {
    void hasSpeechModel().then(kept => {
      if (kept) setModel('ready');
    });
  }, []);

  async function load() {
    setModel('loading');
    try {
      await loadSpeechModel(setPart);
      setModel('ready');
    } catch {
      setModel('failed');
    }
  }

  return (
    <form className="mx-auto max-w-xl rounded-xl border p-2">
      <textarea
        aria-label="Message"
        className="w-full resize-none p-2"
        value={draft}
        onChange={event => setDraft(event.target.value)}
      />
      <div className="flex justify-end">
        {model === 'ready' ? (
          <VoiceInput onTranscript={insert} transcribe={transcribeInBrowser} />
        ) : model === 'loading' ? (
          <progress value={part} aria-label="Downloading the speech model" />
        ) : (
          <button type="button" onClick={() => void load()}>
            {model === 'failed'
              ? 'The download failed. Try again'
              : 'Turn on voice input (85 MB)'}
          </button>
        )}
      </div>
    </form>
  );
}
```

`hasSpeechModel` says no until the whole model is there, so somebody whose download broke off can start it again. It then goes on with the file that was missing. A download that stands still for five minutes counts as failed.

## What the worker takes care of

Transformers.js runs Whisper with three lines of code. With its defaults we met three problems, and `speech-worker.ts` solves them. It does not need Recstead, so you can use it with your own recorder.

**It takes everything for English.** A German recording came back as bad English. The worker lets the model find out the language. If a single word fits several languages, the browser's own gets a small advantage.

**It invents sentences.** From silence and noise we got "you", "1.5%", and in German "That is a very tasty feeling." The model knows better: its first step says how likely it is that nobody speaks. The library ignores that. The worker reads it and returns an empty text, and the voice input says "No speech was heard." This rule of thumb was right for silence, noise and typing. Other sounds can still become a word: a rising tone gave us "Oh".

**It loses parts of long recordings.** The model hears 30 seconds at a time, and by default the library drops the rest. With `chunk_length_s` it cuts the recording into pieces that overlap, and joins them where the words agree. Where they do not, whole sentences go missing. The worker cuts at the quietest moment between 20 and 30 seconds instead, and joins nothing. In readings that last longer than 30 seconds, the library lost 116 of 693 passages with that option, and the worker 3.

It also stops a model that repeats itself. `transcribe-in-browser.ts` puts several recordings in a queue, and ends the worker after five minutes without one, which gives the memory back.

## How good it is

We measured this and the times below once, in December 2026. This is the share of words that were wrong in 439 readings by 48 people:

| Language | whisper-base, 80 MB | whisper-small, 250 MB |
| --- | ---: | ---: |
| English | 5% | 4% |
| Spanish | 15% | 7% |
| French | 27% | 13% |
| Portuguese | 28% | 18% |
| German | 28% | 15% |
| Italian | 37% | 24% |

You get the first one. If your users speak one of the other five languages, take the second: write `whisper-small` in place of `whisper-base` in `MODEL`, at the top of `transcribe-in-browser.ts`. For a language that is not in the table, try both. If everybody speaks the same language, name it in `LANGUAGE`, right below.

The readings are from [LibriSpeech](https://huggingface.co/datasets/openslr/librispeech_asr) and [Multilingual LibriSpeech](https://huggingface.co/datasets/facebook/multilingual_librispeech), which are available under CC BY 4.0. People read old books there, so your numbers will differ.

## How fast it is

The time until the text is there, on a Mac with an M5 Pro:

| Recording | whisper-base | whisper-small |
| --- | ---: | ---: |
| Up to 30 seconds | 2 to 3 seconds | 8 to 12 seconds |
| 40 seconds | 6 seconds | 20 seconds |

Chrome and WebKit need about the same time. A slower computer needs longer. The preview above says how long yours takes.

### With the graphics card

If you change `WEBGPU` in `transcribe-in-browser.ts` to `true`, half of the model runs on the graphics card, in browsers that can do it. The others go on as before.

| Recording | whisper-base | whisper-small |
| --- | ---: | ---: |
| A sentence | 0.4 seconds | 1.4 seconds |
| 40 seconds | 2 seconds | 7 seconds |
| Download | 100 MB | 340 MB |

We have tried one graphics card, that of the M5 Pro, in Chrome and WebKit. In 39 readings the text was as good as without it. Try it on your users' computers before you rely on it.

## What leaves the browser

Nothing that people say. Their browser does ask huggingface.co for the model, which sees their IP address like every server. To avoid that, serve the seven files yourself:

```sh
model=whisper-base
for file in config.json generation_config.json preprocessor_config.json \
  tokenizer.json tokenizer_config.json onnx/encoder_model_quantized.onnx \
  onnx/decoder_model_merged_quantized.onnx; do
  curl --fail --location --create-dirs --output "public/models/$model/$file" \
    "https://huggingface.co/onnx-community/$model/resolve/main/$file"
done
```

and name their folder in `transcribe-in-browser.ts`:

```ts
const MODEL = '/models/whisper-base/';
```

With `WEBGPU`, download `onnx/encoder_model_fp16.onnx` as well.

### With a Content-Security-Policy

If your site sends this header, it needs these two directives, together with what you have there already:

```text
script-src 'self' 'wasm-unsafe-eval';
connect-src 'self' https://huggingface.co https://*.hf.co;
```

The first one lets WebAssembly run. The second one is for the model. If you serve the files yourself, `'self'` is enough there.

## Other ways to get text

| | On this page | Web Speech API | [A route on your server](transcribe.md) |
| --- | --- | --- | --- |
| Who hears it | Nobody else | [A web service by default](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API) in some browsers | Your server, and the speech service |
| Browsers | Chromium, Firefox and WebKit | Chrome, Safari and, on computers, [Firefox since version 160](https://www.firefox.com/en-US/firefox/160.0/releasenotes/). In Edge it [fails on some computers](https://github.com/mdn/browser-compat-data/issues/22126) | All |
| The words appear | After the recording | While people speak | After the recording |
| Before the first use | A download of 85 MB | Nothing, or a language pack for recognition on the device | Nothing |
| You pay | Nothing | Nothing | For each minute |

Take the route if you need the best text, or if your users have phones. Take the browser's own recognition if words have to appear while people speak, and its limits fit your users.

## Limits

- We have not tested phones. The page needed up to 700 MB of memory in Chrome and 900 MB in WebKit. On iPhones and iPads, [Whisper has made pages crash](https://github.com/huggingface/transformers.js/issues/1242).
- The oldest engine that we have tried is WebKit 18.2, from December 2024.
- A private window in WebKit forgets the model a few seconds after the worker has ended, such as five minutes after the last recording. The next one downloads it again.
- If a user cancels while the text is on its way, the worker ends, because the model cannot stop in the middle. The next recording takes about a second longer.
