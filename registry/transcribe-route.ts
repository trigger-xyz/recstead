// The OpenAI API, or any service with the same endpoint.
const API = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"
const MODEL = "gpt-transcribe"
const MAX_BYTES = 4 * 1024 * 1024
/** What browsers record, and the file name that tells the API which format it is. */
const EXTENSIONS = new Map([
  ["audio/webm", "webm"],
  ["audio/ogg", "ogg"],
  ["audio/mp4", "m4a"],
])

// Anyone who can call this spends your API credit. Before you deploy it, check
// who the user is and limit how often they can call it.
export async function POST(request: Request) {
  const key = process.env.OPENAI_API_KEY?.trim() ?? ""
  // Not with a line break inside: the error for that would repeat the whole key in your log.
  if (!/^[!-~]+$/.test(key)) {
    console.error("Put your key in OPENAI_API_KEY, in .env.local.")
    return refuse(500, "The server has no API key")
  }
  const [type = ""] = (request.headers.get("content-type") ?? "").split(";")
  const format = type.trim().toLowerCase()
  const extension = EXTENSIONS.get(format)
  if (!extension) return refuse(415, "Unsupported audio format")

  try {
    const recording = await readRecording(request)
    if (!recording) return refuse(413, "Empty or too large")
    const form = new FormData()
    form.append(
      "file",
      new File(recording, `recording.${extension}`, { type: format })
    )
    form.append("model", MODEL)
    const answer = await fetch(`${API}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: request.signal,
    })
    const { text, error }: Answer =
      (await answer.json().catch(() => null)) ?? {}
    if (!answer.ok) {
      // Such as invalid_api_key. The message stays out of your log, because some services repeat the key in it.
      const reason = [error?.code, error?.type].find(
        (name) => typeof name === "string" && /^[a-z_]+$/.test(name)
      )
      throw new Error(`The API answered ${answer.status} (${reason ?? "?"})`)
    }
    if (typeof text !== "string") throw new Error("The answer has no text")
    return Response.json({ text })
  } catch (error) {
    // When the user cancels, that is no failure, and nobody reads this answer.
    if (!request.signal.aborted) console.error("Transcription failed", error)
    return refuse(502, "Transcription failed")
  }
}

/** What the API answers. */
interface Answer {
  text?: unknown
  error?: { code?: unknown; type?: unknown }
}

/** The recording, or null if it is empty or too large. */
async function readRecording(request: Request) {
  // Refuse before reading: a browser that is still sending does not listen for an answer.
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return null
  // Count as well, because a proxy may drop the Content-Length.
  const reader = request.body?.getReader()
  const parts: BlobPart[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  return size > 0 ? parts : null
}

function refuse(status: number, error: string) {
  return Response.json({ error }, { status })
}
