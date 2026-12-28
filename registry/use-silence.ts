"use client"

import { useEffect, useInsertionEffect, useRef } from "react"
import type { RecorderView } from "recstead/react"

/**
 * Calls onSilence once it has been quiet for some seconds while it records. It waits for the first
 * word, or another sound as long as one, and starts over after a pause.
 */
export function useSilence(
  recorder: Pick<RecorderView, "status" | "getAnalysisStream">,
  onSilence: () => void,
  seconds = 2
) {
  const { getAnalysisStream } = recorder
  const recording = recorder.status === "recording"
  // React 18 warns on the server about a layout effect here, and not about this one.
  const latest = useRef(onSilence)
  useInsertionEffect(() => {
    latest.current = onSilence
  })
  useEffect(() => {
    const stream = recording ? getAnalysisStream() : null
    return stream
      ? watchSilence(stream, () => latest.current(), seconds)
      : undefined
  }, [recording, getAnalysisStream, seconds])
}

/** The same for any live microphone, without React. Returns a function that ends the watch. */
export function watchSilence(
  stream: MediaStream,
  onSilence: () => void,
  seconds = 2
): () => void {
  let context: AudioContext | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    const audio = new AudioContext()
    context = audio
    const analyser = audio.createAnalyser()
    audio.createMediaStreamSource(stream).connect(analyser)
    const [track] = stream.getAudioTracks()
    // Ten times a second, it looks at the last third of a second.
    const length = Math.round(audio.sampleRate / 3)
    analyser.fftSize = 2 ** Math.min(Math.ceil(Math.log2(length)), 15)
    const all = new Float32Array(analyser.fftSize)
    const samples = all.subarray(-length)
    // Every voice is louder than this, at least once.
    const faint = 0.01
    let loudest = 0
    let least = Infinity
    let heard = 0
    let quiet = 0
    let spoken = false
    let before = 0
    timer = setInterval(() => {
      const passed = audio.currentTime - before
      before += passed
      // A phone call mutes the microphone, and a hidden tab may listen too
      // rarely. Neither is silence.
      const missed = passed > length / audio.sampleRate
      const deaf = missed || !track?.enabled || track.muted
      if (deaf) heard = quiet = 0
      if (deaf || !passed) return
      analyser.getFloatTimeDomainData(all)
      // At the start there are only zeros in front.
      const filled = samples.length - samples.findIndex(Boolean)
      const power = samples.reduce((sum, sample) => sum + sample * sample, 0)
      const level = Math.sqrt(power / filled)
      if (level && filled > audio.sampleRate / 10)
        least = Math.min(least, level)
      // This fades, so that a slammed door is soon forgotten. In a long silence
      // it stops, or the room itself would count as sound in the end.
      if (!spoken || quiet < 2) loudest *= 0.99
      loudest = Math.max(level, loudest, faint)
      const sound = level > loudest * 0.15
      quiet = sound ? 0 : quiet + passed
      // A voice is louder than the room, and for longer than a click. A steady
      // noise does not get louder while the browser learns to remove it.
      const voice = sound && loudest > faint && level > least * 1.5
      heard = voice ? heard + passed : 0
      if (heard > 0.48) spoken = true
      if (spoken && quiet >= seconds) {
        spoken = false
        onSilence()
      }
    }, 100)
    // WebKit starts this suspended, and refuses if the watch ends first.
    audio.resume().catch(() => {})
  } catch {
    // Without this, people still have the button.
  }
  return () => {
    clearInterval(timer)
    context?.close().catch(() => {})
  }
}
