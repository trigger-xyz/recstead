---
title: Getting started
description: Install Recstead, record in React or plain TypeScript, and send the recording to your server.
---

# Getting started

Recstead records the microphone in the browser and gives you the finished audio as a `Blob`.

<!--@include: ../../README.md#start-->

## Where it works

Recording needs a [secure context](../problems/no-media-devices.md), usually HTTPS or `localhost`, and a browser with `MediaRecorder`. Importing Recstead on a server is safe: nothing touches a browser API until you call `start()`.

The hooks need React 18 or 19. The package also fits projects that are not new: it has CommonJS files, so Jest loads it [without settings](../recipes/testing.md), and its types work from TypeScript 4.5 on.

## With a coding agent

```sh
npx skills add trigger-xyz/recstead
```

This gives your agent a short guide: which part to use for what, how the browsers differ, and how to test without a microphone. Every page is also there [as Markdown](https://trigger-xyz.github.io/recstead/llms.txt).

## Next

- [Voice input](../components/voice-input.md): a finished microphone button for a chat box or text field
- [Voice recorder](../components/voice-recorder.md): a finished recorder for voice messages and notes
- [Integration guide](integration.md): who owns a recording, uploads, storage, navigation and failures
- [Record and transcribe](../recipes/transcribe.md): a Next.js route that turns speech into text
- [Speech to text in the browser](../recipes/transcribe-in-browser.md): the same without a server, on the visitor's device
- [Voice input for assistant-ui](../recipes/assistant-ui.md): an adapter that turns on its microphone button
- [Vue and Nuxt](../recipes/vue.md): one composable, and a recorder made with it
- [API reference](api.md): every option, command, state and error code
- [Moving from another library](../compare/react-audio-recorders.md): how the React recorders compare, and replacements with the same interface
