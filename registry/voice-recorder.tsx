"use client"

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent,
} from "react"
import {
  isRecorderFailure,
  type RecorderFailure,
  type RecordingResult,
} from "recstead"
import {
  useRecorder,
  useRecordingTime,
  useRecordingUrl,
  type RecorderView,
} from "recstead/react"

import { LiveWaveform } from "@/components/live-waveform"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** A Vercel function accepts little more. Three minutes fit even in WebKit, which ignores the bitrate below. */
const MAX_BYTES = 4 * 1024 * 1024
const MAX_SECONDS = 180

const UNPLAYABLE = "The recording cannot be played here."

export interface VoiceRecorderProps {
  /**
   * Sends or stores a recording that the user has confirmed. The recorder keeps
   * the recording until this has finished. If it fails, the user can try again.
   */
  onSave: (
    recording: RecordingResult,
    signal: AbortSignal
  ) => void | Promise<void>
  /** The text on the button that confirms, such as "Send". */
  saveLabel?: string
  disabled?: boolean
  className?: string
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

/** Record, pause, listen, and then save or discard. Saving a recording that still runs ends it. */
export function VoiceRecorder({
  onSave,
  saveLabel = "Save",
  disabled = false,
  className,
}: VoiceRecorderProps) {
  const recorder = useRecorder({
    maxActiveMs: MAX_SECONDS * 1000,
    maxBytes: MAX_BYTES,
    audioBitsPerSecond: 64_000,
  })
  const url = useRecordingUrl(recorder.result)
  const [playing, setPlaying] = useState(false)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState("")
  const [outcome, setOutcome] = useState("")
  const request = useRef<AbortController | null>(null)
  const group = useRef<HTMLDivElement>(null)
  const mainButton = useRef<HTMLButtonElement>(null)
  const player = useRef<HTMLAudioElement>(null)
  // Leaving the page ends the request, and so does hiding it with <Activity>, which keeps the state.
  useEffect(
    () => () => {
      request.current?.abort()
      request.current = null
      setSaving(false)
      setProblem("")
      setOutcome("")
    },
    []
  )

  const { status, result, error, stop } = recorder
  const starting = status === "acquiring" || status === "initializing"
  const finishing = status === "stopping" || status === "finalizing"
  const paused = status === "paused"
  const recording = status === "recording" || paused
  const active = starting || recording || finishing || result !== null
  const unavailable = starting || finishing || (disabled && !active)
  const inUse = starting || recording || playing

  // A closed dialog can keep what is in it, and so can a hidden tab of the page. Nobody would see there that
  // the microphone is on, or what is playing, so both end after a second, and the recording stays. No event tells
  // of that, so this looks. The second is for React, which can hide a page for a moment while it waits for data.
  // It does so again and again on some pages, and this has to see the moments in between.
  useEffect(() => {
    if (!inUse) return
    let unseen = 0
    let audio = player.current
    const timer = setInterval(() => {
      // While React waits for data, this ref is empty too, and the sound goes on.
      audio = player.current ?? audio
      unseen = isInSight(group.current) ? 0 : unseen + 1
      if (unseen !== 10) return
      void stop().catch(() => {})
      audio?.pause()
    }, 100)
    return () => clearInterval(timer)
  }, [inUse, stop])

  function start() {
    setProblem("")
    setOutcome("")
    recorder.start().catch((cause) => {
      // Any other reason is in recorder.error.
      if (isRecorderFailure(cause) && cause.code === "ACQUISITION_PENDING")
        setProblem("Answer the browser's microphone request first.")
    })
  }

  function play(audio: HTMLAudioElement) {
    audio.play().then(
      () => setProblem((current) => (current === UNPLAYABLE ? "" : current)),
      (cause: Error) => {
        // Pausing or discarding before it has started is no problem.
        if (cause.name !== "AbortError") setProblem(UNPLAYABLE)
      }
    )
  }

  /** The main button, in each step. */
  function press() {
    if (recording) recorder.stop().catch(() => {})
    else if (playing) player.current?.pause()
    else if (player.current) play(player.current)
    else if (!unavailable) start()
  }
  const mainPress = useSinglePress(press)

  async function save() {
    // Two clicks can arrive before this has been drawn again.
    if (starting || request.current) return
    const controller = new AbortController()
    request.current = controller
    setSaving(true)
    setProblem("")
    let saved = false
    try {
      // There is none if it has been discarded in the meantime.
      const recording = await finish(recorder)
      if (recording) {
        await onSave(recording, controller.signal)
        saved = true
      }
    } catch (cause) {
      // If the recording itself has failed, recorder.error has the reason.
      if (!controller.signal.aborted && !isRecorderFailure(cause)) {
        console.error(cause)
        setProblem("That did not work. The recording is still here: try again.")
      }
    }
    // Discarded or unmounted in the meantime.
    if (controller.signal.aborted) return
    request.current = null
    setSaving(false)
    if (!saved) return
    recorder.reset().catch(() => {})
    setOutcome("Done")
  }

  function discard() {
    request.current?.abort()
    request.current = null
    setSaving(false)
    setProblem("")
    setOutcome("Recording discarded")
    recorder.cancel().catch(() => {})
  }

  const [label, Icon] = starting
    ? ["Waiting for the microphone", Spinner]
    : finishing
      ? ["Finishing the recording", Spinner]
      : recording
        ? ["Stop recording", StopIcon]
        : playing
          ? ["Pause", PauseIcon]
          : result
            ? ["Play", PlayIcon]
            : ["Record", MicrophoneIcon]
  const message =
    problem ||
    (error && describe(error)) ||
    (recording && recorder.trackMuted && "The microphone is muted.")
  // What the buttons do not show by themselves.
  const note = paused
    ? "Paused. The microphone stays on."
    : result?.reason === "duration-limit" && !saving
      ? `The recording ended at its limit of ${MAX_SECONDS / 60} minutes.`
      : ""

  return (
    <div
      ref={group}
      role="group"
      aria-label="Voice recorder"
      className={cn("flex min-w-0 flex-col gap-1", className)}
      // While Enter is held down it presses the button again and again, and each step has another meaning.
      onKeyDownCapture={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault()
      }}
    >
      {/*
        A recording can end by itself, just as somebody is about to click. So each button keeps its
        place in every step, and in a narrow space the ones at the end move to a second row.
      */}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <div
          className={cn(
            "flex min-w-0 items-center gap-1",
            active && "grow basis-48"
          )}
        >
          {/* One button for every step, so the keyboard's focus stays where it is. */}
          <Button
            ref={mainButton}
            type="button"
            variant={recording ? "destructive" : active ? "ghost" : "outline"}
            size={active ? "icon" : "default"}
            aria-label={label}
            // Not "disabled", which would drop the focus and is not a prop in every variant of shadcn.
            aria-disabled={unavailable}
            className={cn(disabled && !active && "opacity-50")}
            {...mainPress}
          >
            <Icon />
            {!active && label}
          </Button>
          {result ? (
            <Playback
              player={player}
              mainButton={mainButton}
              url={url}
              seconds={result.activeMs / 1000}
              onPlaying={setPlaying}
              onProblem={setProblem}
            />
          ) : (
            active && (
              <>
                <LiveWaveform
                  recorder={recorder}
                  className="h-6 min-w-8 flex-1"
                />
                <Elapsed recorder={recorder} />
              </>
            )
          )}
        </div>
        {active && (
          <div className="ms-auto flex min-w-0 items-center gap-1">
            {result ? (
              // There is nothing left to pause. This keeps the place.
              <Button type="button" size="icon" className="invisible" />
            ) : (
              <SideButton
                mainButton={mainButton}
                variant="ghost"
                size="icon"
                aria-label={paused ? "Resume recording" : "Pause recording"}
                disabled={!recording}
                onPress={() => {
                  const change = paused ? recorder.resume() : recorder.pause()
                  change.catch(() => {})
                }}
              >
                {paused ? <MicrophoneIcon /> : <PauseIcon />}
              </SideButton>
            )}
            <SideButton
              mainButton={mainButton}
              variant="ghost"
              size="icon"
              aria-label="Discard recording"
              onPress={discard}
            >
              <DiscardIcon />
            </SideButton>
            <SideButton
              mainButton={mainButton}
              className="min-w-0 shrink"
              disabled={starting || saving}
              onPress={() => void save()}
            >
              {saving ? <Spinner /> : <CheckIcon />}
              <span className="truncate">{saveLabel}</span>
            </SideButton>
          </div>
        )}
      </div>
      <p
        role="status"
        className={cn("text-xs text-muted-foreground", !note && "sr-only")}
      >
        {note ||
          (starting || finishing
            ? label
            : recording
              ? "Recording"
              : saving
                ? "Please wait"
                : result
                  ? "Recording finished"
                  : outcome)}
      </p>
      {message && (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      )}
    </div>
  )
}

/** A button that is there only while there is a recording. */
function SideButton({
  mainButton,
  disabled = false,
  className,
  onPress,
  ...props
}: Pick<
  ComponentProps<typeof Button>,
  "variant" | "size" | "aria-label" | "children"
> & {
  mainButton: RefObject<HTMLButtonElement | null>
  disabled?: boolean
  className?: string
  onPress: () => void
}) {
  const button = useHandover<HTMLButtonElement>(mainButton)
  const press = useSinglePress(onPress)
  return (
    <Button
      ref={button}
      type="button"
      aria-disabled={disabled}
      className={cn(disabled && "opacity-50", className)}
      {...press}
      {...props}
    />
  )
}

/** For a button that has just changed when the second half of a double click arrives. That counts as one press. */
function useSinglePress(onPress: () => void) {
  const last = useRef({ touch: -Infinity, click: -Infinity })
  return {
    onTouchEnd(event: TouchEvent) {
      last.current.touch = event.timeStamp
    },
    onClick(event: MouseEvent) {
      // In WebKit and Firefox, two quick taps are two single clicks.
      const { touch, click } = last.current
      const now = event.timeStamp
      last.current.click = now
      if (event.detail > 1 || (now - touch < 500 && now - click < 500)) return
      onPress()
    },
  }
}

/** Returns a ref for something that comes and goes. If it goes with the keyboard's focus, the main button gets that. */
function useHandover<T extends HTMLElement>(
  mainButton: RefObject<HTMLButtonElement | null>
) {
  const element = useRef<T>(null)
  useLayoutEffect(() => {
    const leaving = element.current
    const next = mainButton.current
    return () => {
      if (leaving && leaving === document.activeElement) next?.focus()
    }
  }, [mainButton])
  return element
}

/** The slider and the time. The main button plays and pauses. */
function Playback({
  player,
  mainButton,
  url,
  seconds,
  onPlaying,
  onProblem,
}: {
  // Not a RefObject, which means something else in the types of React 18.
  player: { current: HTMLAudioElement | null }
  mainButton: RefObject<HTMLButtonElement | null>
  url: string | null
  /** Used until the player knows the length, and when it cannot find it. */
  seconds: number
  onPlaying: (playing: boolean) => void
  onProblem: (problem: string) => void
}) {
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(seconds)
  const slider = useHandover<HTMLInputElement>(mainButton)
  // Neither discarding nor leaving the page may leave a sound behind.
  useEffect(() => {
    const audio = player.current
    return () => {
      audio?.pause()
      onPlaying(false)
    }
  }, [player, onPlaying])
  return (
    <>
      <audio
        ref={player}
        src={url ?? undefined}
        onPlay={() => onPlaying(true)}
        onPause={() => onPlaying(false)}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
        onDurationChange={({ currentTarget }) => {
          if (Number.isFinite(currentTarget.duration))
            setDuration(currentTarget.duration)
        }}
        onError={() => {
          onPlaying(false)
          onProblem(UNPLAYABLE)
        }}
      />
      <input
        ref={slider}
        type="range"
        aria-label="Position"
        aria-valuetext={`${clock(position)} of ${clock(duration)}`}
        min={0}
        max={duration}
        step="any"
        value={position}
        onChange={(event) => {
          setPosition(event.target.valueAsNumber)
          if (player.current)
            player.current.currentTime = event.target.valueAsNumber
        }}
        className="min-w-8 flex-1 accent-primary"
      />
      <Time>
        {clock(position)} / {clock(duration)}
      </Time>
    </>
  )
}

function Elapsed({ recorder }: { recorder: RecorderView }) {
  return (
    <Time>
      {clock(useRecordingTime(recorder, 1000) / 1000)} / {clock(MAX_SECONDS)}
    </Time>
  )
}

const Time = ({ children }: { children: ReactNode }) => (
  <span className="px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
    {children}
  </span>
)

function clock(seconds: number) {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}

function describe({ code, message, partial }: RecorderFailure) {
  const rest = partial ? " You can still use what was recorded." : ""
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
const StopIcon = () => (
  <svg {...icon} fill="currentColor">
    <rect x="6" y="6" width="12" height="12" rx="1" />
  </svg>
)
const PauseIcon = () => (
  <svg {...icon}>
    <path d="M8 5v14M16 5v14" />
  </svg>
)
const PlayIcon = () => (
  <svg {...icon} fill="currentColor">
    <path d="M7 5v14l12-7z" />
  </svg>
)
const CheckIcon = () => (
  <svg {...icon}>
    <path d="m5 12 5 5 9-10" />
  </svg>
)
const DiscardIcon = () => (
  <svg {...icon}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
  </svg>
)
const Spinner = () => (
  <svg {...icon} className="animate-spin motion-reduce:animate-none">
    <path d="M12 3a9 9 0 1 0 9 9" />
  </svg>
)
