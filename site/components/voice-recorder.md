---
title: Voice recorder for React and shadcn/ui
description: A React voice recorder for voice messages and notes. People record, pause, listen, and then send or discard. Installed with shadcn as source you own.
---

# Voice recorder

For voice messages, voice notes and forms. People record, pause, listen to what they said, and then send it or throw it away. Those who do not want to listen first send it while it still records.

<ComponentPreview name="voice-recorder" title="A conversation with voice messages" />

This site has no server, so a message you send only joins the preview. The audio stays in the page.

## Install

In a React app that uses [shadcn/ui](https://ui.shadcn.com/docs/installation):

```sh
npx shadcn@latest add trigger-xyz/recstead/voice-recorder
```

The command copies the component and its waveform into your project, and installs `recstead`. The files are yours to change, texts and icons included. They work with each library that shadcn can build on: Base UI, Radix, React Aria and UI SDK.

## Use it

Give `VoiceRecorder` a function that takes the recording. This example needs no server, and keeps the notes until the page is closed:

```tsx
'use client';

import { useState } from 'react';
import type { RecordingResult } from 'recstead';
import { useRecordingUrl } from 'recstead/react';
import { VoiceRecorder } from '@/components/voice-recorder';

export default function VoiceNotes() {
  const [notes, setNotes] = useState<RecordingResult[]>([]);

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 p-4">
      {notes.map((note, index) => <Note key={index} recording={note} />)}
      <VoiceRecorder onSave={note => setNotes(notes => [...notes, note])} />
    </main>
  );
}

function Note({ recording }: { recording: RecordingResult }) {
  const url = useRecordingUrl(recording);
  return url && <audio controls src={url} />;
}
```

To keep notes for longer without a server, [store their bytes in IndexedDB](../guide/integration.md#store-bytes-not-blobs-in-indexeddb).

## Send it to your server

`onSave` can return a promise. The recorder keeps the recording until the promise has settled. If it rejects, people can send the same recording again:

```tsx
<VoiceRecorder
  saveLabel="Send"
  onSave={async ({ blob }, signal) => {
    const form = new FormData();
    form.append('file', blob);
    const response = await fetch('/api/messages', {
      method: 'POST',
      body: form,
      signal,
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
  }}
/>
```

- `blob` is a file named after its real format: `recording.webm` in Chromium, `recording.ogg` in Firefox and `recording.m4a` in WebKit. Your server should [accept all three](../problems/recording-formats.md).
- The signal aborts the request when the user discards the recording or leaves the page.
- A request can fail after your server has stored the message. To avoid a second copy, [send an identifier](../guide/integration.md#upload-with-a-stable-identifier) with every attempt.

In a form with other fields, keep `blob` in state instead, and append it when the form is submitted.

## What people see

| Step | On the screen | They can |
| --- | --- | --- |
| Asking for the microphone | A spinner | Discard. If they allow the microphone afterwards, it is released at once |
| Recording | A waveform, the time and the limit | Pause, stop, discard, or send without listening first |
| Paused | "Paused. The microphone stays on." | Resume, stop, discard or send |
| Stopped | A player | Listen, send or discard |
| Three minutes have passed | The player, and why the recording ended | Listen, send or discard |
| Sending | A spinner on the button | Listen, or discard, which also stops the request |
| The request failed | "That did not work. The recording is still here: try again." | Send the same recording again |
| The microphone was unplugged | "The microphone was disconnected. You can still use what was recorded." | Listen, send or discard. The recording then has `completion: 'partial'` |
| The microphone is blocked | How to allow it | Try again |

A recording can end by itself just as somebody is about to click. So the buttons keep their order and their places within the recorder from the first second to the last, also in a narrow space, with a long text on the button and from right to left. A click that was meant for one of them does not land on another. A double click counts as one. Keyboard focus never gets lost.

Screen readers are told when a recording starts, pauses and ends, when it is sent or discarded, and about each problem. They are not told that it plays, because they would talk over it.

## In a dialog or a tab

In a dialog that has been closed, nobody would see that the microphone is on. So the recording ends when no part of the recorder has been visible for a second, and one that plays stops. The microphone goes off as soon as the browser has delivered the last sound, and the recording is there when people come back.

- **What counts as hidden:** a closed `<dialog>`, `display: none` and `visibility: hidden`. What only covers the recorder, moves it off the screen or makes it transparent does not count.
- **What loses the recording:** a page that removes the component. The microphone goes off at once then. The dialogs and tabs of shadcn/ui usually remove what they hide. React's `<Activity>` has the same effect, and in development with strict mode so has a `<Suspense>` boundary that shows its fallback.

## Props

| Prop | Meaning |
| --- | --- |
| `onSave` | Sends or stores a recording that the user has confirmed |
| `saveLabel` | The text on the button that confirms. "Save" by default |
| `disabled` | Prevents a new recording. One that is running can still be finished |
| `className` | For the element around the recorder |

The limits are constants in the file: `MAX_SECONDS` is three minutes, and `MAX_BYTES` is 4 MiB, because a Vercel function accepts 4.5 MB by default. For longer recordings raise both, and upload from the browser straight to your storage.

## Limits

- Browsers give a page the microphone only in a [secure context](../problems/no-media-devices.md), usually HTTPS or `localhost`. A frame needs `allow="microphone"`, and a `Permissions-Policy` header [must not forbid it](../problems/permission-errors.md#a-header-forbids-it).
- Chromium, Firefox and WebKit do not record MP3 or WAV. [Convert to WAV in the browser](../recipes/wav.md), or to MP3 on your server.
- The checks run in Chromium, Firefox and WebKit with generated audio. [Safari itself and mobile devices are not verified](../guide/testing.md#not-verified).

To write the words into a text field instead of keeping the audio, use [voice input](voice-input.md).
