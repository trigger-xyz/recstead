"use client"

import {
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react"
import {
  isRecorderFailure,
  type RecorderFailure,
  type RecordingResult,
} from "recstead"
import {
  useRecorder,
  useRecordingTime,
  type RecorderView,
} from "recstead/react"

import { LiveWaveform } from "@/components/live-waveform"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** The route accepts no more. Three minutes fit even in WebKit, which ignores the bitrate below. */
const MAX_BYTES = 4 * 1024 * 1024
const MAX_SECONDS = 180

export interface VoiceInputProps {
  /** Receives the text of each recording, once. Put it where the user can still edit it. */
  onTranscript: (text: string) => void
  /** Turns a recording into text. By default it goes to /api/transcribe, which answers { text }. */
  transcribe?: (
    recording: RecordingResult,
    signal: AbortSignal
  ) => Promise<string>
  disabled?: boolean
  className?: string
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

/** Whether any part of an element has a place on the page and is visible there. */
const isInSight = (element: Element | null) =>
  // React takes the ref away from what it hides while it waits for data.
  element !== null && Array.from(element.querySelectorAll("*")).some(isVisible)

const isVisible = (
  part: Element & { checkVisibility?(options: object): boolean }
) =>
  part.checkVisibility?.({ checkVisibilityCSS: true }) ??
  // For Safari before 17.4. Test tools such as jsdom give nothing a place, not even the page.
  (document.documentElement.getClientRects().length === 0 ||
    (part.getClientRects().length > 0 &&
      getComputedStyle(part).visibility === "visible"))

/** The recording, which ends now if it still runs. */
async function finish(recorder: RecorderView) {
  return recorder.result ?? (await recorder.stop())
}

/** A microphone button for a text field: record, then confirm or cancel, and get the text. */
export function VoiceInput({
  onTranscript,
  transcribe = transcribeOnServer,
  disabled = false,
  className,
}: VoiceInputProps) {
  const recorder = useRecorder({
    maxActiveMs: MAX_SECONDS * 1000,
    maxBytes: MAX_BYTES,
    audioBitsPerSecond: 32_000,
  })
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState("")
  const [outcome, setOutcome] = useState("")
  const request = useRef<AbortController | null>(null)
  const group = useRef<HTMLDivElement>(null)
  const mainButton = useRef<HTMLButtonElement>(null)
  const last = useRef({ touch: -Infinity, click: -Infinity })
  // People go on typing while the text is on its way, so it goes to the function of that moment.
  // React 18 warns on the server about a layout effect here, and not about this one.
  const deliver = useRef(onTranscript)
  useInsertionEffect(() => {
    deliver.current = onTranscript
  })
  // Leaving the page ends the request, and so does hiding it with <Activity>, which keeps the state.
  useEffect(
    () => () => {
      request.current?.abort()
      request.current = null
      setSending(false)
      setProblem("")
      setOutcome("")
    },
    []
  )

  const { status, error, stop } = recorder
  const starting = status === "acquiring" || status === "initializing"
  const recording = status === "recording" || status === "paused"
  const listening = starting || recording
  // Kept until its text has arrived, so a failed request can be repeated. A recording that broke
  // off, because the microphone was unplugged for example, leaves what it has here too.
  const kept = recorder.result !== null && !sending
  const busy =
    starting || sending || status === "stopping" || status === "finalizing"
  const active = busy || recording || kept
  const unavailable = disabled && !active

  // A closed dialog can keep what is in it, and so can a hidden tab of the page. Nobody would see there that
  // the microphone is on, so the recording ends after a second and waits for them to come back. No event tells
  // of that, so this looks. The second is for React, which can hide a page for a moment while it waits for data.
  // It does so again and again on some pages, and this has to see the moments in between.
  useEffect(() => {
    if (!listening) return
    let unseen = 0
    const timer = setInterval(() => {
      unseen = isInSight(group.current) ? 0 : unseen + 1
      if (unseen === 10) void stop().catch(() => {})
    }, 100)
    return () => clearInterval(timer)
  }, [listening, stop])

  function start() {
    setProblem("")
    setOutcome("")
    recorder.start().catch((cause) => {
      // Any other reason is in recorder.error.
      if (isRecorderFailure(cause) && cause.code === "ACQUISITION_PENDING")
        setProblem("Answer the browser's microphone request first.")
    })
  }

  async function send() {
    // Two clicks can arrive before this has been drawn again.
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setSending(true)
    setProblem("")
    let text: string | null = null
    try {
      const result = await finish(recorder)
      if (result) text = (await transcribe(result, controller.signal)).trim()
    } catch (cause) {
      if (!controller.signal.aborted && !isRecorderFailure(cause)) {
        console.error(cause)
        setProblem("The recording could not be transcribed.")
      }
    }
    // Cancelled or unmounted in the meantime: whatever arrived is not wanted.
    if (controller.signal.aborted) return
    request.current = null
    setSending(false)
    if (text === null) return
    recorder.reset().catch(() => {})
    if (text) {
      setOutcome("Text inserted")
      deliver.current(text)
    } else setProblem("No speech was heard.")
  }

  function cancel() {
    request.current?.abort()
    request.current = null
    setSending(false)
    setProblem("")
    setOutcome("Voice input cancelled")
    recorder.cancel().catch(() => {})
  }

  // Escape cancels. The window is the first to see a key, so a dialog around this stays open.
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (!group.current || !event.composedPath().includes(group.current))
        return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  })

  const message =
    problem ||
    (error && describe(error)) ||
    (recording && recorder.trackMuted && "The microphone is muted.")
  const [label, Icon] = starting
    ? ["Waiting for the microphone", Spinner]
    : sending
      ? ["Transcribing", Spinner]
      : busy
        ? ["Finishing the recording", Spinner]
        : recording || (kept && !problem)
          ? ["Insert as text", CheckIcon]
          : kept
            ? ["Try again", RetryIcon]
            : ["Start voice input", MicrophoneIcon]

  return (
    <div
      ref={group}
      role="group"
      aria-label="Voice input"
      className={cn(
        "flex items-center gap-1",
        // A recording takes what its row has left. A message may rather take a line of its own.
        message ? "flex-auto flex-wrap justify-end" : active && "flex-1",
        className
      )}
      // While Enter is held down it presses the button again and again, and each step has another meaning.
      onKeyDownCapture={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault()
      }}
    >
      {active && <CancelButton mainButton={mainButton} onPress={cancel} />}
      {message ? (
        // Below 12.5rem there is no room beside the buttons. The large size then gives it a line of its own above them.
        <p
          role="alert"
          className="order-first min-w-[min(8rem,100%)] grow basis-[calc((12.5rem-100%)*999)] px-1 text-xs [overflow-wrap:anywhere] text-destructive"
        >
          {message}
        </p>
      ) : (
        active && (
          // As a grid it asks for 5rem, takes more if there is more, and gives way down to nothing.
          <div className="relative grid h-6 flex-auto grid-cols-[minmax(0,5rem)]">
            {/* In a narrow place the clock wraps out of sight. */}
            <div className="absolute inset-0 flex flex-wrap overflow-hidden">
              <LiveWaveform
                recorder={recorder}
                className={cn("h-6 min-w-8 flex-1", sending && "opacity-50")}
              />
              <Elapsed recorder={recorder} />
            </div>
          </div>
        )
      )}
      {/* One button for every step, so the keyboard's focus stays where it is. */}
      <Button
        ref={mainButton}
        type="button"
        size="icon"
        variant={recording || kept ? "default" : "ghost"}
        aria-label={label}
        // Not "disabled", which would drop the focus and is not a prop in every variant of shadcn.
        aria-disabled={busy || unavailable}
        className={cn(unavailable && "opacity-50")}
        onTouchEnd={(event) => {
          last.current.touch = event.timeStamp
        }}
        onClick={(event) => {
          // A double click counts as one. Its second half must not end the recording that the first has started.
          // In WebKit and Firefox, two quick taps are two single clicks.
          const { touch, click } = last.current
          const now = event.timeStamp
          last.current.click = now
          if (event.detail > 1 || (now - touch < 500 && now - click < 500))
            return
          // WebKit gives a clicked button no focus, and Escape would then not reach this.
          event.currentTarget.focus()
          if (recording || kept) void send()
          else if (!busy && !unavailable) start()
        }}
      >
        <Icon />
      </Button>
      <span role="status" className="sr-only">
        {busy
          ? label
          : recording
            ? "Recording"
            : kept && !problem
              ? "Recording finished"
              : active
                ? ""
                : outcome}
      </span>
    </div>
  )
}

function CancelButton({
  mainButton,
  onPress,
}: {
  mainButton: RefObject<HTMLButtonElement | null>
  onPress: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  // This button comes and goes. If it goes with the keyboard's focus, the main button gets that.
  useLayoutEffect(() => {
    const leaving = button.current
    const next = mainButton.current
    return () => {
      if (leaving && leaving === document.activeElement) next?.focus()
    }
  }, [mainButton])
  return (
    <Button
      ref={button}
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Cancel voice input"
      onClick={onPress}
    >
      <CancelIcon />
    </Button>
  )
}

function Elapsed({ recorder }: { recorder: RecorderView }) {
  const seconds = useRecordingTime(recorder, 1000) / 1000
  return (
    <span className="px-1 text-xs leading-6 text-muted-foreground tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  )
}

function describe({ code, message, partial }: RecorderFailure) {
  const rest = partial ? " You can still insert what was recorded." : ""
  switch (code) {
    case "PERMISSION_DENIED":
      return "The microphone is blocked. Allow it for this site in your browser, then try again."
    case "DEVICE_NOT_FOUND":
      return "No microphone was found."
    case "INSECURE_CONTEXT":
    case "UNSUPPORTED_ENVIRONMENT":
      return "This browser cannot record on this page."
    case "EMPTY_OUTPUT":
      return "Nothing was recorded. Try again."
    case "SOURCE_ENDED":
      return `The microphone was disconnected.${rest}`
    case "BUFFER_LIMIT":
      return `The recording has reached its size limit.${rest}`
    default:
      return message + rest
  }
}

const icon = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const

const MicrophoneIcon = () => (
  <svg {...icon}>
    <rect x="9" y="2" width="6" height="12" rx="3" />
    <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4" />
  </svg>
)
const CheckIcon = () => (
  <svg {...icon}>
    <path d="m5 12 5 5 9-10" />
  </svg>
)
const CancelIcon = () => (
  <svg {...icon}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
)
const RetryIcon = () => (
  <svg {...icon}>
    <path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5" />
  </svg>
)
const Spinner = () => (
  <svg {...icon} className="animate-spin motion-reduce:animate-none">
    <path d="M12 3a9 9 0 1 0 9 9" />
  </svg>
)
