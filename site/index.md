---
layout: home
markdownStyles: false
title: Microphone recording for React and TypeScript
---

<main class="landing">

<div class="intro">
<div class="pitch">
<h1>Microphone<br> recording for<br> the web<span>.</span></h1>

For React, Next.js and plain TypeScript. You get a file you can play back, and the microphone goes off when people stop or leave the page.

<div class="intro-actions">
<a class="start-link" href="./guide/start">Get started <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 10h15m-6-6 6 6-6 6"/></svg></a>
<InstallCommand />
</div>
</div>

<RecorderDemo />
</div>

<div class="vp-doc">
<section class="chapter">
<div class="description">

<div class="section-label">Quick start</div>

## A recorder in one component

Start and stop with one button. Play the recording back as soon as the file is ready. Recstead releases the microphone when you stop or leave the page.

The page needs HTTPS or `localhost`, and a recording should start with a click.

The TypeScript core has no dependencies. The hooks work with React 18 and 19.

[Read the guide →](./guide/start.md)

</div>
<div class="sample">

::: code-group

```tsx [React]
'use client';

import { useRecorder, useRecordingUrl } from 'recstead/react';

export function VoiceRecorder() {
  const recorder = useRecorder();
  const url = useRecordingUrl(recorder.result);
  const { status } = recorder;
  const recording = status === 'recording';
  // The browser asks for the microphone, or turns it on.
  const waiting = status === 'acquiring' || status === 'initializing';
  // It may still be asking after a cancel. Nothing starts before the answer.
  const asking = recorder.permissionPending && !waiting;
  const busy = asking || status === 'stopping' || status === 'finalizing';
  const problem = asking
    ? "Answer the browser's microphone request first."
    : recorder.error?.message;

  async function press() {
    if (busy) return;
    try {
      if (recording) await recorder.stop();
      else if (waiting) await recorder.cancel();
      else await recorder.start();
    } catch {
      // A failure is in recorder.error. A cancelled start ends here too.
    }
  }

  return (
    <div>
      <button
        type="button"
        aria-disabled={busy}
        // A double click, or Enter held down, would end what has just begun.
        onClick={event => {
          if (event.detail < 2) void press();
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
      >
        {recording ? 'Stop' : waiting ? 'Cancel' : 'Record'}
      </button>
      {problem && <p role="alert">{problem}</p>}
      {url && <audio controls src={url} />}
    </div>
  );
}
```

```ts [TypeScript]
import { createRecorder, isRecorderFailure } from 'recstead';

const recorder = createRecorder();

/** Returns what to tell the user if it cannot start. */
export async function record() {
  try {
    await recorder.start();
    return '';
  } catch (error) {
    if (!isRecorderFailure(error)) throw error;
    // Discarded while the browser was still asking: nothing went wrong.
    return error.code === 'CANCELLED' ? '' : error.message;
  }
}

export const finish = () => recorder.stop();
export const discard = () => recorder.cancel();

// When you leave the page:
export const close = () => recorder.dispose();
```
:::

</div>
</section>
<section class="chapter">
<div class="description">

<div class="section-label">Components</div>

## Ready to use with shadcn/ui

Add a microphone to an existing form or chat. The component files go into your project, where you can change them.

[Explore the components →](./components/index.md)

</div>
<div class="choices">

### [Voice input for a chat box](./components/voice-input.md)

Turn speech into editable text, on [your server](./recipes/transcribe.md) or [in the browser](./recipes/transcribe-in-browser.md).

<ComponentPicture name="voice-input" alt="A chat box with a microphone button. While someone speaks, a waveform moves and a clock counts. Then the words appear in the text field." />

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-input
```

### [Voice recorder](./components/voice-recorder.md)

Record a voice message, pause and listen. Send it or discard it.

<ComponentPicture name="voice-recorder" still :width="544" :height="58" alt="A recording in progress: a stop button, a waveform, the time, and buttons to pause, discard and send." />

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-recorder
```

</div>
</section>
<section class="chapter">
<div class="description">

<div class="section-label">Browser behavior</div>

## What goes wrong with MediaRecorder

Browsers differ in what they record, and leave some things out. Here’s what Recstead handles for you.

[Browse recording problems →](./problems/index.md)

</div>
<div class="choices fixes">

### [The player shows no length](./problems/no-duration.md)

Browsers leave the duration and index out of WebM recorded in chunks. Recstead adds both, within your limits for size and time, so players can seek.

### [Firefox WebM won’t play in Chrome](./problems/firefox-webm.md)

Recstead repairs the missing index in Firefox WebM files. You can also fix files you already have.

### [The microphone stays on](./problems/microphone-stays-on.md)

Stopping a recorder leaves the microphone running. Recstead releases it even if permission arrives after you cancel.

### [The server refuses the file](./problems/recording-formats.md)

The format depends on the browser. Recstead gives you the type that the browser reports, and a matching file name.

### [The end is missing](./guide/api.md)

The last chunk arrives after the browser’s `stop()` returns. Recstead waits for it and marks interrupted recordings as partial.

### [The browser refuses access](./problems/permission-errors.md)

A blocked microphone, a missing device and an insecure page each have a distinct error code.

</div>
</section>
<section class="chapter">
<div class="description">

<div class="section-label">Testing</div>

## Tested in three browser engines

[See the checks and limits →](./guide/testing.md)

</div>
<div class="coverage">

The tests record, play, decode and upload generated audio in Chromium, Firefox and WebKit through Playwright. They also run in Google Chrome.

They don’t cover physical microphones, real permission prompts, Safari itself or mobile devices.

[Try the browser test →](./problems/browser-test.md)

</div>
</section>
<nav class="next-links" aria-label="Explore Recstead">

[Run the demo](./demo.md)
[Browse recipes](./recipes/index.md)
[Compare libraries](./compare/react-audio-recorders.md)
[View on GitHub](https://github.com/trigger-xyz/recstead)

</nav>
</div>
</main>

<SiteFooter />
