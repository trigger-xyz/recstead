import type { RecordingResult } from "recstead"
import { toSamples } from "recstead/wav"

import type { Answer, Question } from "./speech-worker"

/**
 * Where the speech model is: 80 MB for about 100 languages. In the five that we have measured
 * beside English, "whisper-small" gets about a third to half fewer words wrong than "whisper-base",
 * but has 250 MB and takes four times as long. For files on your own server, write
 * "/models/whisper-base/".
 */
const MODEL = "https://huggingface.co/onnx-community/whisper-base/resolve/main/"
/** If everybody speaks the same language, name it, such as "en". Otherwise the model finds out. */
const LANGUAGE: string | undefined = undefined
/**
 * With true, half of the model runs on the graphics card, in browsers that can do it. That is four
 * times as fast, for 20 to 90 MB more. We could try only one card, so try it on others before you
 * rely on it.
 */
const WEBGPU: boolean = false
/**
 * The model takes up to 800 MB of memory, so it goes after five minutes without work. A download
 * or a worker that stands still for as long has failed.
 */
const PATIENCE_MS = 5 * 60_000

let worker: Worker | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let last: Promise<unknown> = Promise.resolve()

/**
 * Turns a recording into text without a server: the prop "transcribe" of VoiceInput. The first time
 * it downloads the model, which the browser keeps.
 */
export function transcribeInBrowser(
  { blob }: Pick<RecordingResult, "blob">,
  signal?: AbortSignal
): Promise<string> {
  return ask(() => toSamples(blob, 16_000), signal)
}

/** Downloads the model ahead, and says which part of it is there, from 0 to 1. */
export async function loadSpeechModel(
  onProgress?: (part: number) => void,
  signal?: AbortSignal
): Promise<void> {
  await ask(async () => null, signal, onProgress)
}

/** Whether the browser has kept the model, so that nobody waits for a large download. */
export async function hasSpeechModel(): Promise<boolean> {
  try {
    const cache = await caches.open("transformers-cache")
    const list = await cache.match(listOfFiles())
    const files = list ? ((await list.json()) as string[]) : []
    // The library puts a version behind the address of some files.
    const kept = await Promise.all(
      files.map((file) => cache.match(file, { ignoreSearch: true }))
    )
    return files.length > 0 && kept.every(Boolean)
  } catch {
    // This browser or this window keeps nothing.
    return false
  }
}

const folder = () => new URL(MODEL, location.href).href.replace(/\/*$/, "/")
/** Where the worker writes down which files it has loaded. With a graphics card they differ. */
const listOfFiles = () => `${folder()}?webgpu=${WEBGPU}`

/** The worker answers one question after the other, in the order in which they were asked. */
async function ask(
  read: () => Promise<Float32Array | null>,
  signal?: AbortSignal,
  onProgress?: (part: number) => void
) {
  signal?.throwIfAborted()
  // Because the caller has cancelled, or because nothing happens any more.
  let giveUp!: (reason: unknown) => void
  const gaveUp = new Promise<never>((_, reject) => {
    giveUp = reject
  })
  const cancel = () => giveUp(signal?.reason)
  signal?.addEventListener("abort", cancel)
  const answer = last.then(async () => {
    signal?.throwIfAborted()
    wait(giveUp)
    const samples = await Promise.race([read(), gaveUp])
    try {
      return await Promise.race([work(samples, giveUp, onProgress), gaveUp])
    } catch (error) {
      stop()
      throw error
    }
  })
  last = answer.catch(() => {})
  try {
    // Whoever cancels does not wait for the others.
    return await Promise.race([answer, gaveUp])
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}

function work(
  samples: Float32Array | null,
  giveUp: (reason: unknown) => void,
  onProgress?: (part: number) => void
) {
  return new Promise<string>((resolve, reject) => {
    worker ??= new Worker(new URL("./speech-worker", import.meta.url), {
      type: "module",
    })
    worker.onerror = () => reject(new Error("The speech worker cannot start."))
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      wait(giveUp)
      if ("progress" in data) onProgress?.(data.progress)
      else if ("error" in data) reject(new Error(data.error))
      else resolve(data.text.trim())
    }
    const question: Question = {
      model: folder(),
      listOfFiles: listOfFiles(),
      language: LANGUAGE,
      webgpu: WEBGPU,
      samples,
    }
    worker.postMessage(question, samples ? [samples.buffer] : [])
  })
}

/** Starts to count the five minutes. */
function wait(giveUp: (reason: unknown) => void) {
  clearTimeout(timer)
  timer = setTimeout(() => {
    stop()
    giveUp(new Error("Speech to text has stood still for too long."))
  }, PATIENCE_MS)
}

/** The next question starts a new worker, with the model that the browser has kept. */
function stop() {
  clearTimeout(timer)
  worker?.terminate()
  worker = undefined
}
