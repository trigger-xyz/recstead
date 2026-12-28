---
title: Getting started
description: Install Recstead, record in React or plain TypeScript, and send the recording to your server.
---

# Getting started

Recstead records the microphone in the browser and gives you the finished audio as a `Blob`.

<!--@include: ../../README.md#start-->

## Where it works

Recording needs a page served over HTTPS, or `localhost`, and a browser with `MediaRecorder`. Importing Recstead on a server is safe: nothing touches a browser API until you call `start()`.

The hooks need React 18.3.1 or newer.

## Next

- [Voice input](../components/voice-input.md): a finished microphone button for a chat box or text field
- [Voice recorder](../components/voice-recorder.md): a finished recorder for voice messages and notes
- [Integration guide](integration.md): who owns a recording, uploads, storage, navigation and failures
- [Record and transcribe](../recipes/transcribe.md): a Next.js route that turns speech into text
- [API reference](api.md): every option, command, state and error code
