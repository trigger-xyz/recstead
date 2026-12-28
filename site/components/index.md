---
title: Recording components for React
description: Choose a shadcn component for editable text or recorded audio. Try both in your browser.
pageClass: directory
---

# Recording components

Both components install as source with shadcn. You can try each one on its page.

## [Voice input](./voice-input.md)

Add a microphone to a text field. People can correct the words before they send them. Choose [a server route](../recipes/transcribe.md) or [transcription in the browser](../recipes/transcribe-in-browser.md).

<ComponentPicture name="voice-input" alt="A chat box with a microphone button. While someone speaks, a waveform moves and a clock counts. Then the words appear in the text field." />

## [Voice recorder](./voice-recorder.md)

Keep the audio for a message or note. People can pause, listen, send or discard the recording. If sending fails, they can try again with the same file.

<ComponentPicture name="voice-recorder" still :width="544" :height="58" alt="A recording in progress: a stop button, a waveform, the time, and buttons to pause, discard and send." />

## [Build your own](../guide/start.md)

Use the React hooks or the TypeScript core to control recording from your own interface.
