---
title: navigator.mediaDevices is undefined, and how to fix it
description: The page did not come over HTTPS, or the code ran on the server. How to tell which, how to test on a phone, and what to check before you show a record button.
---

# navigator.mediaDevices is undefined

You call `getUserMedia()` to record, and get an error instead of a microphone. Every browser words it differently:

| Where | Message |
| --- | --- |
| Chromium and Node.js | `Cannot read properties of undefined (reading 'getUserMedia')` |
| Firefox | `can't access property "getUserMedia", navigator.mediaDevices is undefined` |
| WebKit | `undefined is not an object (evaluating 'navigator.mediaDevices.getUserMedia')` |

Look at where the message appears. If it is in the browser's console, [the page is not secure](#the-page-is-not-secure). If it is in the terminal of your server, [the code ran on the server](#the-code-ran-on-the-server).

## The page is not secure

Browsers offer the microphone only to pages that nobody could have changed on the way. Everywhere else, `navigator.mediaDevices` is missing. `MediaRecorder` exists on every page, so finding it tells you nothing. Chrome 158, Firefox 159 and WebKit 27.2 agree on all of these:

| The page | `navigator.mediaDevices` |
| --- | --- |
| `https://example.com` | Available |
| `http://localhost:3000` | Available |
| `http://127.0.0.1:3000` | Available |
| A file on your disk | Available |
| `http://example.com` | Undefined |
| `http://192.168.1.20:3000` | Undefined |
| An HTTPS page in a frame of an HTTP page | Undefined |

`window.isSecureContext` tells you which side a page is on.

On a live site, serve every page over HTTPS and redirect `http://` to it. On your own computer, use `localhost`.

### Testing on a phone

A development server also prints an address such as `http://192.168.1.20:3000`. A phone can open it, but the page is not secure, so it has no microphone. There are three ways around that:

- **A cable, for Android.** Chrome on your computer can [forward a port](https://developer.chrome.com/docs/devtools/remote-debugging/local-server) to the phone. The phone then opens your server as `localhost`.
- **HTTPS on the development server.** Run `npx next dev --experimental-https` for Next.js, or add [`@vitejs/plugin-basic-ssl`](https://github.com/vitejs/vite-plugin-basic-ssl) to Vite. The phone does not know the certificate, so it warns you before it opens the page.
- **A tunnel.** `cloudflared tunnel --url http://localhost:3000` gives your server a [public HTTPS address](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) without an account. Anyone who knows that address can open your server until you stop the command.

These come from the documentation of each tool. Our own checks do not run on phones.

## The code ran on the server

Node.js has had its own `navigator` since version 21, without `mediaDevices`. Code that runs while a page is rendered on the server therefore fails with the same message as in Chromium, which makes it look like a problem of the browser.

Frameworks also render client components on the server. In Next.js, `'use client'` does not prevent that. Ask for the microphone in an event handler or in an effect, because neither runs there:

```tsx
'use client';

import { useEffect, useRef, useState } from 'react';

export function RecordButton({ onStream, onProblem }: {
  onStream: (stream: MediaStream) => void;
  onProblem: (error: unknown) => void;
}) {
  const [asking, setAsking] = useState(false);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  // A call here would also run on the server.
  async function open() {
    setAsking(true);
    let stream: MediaStream | undefined;
    const turnOff = () => stream?.getTracks().forEach(track => track.stop());
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (shown.current) onStream(stream);
      // The user has left before they answered.
      else turnOff();
    } catch (error) {
      // If onStream failed, nobody else turns it off.
      turnOff();
      if (shown.current) onProblem(error);
    }
    setAsking(false);
  }

  return (
    <button type="button" disabled={asking} onClick={() => void open()}>
      Record
    </button>
  );
}
```

The [permission page](permission-errors.md) explains the errors that `onProblem` can receive. Whoever takes the stream also has to [turn the microphone off](microphone-stays-on.md).

## Check before you show the button

`typeof navigator !== 'undefined'` no longer tells a browser from a server. Check for the things you are going to use:

```ts
export const canRecord = () =>
  typeof navigator !== 'undefined' &&
  navigator.mediaDevices !== undefined &&
  typeof MediaRecorder !== 'undefined';
```

In React, do not call this while rendering. The server says no, the browser says yes, and React reports that the two do not match. `useSyncExternalStore` takes an answer for each of them:

```tsx
import { useSyncExternalStore } from 'react';

const neverChanges = () => () => {};

export const useCanRecord = () =>
  useSyncExternalStore(neverChanges, canRecord, () => false);
```

## With Recstead

You can import Recstead and render its hooks on a server. Nothing touches the microphone until `start()`, which rejects with `INSECURE_CONTEXT` if the page is not secure, and with `UNSUPPORTED_ENVIRONMENT` if there is no browser or it cannot record:

```tsx
'use client';

import { useRecorder } from 'recstead/react';

export function RecordButton() {
  const recorder = useRecorder();
  const recording = recorder.status === 'recording';
  const toggle = () => (recording ? recorder.stop() : recorder.start());

  return <>
    <button type="button" onClick={() => void toggle().catch(() => {})}>
      {recording ? 'Stop' : 'Record'}
    </button>
    {recorder.error?.code === 'INSECURE_CONTEXT' && (
      <p role="alert">Open this page over HTTPS to record.</p>
    )}
  </>;
}
```

[`getCapabilities()`](../guide/api.md#capabilities) answers the question before anybody presses the button. See [getting started](../guide/start.md).
