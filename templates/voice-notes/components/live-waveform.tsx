"use client"

import { useEffect, useRef } from "react"
import type { RecorderView } from "recstead/react"

import { cn } from "@/lib/utils"

const BAR = 3
const GAP = 2
/** How long one bar listens. */
const BAR_MS = 80

export interface LiveWaveformProps {
  /** What useRecorder() returned. */
  recorder: Pick<RecorderView, "status" | "sessionId" | "getAnalysisStream">
  className?: string
}

/** The last seconds of a recording, as bars in the current text color. */
export function LiveWaveform({ recorder, className }: LiveWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Kept through a pause, so the bars continue where they stopped.
  const heard = useRef({ session: "", levels: [] as number[] })
  const { sessionId, getAnalysisStream } = recorder
  const recording = recorder.status === "recording"

  useEffect(() => {
    const canvas = canvasRef.current
    const stream = recording ? getAnalysisStream() : null
    if (!canvas || !stream) return
    if (heard.current.session !== sessionId) {
      heard.current = { session: sessionId ?? "", levels: [] }
    }
    const { levels } = heard.current
    let context: AudioContext | undefined
    let frame = 0
    try {
      const lessMotion = matchMedia("(prefers-reduced-motion: reduce)")
      context = new AudioContext()
      const analyser = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      let barStart = performance.now()
      let loudest = 0
      const draw = () => {
        frame = requestAnimationFrame(draw)
        const now = performance.now()
        analyser.getFloatTimeDomainData(samples)
        loudest = Math.max(loudest, loudness(samples))
        if (now - barStart >= BAR_MS) {
          levels.push(loudest)
          levels.splice(0, levels.length - 1000)
          loudest = 0
          barStart = now
        }
        if (lessMotion.matches) paintMeter(canvas, levels.at(-1) ?? 0)
        else paintBars(canvas, levels, (now - barStart) / BAR_MS)
      }
      draw()
      // WebKit starts this suspended, and refuses if the effect ends first.
      context.resume().catch(() => {})
    } catch {
      // A recording is worth more than its waveform.
    }
    return () => {
      cancelAnimationFrame(frame)
      context?.close().catch(() => {})
    }
  }, [recording, sessionId, getAnalysisStream])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn("h-8 w-full min-w-0", className)}
    />
  )
}

/** From 0 for silence to 1. The curve lifts quiet speech, and leaves loud speech room. */
function loudness(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.min(1, (4 * Math.sqrt(sum / samples.length)) ** 0.7)
}

/** The newest bar is on the right and moves left as time passes. */
function paintBars(
  canvas: HTMLCanvasElement,
  levels: number[],
  progress: number
) {
  const { brush, width, height } = prepare(canvas)
  if (!brush) return
  const step = BAR + GAP
  for (let index = 0; index * step < width + step; index++) {
    const level = levels[levels.length - 1 - index] ?? 0
    const size = Math.max(BAR, level * height)
    brush.globalAlpha = level ? 1 : 0.3
    brush.beginPath()
    brush.roundRect(
      width - (index + progress) * step,
      (height - size) / 2,
      BAR,
      size,
      BAR / 2
    )
    brush.fill()
  }
}

/** For people who prefer less motion: a row that fills with the level, and nothing that scrolls. */
function paintMeter(canvas: HTMLCanvasElement, level: number) {
  const { brush, width, height } = prepare(canvas)
  if (!brush) return
  const step = BAR + GAP
  for (let x = 0; x + BAR <= width; x += step) {
    brush.globalAlpha = x < level * width ? 1 : 0.3
    brush.beginPath()
    brush.roundRect(x, height / 4, BAR, height / 2, BAR / 2)
    brush.fill()
  }
}

/** Clear the canvas and match its pixels to the screen's. */
function prepare(canvas: HTMLCanvasElement) {
  const { clientWidth: width, clientHeight: height } = canvas
  const ratio = window.devicePixelRatio || 1
  const pixels = {
    width: Math.round(width * ratio),
    height: Math.round(height * ratio),
  }
  if (canvas.width !== pixels.width || canvas.height !== pixels.height)
    Object.assign(canvas, pixels)
  const brush = canvas.getContext("2d")
  if (brush) {
    brush.setTransform(ratio, 0, 0, ratio, 0, 0)
    brush.clearRect(0, 0, width, height)
    brush.fillStyle = getComputedStyle(canvas).color
  }
  return { brush, width, height }
}
