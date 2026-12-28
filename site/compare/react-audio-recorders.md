---
title: React audio recorder libraries compared
description: Recstead, react-media-recorder, react-voice-visualizer and react-audio-voice-recorder, measured in three browsers. Which work with React 19 and Next.js, what they record, and whether the microphone goes off.
---

# React audio recorders compared

We make one of these, so do not take our word for it. [The script](https://github.com/trigger-xyz/recstead/blob/main/scripts/compare-recorders.mjs) behind this table installs the others from npm, takes Recstead from its repository, and prints what it finds. This is from 23 December 2026, in Chrome 158, Firefox 159 and Playwright's WebKit 27.2. All three gave the same answers.

| | Recstead | react-media-recorder | react-voice-visualizer | react-audio-voice-recorder |
| --- | --- | --- | --- | --- |
| Version | 1.0.0 | 1.7.2 | 2.1.0 | 2.2.0 |
| Released | New | August 2025 | March 2026 | September 2023 |
| React 19 | Yes | Yes | Yes | [No](react-audio-voice-recorder.md) |
| Renders on a server | Yes | [No](react-media-recorder.md) | Hook only | Yes |
| Microphone off after a stop | Yes | Yes | Yes | Yes |
| Off after leaving | Yes | **No** | **No** | **No** |
| Off if allowed after leaving | Yes | **No** | **No** | **No** |
| Real file type by default | Yes | **No** | Yes | Yes |
| A refusal gives | A code | A code | An error, briefly | An error |
| Camera, screen | No | Yes | No | No |
| Waveform | [Yes](../components/voice-input.md#the-waveform-alone) | No | Yes | Small |
| Compressed | 10 KB | 76 KB | 9 KB | 3 KB |

- **React 19:** `react-audio-voice-recorder` does not start with it. Its other answers are from React 18.
- **Leaving** means that the component is removed while it records, as when somebody follows a link in your app. The browser then goes on to show that the page uses the microphone, and it does. You can see this for yourself: start a recording, go to another page of your app, and look at the sign for it in the tab.
- **Allowed after leaving:** the browser asks for the microphone, the user goes elsewhere in your app, and answers only then.
- **Real file type by default:** `react-media-recorder` calls a sound recording `audio/wav`, unless you [set another option](react-media-recorder.md#the-file-is-not-a-wav). It is one only if you ask for that.
- **An error, briefly:** `react-voice-visualizer` clears its `error` again at once. An effect sees it, and a message in your page does not stay.
- **Compressed:** the code of the hook, minified and gzipped, without React. For `react-voice-visualizer` it includes the waveform.

## Which one to take

- **You record the camera or the screen:** `react-media-recorder`. Its three problems [each have a fix](react-media-recorder.md).
- **It is all about the waveform:** `react-voice-visualizer` draws the finished recording too, and people can seek in it. [wavesurfer.js](https://wavesurfer.xyz/) can do much more. It is not made for React, but its Record plugin turned the microphone off in all of these cases.
- **You need an MP3 without a server:** `mic-recorder-to-mp3` makes one while it records. It is from 2020 and not made for React.
- **You send speech to a server, a chat or a speech model:** that is what Recstead is for. It gives you one complete file that says what it is, a code for everything that can go wrong, and limits on time and size. There are finished components for [voice input](../components/voice-input.md) and [voice messages](../components/voice-recorder.md).

Recstead is new, and the others have been in use for years. What we have not tried is on [its own list](../guide/testing.md#not-verified).

## If you keep one of the others

Stop the recording when the component goes away. This works with all three:

```tsx
import { useEffect, useRef } from 'react';

export function useStopOnLeave(stopRecording: () => void) {
  const stop = useRef(stopRecording);
  useEffect(() => {
    stop.current = stopRecording;
  });
  useEffect(() => () => stop.current(), []);
}
```

Give it the function that the package gives you, next to the hook: `useStopOnLeave(stopRecording)`.

It has nothing to stop while the browser still asks for the microphone. If the user leaves then and allows it afterwards, the microphone goes on and stays on. Only the package itself [can prevent that](../problems/microphone-stays-on.md#permission-arrived-after-the-user-left).

## The same recording in different browsers

None of the four converts the recording that it gives you, unless you ask `react-media-recorder` for a WAV. You get WebM from Chromium, Ogg from Firefox and MP4 from WebKit, and your server has to [accept all three](../problems/recording-formats.md).

The Record plugin of wavesurfer.js 8.1.6 is different: it makes WebM in every browser that can. Players do not know [how long](../problems/no-duration.md) such a recording from Firefox or WebKit is, and an ordinary player in Chrome [does not play](../problems/firefox-webm.md) the one from Firefox at all. `fixWebmDuration` cures both, whatever made the file:

```ts
import { fixWebmDuration } from 'recstead/webm';

export async function finish(recording: Blob): Promise<Blob> {
  return fixWebmDuration(recording);
}
```

## Corrections

Has one of the packages a new version, or is something here wrong or unfair? [Tell us](https://github.com/trigger-xyz/recstead/issues), or edit this page.
