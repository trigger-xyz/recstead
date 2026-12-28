import { transcribe } from "ai"

// Any model for recorded audio from https://vercel.com/ai-gateway/models?modality=audio:transcription
const MODEL = "openai/gpt-transcribe"
const MAX_BYTES = 4 * 1024 * 1024

// Anyone who can call this spends your credit. Before you deploy it, check who
// the user is and limit how often they can call it.
export async function POST(request: Request) {
  try {
    const recording = await readRecording(request)
    if (!recording) return refuse(413, "Empty or too large")
    const { text } = await transcribe({
      model: MODEL,
      audio: await new Blob(recording).arrayBuffer(),
      abortSignal: request.signal,
    })
    return Response.json({ text })
  } catch (error) {
    // When the user cancels, that is no failure, and nobody reads this answer.
    // Log only the message: the SDK's errors contain the whole recording.
    if (!request.signal.aborted)
      console.error("Transcription failed", String(error))
    return refuse(502, "Transcription failed")
  }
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
