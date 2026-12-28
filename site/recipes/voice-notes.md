---
title: Voice notes app with Next.js
description: A small, complete app that records voice notes and writes down what was said. It keeps the notes in the browser, and sends the sound through your server to a speech model.
---

# Voice notes app with Next.js

Say it, and read it later. This starter is a complete app: it records your voice and keeps the notes in the browser. Their sound goes through your server to a speech model, which writes down what was said.

<ComponentPicture name="voice-notes" still :width="544" :height="504" alt="The app. At the top a recording is running, with a waveform and the time. Below it are two notes, each with the date, the text and a player." />

## Put it online

**[Copy it to your GitHub account and put it on Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Ftrigger-xyz%2Frecstead%2Ftree%2Fmain%2Ftemplates%2Fvoice-notes&project-name=voice-notes&repository-name=voice-notes&env=NOTES_PASSWORD&envDescription=The%20password%20that%20your%20site%20asks%20for)**. Vercel asks for one thing, a password in `NOTES_PASSWORD`. Choose a long one: whoever knows it can spend your credit.

You need no API key. The speech model is paid from your team's [credit for the AI Gateway](https://vercel.com/docs/ai-gateway/pricing), USD 0.0045 for each minute in December 2026.

On a phone, choose "Add to Home Screen" before you record your first note. On an iPhone, that app keeps its notes apart from Safari's.

## Run it on your computer

```sh
npx create-next-app@latest voice-notes --example https://github.com/trigger-xyz/recstead/tree/main/templates/voice-notes
cd voice-notes
cp .env.example .env.local
npm run dev
```

Here you need a [key for the AI Gateway](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys), in `.env.local`.

## What it takes care of

The [source](https://github.com/trigger-xyz/recstead/tree/main/templates/voice-notes) is about 450 lines, plus the [voice recorder](../components/voice-recorder.md) and the [transcription route](transcribe.md#with-the-ai-sdk). It is built from the same parts as the recipes here, and gets these things right:

- **A note is kept before anything else happens to it.** If the speech model does not answer, the recording stays, and a button writes it down later.
- **A password protects the site**, and with it the route that costs money. Other sites cannot use the password that your browser remembers.
- **A note shows how long it is**, and people can jump to any place in it. Browsers often leave out what players need for that. A recording that broke off can still be without it.
- **The sound is stored as bytes.** Playwright's WebKit does not keep a `Blob` [in a private window](../guide/integration.md#store-bytes-not-blobs-in-indexeddb).

## What it does not do

The notes are on one device. A browser may delete them when space runs out. Safari also [deletes them](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) after seven days on which it was used and this site was not, unless the site is on the home screen. For notes that must last, give the functions in `lib/notes.ts` a database on your server.

A note ends after three minutes, or after 4 MB, because Vercel accepts little more in one request.

Our checks use the app in Chromium on a computer. We have not tested it on phones.

## Make it yours

- **A summary or a list of tasks:** give the text to [`generateText`](https://ai-sdk.dev/docs/ai-sdk-core/generating-text) of the AI SDK, in a second route.
- **Another speech model:** change `MODEL` in `app/api/transcribe/route.ts`.
- **Without a server:** let [a model in the browser](transcribe-in-browser.md) write the text.
