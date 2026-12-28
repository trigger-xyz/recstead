// The OpenAI API, or any service with the same endpoint.
const API = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"
const MODEL = "gpt-transcribe"
const MAX_BYTES = 4 * 1024 * 1024
/** What browsers record, and the file name that tells the API which format it is. */
const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
}

// Anyone who can call this spends your API credit. Before you deploy it, check
// who the user is and limit how often they can call it.
export async function POST(request: Request) {
  const key = process.env.OPENAI_API_KEY
  if (!key) {
    console.error("Put your key in OPENAI_API_KEY, in .env.local.")
    return refuse(500, "The server has no API key")
  }
  const type = request.headers.get("content-type")?.split(";")[0]?.trim() ?? ""
  const extension = EXTENSIONS[type]
  if (!extension) return refuse(415, "Unsupported audio format")
  const length = request.headers.get("content-length")
  if (!length) return refuse(411, "The request does not say how long it is")
  if (!(Number(length) > 0 && Number(length) <= MAX_BYTES))
    return refuse(413, "Empty or too large")

  const form = new FormData()
  form.append(
    "file",
    new File([await request.arrayBuffer()], `recording.${extension}`, { type })
  )
  form.append("model", MODEL)
  try {
    const answer = await fetch(`${API}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: request.signal,
    })
    if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`)
    const { text } = (await answer.json()) as { text?: unknown }
    if (typeof text !== "string") throw new Error("The answer has no text")
    return Response.json({ text })
  } catch (error) {
    // When the user cancels, that is no failure, and nobody reads this answer.
    if (!request.signal.aborted) console.error("Transcription failed", error)
    return refuse(502, "Transcription failed")
  }
}

function refuse(status: number, error: string) {
  return Response.json({ error }, { status })
}
