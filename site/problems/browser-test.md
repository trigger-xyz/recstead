---
title: Test how your browser records
description: See which audio formats this browser records, whether its recordings show their length and play again, and whether the microphone goes off.
---

# Test how your browser records

Browsers record in different formats, and some leave things out of the file that others need. This tries it in the browser that you have in front of you. Open the page on a phone too.

<BrowserTest />

## What the lines mean

| Line | What it tells you |
| --- | --- |
| The page has what recording needs | The address is secure, and the browser has `getUserMedia`, `MediaRecorder` and Web Audio. [If not](no-media-devices.md). Whether there is a microphone, and whether you allow it, is the third line |
| Formats that it offers | What `MediaRecorder.isTypeSupported()` says about WebM, Ogg and MP4. [Which browser plays which format](recording-formats.md) |
| The browser's own recorder | What you get from `new MediaRecorder(stream)`, asked for a piece every second. "1.6 s of 2.3 s" means that sound is missing, or that the computer was too busy |
| Its player shows how long that is | "No: unknown" is why a player shows `--:--`. [Four ways to cure it](no-duration.md) |
| A recording with Recstead | The same microphone through this library, with a pause in the middle. The browser is asked for 32 kbit/s, and not every one obeys |
| The level while it records | What a waveform or a [detection of silence](../recipes/stop-on-silence.md) listens to |
| The microphone goes off | As soon as the recording ends, together with the copy that the level listens to. [Why it often stays on](microphone-stays-on.md) |
| The player shows how long it is, and plays it twice | An ordinary `<audio controls>`, muted during the test. [Not every recording survives that](firefox-webm.md) |
| Converted to WAV | 16,000 samples a second, [for services that take nothing else](../recipes/wav.md) |

If you report a problem with Recstead, please add the results. "Copy the results" has everything we need to know about your browser.
