# Voice notes

Record a note on your phone or computer, and read later what you said. The recordings and texts stay in your browser. Your server only passes the sound on to a speech model.

Built with [Next.js](https://nextjs.org), [shadcn/ui](https://ui.shadcn.com), the [AI SDK](https://ai-sdk.dev) and [Recstead](https://trigger-xyz.github.io/recstead/), which records.

## Put it online

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Ftrigger-xyz%2Frecstead%2Ftree%2Fmain%2Ftemplates%2Fvoice-notes&project-name=voice-notes&repository-name=voice-notes&env=NOTES_PASSWORD&envDescription=The%20password%20that%20your%20site%20asks%20for)

Vercel copies the code into a repository of yours and asks for `NOTES_PASSWORD`. Choose a long one: whoever knows it can spend your credit. The site asks for it, and accepts any user name.

There is no API key to set up. The speech model, `gpt-transcribe`, is paid from your team's credit for the [AI Gateway](https://vercel.com/docs/ai-gateway/pricing). It cost USD 0.0045 per minute in December 2026.

On a phone, "Add to Home Screen" turns the site into an app.

## Run it on your computer

```sh
npx create-next-app@latest voice-notes --example https://github.com/trigger-xyz/recstead/tree/main/templates/voice-notes
cd voice-notes
cp .env.example .env.local
```

Put a [key for the AI Gateway](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys) into `.env.local`, start `npm run dev`, and open http://localhost:3000.

## How it works

| File | What it does |
| --- | --- |
| `components/voice-recorder.tsx` | Records, with pause, preview and a waveform. From [Recstead](https://trigger-xyz.github.io/recstead/components/voice-recorder) |
| `components/notes.tsx` | Keeps a recording first and has it transcribed then. If that fails, the note stays and people can try again |
| `lib/notes.ts` | Stores the notes in the browser, in IndexedDB |
| `app/api/transcribe/route.ts` | Gives the recording to the speech model. The key stays on the server |
| `proxy.ts` | Asks for the password |

A note can be three minutes long. A Vercel function accepts 4.5 MB, and that is what Safari needs for three minutes.

The browser may delete stored notes when the device runs out of space, and Safari does it after seven days without a visit, unless the site is on the home screen. For notes that must last, store them on your server.

## Make it yours

- **Another speech model:** change `MODEL` in the route. The [AI SDK](https://ai-sdk.dev/docs/ai-sdk-core/transcription) also reaches providers directly.
- **A summary or a list of tasks:** give the text to `generateText` of the AI SDK in a second route.
- **More components:** `npx shadcn@latest add` works here.
