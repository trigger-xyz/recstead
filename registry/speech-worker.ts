import {
  env,
  LogitsProcessor,
  LogitsProcessorList,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
  type Tensor,
} from "@huggingface/transformers"

// This worker runs the speech model beside the page, which therefore stays responsive. Its
// settings are in transcribe-in-browser.ts.

/** Samples in a second, as the model expects them. */
const RATE = 16_000

export type Question = {
  /** The address of the folder with the files of the model. */
  model: string
  /** The address under which the browser keeps a list of these files. */
  listOfFiles: string
  /** Such as "en". Without it the model finds out. */
  language: string | undefined
  /** Whether half of the model may run on the graphics card. */
  webgpu: boolean
  /** What the user said, or null to download the model ahead. */
  samples: Float32Array | null
}
export type Answer = { progress: number } | { text: string } | { error: string }
const answer = (message: Answer) => self.postMessage(message)

// Your bundler has put the runtime next to this file. Without this line it would come from
// cdn.jsdelivr.net.
delete env.backends.onnx.wasm?.wasmPaths

let speech: Promise<AutomaticSpeechRecognitionPipeline> | undefined

self.onmessage = async ({ data }: MessageEvent<Question>) => {
  try {
    speech ??= load(data)
    const ready = await speech
    let text = ""
    for (const part of data.samples ? parts(data.samples) : []) {
      // The page ends a worker from which it has heard nothing for five minutes.
      answer({ progress: 1 })
      text += await transcribe(ready, part, data.language)
    }
    answer({ text })
  } catch (error) {
    answer({ error: String(error) })
  }
}

async function load({ model, listOfFiles, language, webgpu }: Question) {
  // The library puts these two before the name of each file. The second is meant for the paths of
  // huggingface.co, and the files are already in this folder.
  env.remoteHost = model
  env.remotePathTemplate = "."
  const { gpu } = navigator as Navigator & Graphics
  const card = webgpu ? await gpu?.requestAdapter() : null
  const fast = card?.features.has("shader-f16")
  const device = fast ? "webgpu" : "wasm"
  const dtype = fast ? "fp16" : "q8"
  const files: string[] = []
  const speech = await pipeline("automatic-speech-recognition", "whisper", {
    // The library knows the first half of the model under two names.
    device: {
      model: device,
      encoder_model: device,
      decoder_model_merged: "wasm",
    },
    dtype: { model: dtype, encoder_model: dtype, decoder_model_merged: "q8" },
    progress_callback: (event) => {
      if (event.status === "progress_total")
        answer({ progress: event.progress / 100 })
      if (event.status === "done") files.push(model + event.file)
    },
  })
  try {
    // hasSpeechModel() looks whether the browser still has all of them.
    const cache = await caches.open(env.cacheKey)
    await cache.put(listOfFiles, new Response(JSON.stringify(files)))
  } catch {
    // This browser or this window keeps nothing.
  }
  const tokens = tokensOf(speech)
  if (!tokens.lang_to_id)
    throw new Error(
      "This speech model has no languages. Take a multilingual one."
    )
  if (language && languageOf(tokens, language) === undefined)
    throw new Error(
      `The speech model does not know the language "${language}".`
    )
  return speech
}

/** The model hears 30 seconds at a time. A longer recording is cut where it is quietest. */
function* parts(samples: Float32Array) {
  const moment = 0.3 * RATE
  while (samples.length > 30 * RATE) {
    let cut = 0
    let least = Infinity
    for (let at = 20 * RATE; at + moment <= 30 * RATE; at += moment / 3) {
      const power = samples
        .subarray(at, at + moment)
        .reduce((sum, sample) => sum + sample * sample, 0)
      if (power > least) continue
      least = power
      cut = at + moment / 2
    }
    yield samples.subarray(0, cut)
    samples = samples.subarray(cut)
  }
  yield samples
}

async function transcribe(
  speech: AutomaticSpeechRecognitionPipeline,
  samples: Float32Array,
  language?: string
) {
  const { model, processor, tokenizer } = speech
  const tokens = tokensOf(speech)
  const processors = new LogitsProcessorList()
  processors.push(new Beginning(tokens, language))
  const { input_features } = await processor(samples)
  const written = (await model.generate({
    inputs: input_features,
    decoder_input_ids: [tokens.decoder_start_token_id],
    logits_processor: processors,
    suppress_tokens: tokens.suppress_tokens.filter(
      (id) => id !== nobody(tokens)
    ),
    begin_suppress_tokens: [],
    // Unclear speech can make the model repeat itself without end.
    no_repeat_ngram_size: 20,
  })) as Tensor
  return tokenizer.decode(written.tolist()[0], { skip_special_tokens: true })
}

/** What older versions of TypeScript do not know about a browser. */
type Graphics = {
  gpu?: {
    requestAdapter(): Promise<{ features: ReadonlySet<string> } | null>
  }
}

/** From the file generation_config.json of a Whisper model. */
type Tokens = {
  decoder_start_token_id: number
  lang_to_id: Record<string, number>
  task_to_id: { transcribe: number }
  no_timestamps_token_id: number
  eos_token_id: number
  suppress_tokens: number[]
}
const tokensOf = ({ model }: AutomaticSpeechRecognitionPipeline) =>
  model.generation_config as unknown as Tokens
const nobody = (tokens: Tokens) => tokens.no_timestamps_token_id - 1
/** The model writes "en" for "en-US". */
const languageOf = ({ lang_to_id }: Tokens, name: string) =>
  lang_to_id[`<|${name.toLowerCase().split("-")[0]}|>`]

/**
 * Whisper writes three tokens before the text: the language, the task, and that it leaves out
 * the times. By itself the library always writes "English" there. This lets the model choose the
 * language, and ends the text if nobody seems to speak. Whisper would invent a sentence.
 */
class Beginning extends LogitsProcessor {
  tokens: Tokens
  language: string | undefined
  constructor(tokens: Tokens, language?: string) {
    super()
    this.tokens = tokens
    this.language = language
  }
  _call(written: bigint[][], logits: Tensor) {
    const position = written[0]?.length ?? 0
    if (position > 3) return logits
    const scores = logits.data as Float32Array
    const { task_to_id, no_timestamps_token_id } = this.tokens
    const next =
      position === 1
        ? this.first(scores)
        : position === 2
          ? task_to_id.transcribe
          : no_timestamps_token_id
    scores.fill(-Infinity)
    scores[next] = 0
    return logits
  }
  first(scores: Float32Array) {
    const { lang_to_id, eos_token_id } = this.tokens
    const of = (token = -1) => scores[token] ?? -Infinity
    const most = scores.reduce((most, score) => Math.max(most, score))
    const all = scores.reduce((sum, score) => sum + Math.exp(score - most), 0)
    // In our tests this was above 0.7 for silence, noise and typing, and
    // below 0.6 for speech.
    if (Math.exp(of(nobody(this.tokens)) - most) / all > 0.66)
      return eos_token_id
    const named = languageOf(this.tokens, this.language ?? "")
    if (named !== undefined) return named
    // A single word fits several languages, so the browser's goes first.
    const mine = languageOf(this.tokens, navigator.language)
    if (mine !== undefined) scores[mine] = of(mine) + 2
    return Object.values(lang_to_id).reduce((a, b) => (of(b) > of(a) ? b : a))
  }
}
