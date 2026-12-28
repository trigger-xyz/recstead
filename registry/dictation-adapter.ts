import type { DictationAdapter, ThreadListRuntime } from "@assistant-ui/react"
import {
  createRecorder,
  type RecorderErrorCode,
  type RecorderFailure,
  type RecordingResult,
} from "recstead"

type Transcribe = (
  recording: RecordingResult,
  signal: AbortSignal
) => Promise<string>

/** The route accepts no more. Three minutes fit even in WebKit, which ignores the bitrate below. */
const MAX_BYTES = 4 * 1024 * 1024
const MAX_SECONDS = 180
/** assistant-ui has no button to give up waiting for the text, so this does. */
const MAX_WAIT_SECONDS = 120

/** The codes of WebSpeechDictationAdapter, so a message that you show for them stays right. */
const CODES: Partial<Record<RecorderErrorCode, string>> = {
  PERMISSION_DENIED: "not-allowed",
  DEVICE_NOT_FOUND: "audio-capture",
  DEVICE_UNAVAILABLE: "audio-capture",
  SOURCE_ENDED: "audio-capture",
  EMPTY_OUTPUT: "no-speech",
}

/**
 * Dictation for assistant-ui with a speech model of your choice. By default the recording goes to
 * /api/transcribe, which answers { text }.
 */
export function createDictationAdapter(
  transcribe: Transcribe = transcribeOnServer,
  {
    deadline = true,
  }: {
    /** False for a function that gives up by itself, like transcribeInBrowser, whose first use can take minutes. */
    deadline?: boolean
  } = {}
): DictationAdapter & {
  /**
   * Ends a recording when the user opens another thread. The text still goes to the thread where
   * the recording began. Returns a function that ends it as well, for when the user leaves the page.
   */
  follow: (threads: ThreadListRuntime) => () => void
} {
  /** The last one may still record, the others wait for their text. */
  const all = new Set<DictationAdapter.Session>()
  let threads: ThreadListRuntime | undefined
  const stop = () => {
    for (const session of all) void session.stop()
  }
  return {
    listen() {
      // Nobody speaks into two chat boxes at once.
      stop()
      const list = threads
      // Until the text is there, also while React hides the page: the list knows its news only while somebody follows it.
      const unfollow = list?.subscribe(() => {
        const { mainThreadId, threadItems } = list.getState()
        if (!thread || mainThreadId === thread) return
        if (threadItems[thread]) void session.stop()
        // The user has deleted the thread, so nobody gets to hear this.
        else session.cancel()
      })
      const thread = list?.getState().mainThreadId
      const session: DictationAdapter.Session = listen(
        async (recording, signal) => {
          // To delete a thread, assistant-ui first opens another one. So wait and see.
          if (list?.getState().mainThreadId !== thread)
            await new Promise((done) => setTimeout(done, 500))
          return signal.aborted ? "" : transcribe(recording, signal)
        },
        deadline ? MAX_WAIT_SECONDS * 1000 : undefined,
        () => {
          all.delete(session)
          unfollow?.()
        }
      )
      all.add(session)
      return session
    },
    follow(list) {
      threads = list
      return stop
    },
  }
}

async function transcribeOnServer(
  { blob, mimeType }: RecordingResult,
  signal: AbortSignal
) {
  const response = await fetch("/api/transcribe", {
    method: "POST",
    headers: { "Content-Type": mimeType },
    body: blob,
    signal,
  })
  if (!response.ok) throw new Error(`The server answered ${response.status}`)
  const { text } = (await response.json()) as { text: string }
  return text
}

function listen(
  transcribe: Transcribe,
  maxWaitMs: number | undefined,
  onEnd: () => void
): DictationAdapter.Session {
  const recorder = createRecorder({
    maxActiveMs: MAX_SECONDS * 1000,
    maxBytes: MAX_BYTES,
    audioBitsPerSecond: 32_000,
  })
  const request = new AbortController()
  const { signal } = request
  // Not every function that transcribes looks at the signal. After a cancellation or the deadline nobody waits for it.
  let giveUp!: (reason: unknown) => void
  const gaveUp = new Promise<never>((_, reject) => {
    giveUp = reject
  })
  gaveUp.catch(() => {})
  signal.addEventListener("abort", () => giveUp(signal.reason))
  let timer: ReturnType<typeof setTimeout> | undefined
  const over = () => session.status.type === "ended"
  const cancel = () => end({ type: "ended", reason: "cancelled" })
  const started = listeners<void>()
  const heard = listeners<DictationAdapter.Result>(() => {
    // If nobody waits for the text any more, nobody has to write it.
    if (!transcript) cancel()
  })
  const ended = listeners<DictationAdapter.Result>()
  let finished: Promise<void> | undefined
  let transcript = ""

  const session: DictationAdapter.Session = {
    status: { type: "starting" },
    stop: () => (finished ??= finish()),
    cancel,
    onSpeechStart: started.add,
    onSpeech: heard.add,
    onSpeechEnd: ended.add,
  }

  function end(status: DictationAdapter.Status) {
    if (over()) return
    session.status = status
    clearTimeout(timer)
    // With the dictation ends the request, if one is still under way.
    request.abort()
    void recorder.dispose()
    onEnd()
  }

  async function finish() {
    let error: { code: string; message: string } | undefined
    const recording = await recorder.stop().catch((cause: RecorderFailure) => {
      error = { code: CODES[cause.code] ?? cause.code, message: cause.message }
      // What was said before the microphone was unplugged still becomes text.
      return cause.partial
    })
    try {
      if (recording && maxWaitMs && !over())
        timer = setTimeout(
          () => giveUp(new Error("No answer in time")),
          maxWaitMs
        )
      if (recording)
        transcript = (
          await Promise.race([transcribe(recording, signal), gaveUp])
        ).trim()
      if (recording && !transcript)
        error ??= { code: "no-speech", message: "No speech was heard." }
    } catch (cause) {
      error ??= { code: "network", message: String(cause) }
    }
    // Cancelled in the meantime: nobody wants the text any more.
    if (over()) return
    if (transcript) heard.tell({ transcript, isFinal: true })
    if (error) console.error("Dictation error:", error.code, error.message)
    end(
      error
        ? { type: "ended", reason: "error", error }
        : { type: "ended", reason: recording ? "stopped" : "cancelled" }
    )
    if (transcript) ended.tell({ transcript })
  }

  recorder.onEvent(({ type }) => {
    // A recording can also end by itself, such as after three minutes.
    if (type === "result" || type === "error") void session.stop()
  })
  recorder.start().then(
    () => {
      if (over()) return
      session.status = { type: "running" }
      started.tell()
    },
    () => {} // A failure has just arrived as an event.
  )
  return session
}

function listeners<Value>(onEmpty = () => {}) {
  const all = new Set<(value: Value) => void>()
  return {
    add(listener: (value: Value) => void) {
      all.add(listener)
      return () => {
        all.delete(listener)
        if (all.size === 0) onEmpty()
      }
    },
    tell(value: Value) {
      for (const listener of all) {
        try {
          listener(value)
        } catch (error) {
          // The others, and the end of the recording, do not depend on it.
          reportError(error)
        }
      }
    },
  }
}
