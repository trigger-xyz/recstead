"use client"

import { useEffect, useRef, useState } from "react"
import { CopyIcon, Trash2Icon } from "lucide-react"
import type { RecordingResult } from "recstead"

import { Button } from "@/components/ui/button"
import { VoiceRecorder } from "@/components/voice-recorder"
import { deleteNote, loadNotes, saveNote, type Note } from "@/lib/notes"

/** Records voice notes, keeps them in this browser and lets the server write down what was said. */
export function Notes() {
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [running, setRunning] = useState<string[]>([])
  const [problem, setProblem] = useState("")
  /** Notes that were deleted while the server was still working on them. */
  const deleted = useRef(new Set<string>())

  useEffect(() => {
    loadNotes().then(setNotes, () =>
      setProblem("This browser does not let the page keep notes.")
    )
  }, [])

  /** The recorder keeps the recording until this has succeeded. If it fails, the user can try again. */
  async function add({ blob }: RecordingResult) {
    const note: Note = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      type: blob.type,
      audio: await blob.arrayBuffer(),
      text: null,
    }
    await saveNote(note)
    setNotes((notes) => [note, ...(notes ?? [])])
    void transcribe(note)
  }

  async function transcribe(note: Note) {
    setRunning((running) => [...running, note.id])
    try {
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": note.type },
        body: note.audio,
      })
      if (!response.ok)
        throw new Error(`The server answered ${response.status}`)
      const { text } = (await response.json()) as { text: string }
      if (deleted.current.has(note.id)) return
      const written = { ...note, text }
      await saveNote(written)
      setNotes((notes) =>
        (notes ?? []).map((other) => (other.id === note.id ? written : other))
      )
    } catch (error) {
      // The note stays, and offers to try again.
      console.error(error)
    } finally {
      setRunning((running) => running.filter((id) => id !== note.id))
    }
  }

  async function remove(note: Note) {
    if (!confirm("Delete this note?")) return
    deleted.current.add(note.id)
    await deleteNote(note.id)
    setNotes((notes) => (notes ?? []).filter(({ id }) => id !== note.id))
  }

  return (
    <>
      <VoiceRecorder onSave={add} />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {notes?.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No notes yet. Press Record and say something.
        </p>
      )}
      <ul className="flex flex-col gap-4" aria-label="Notes">
        {notes?.map((note) => (
          <li
            key={note.id}
            className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
          >
            <div className="flex items-center gap-1">
              <time
                dateTime={new Date(note.createdAt).toISOString()}
                className="mr-auto text-xs text-muted-foreground"
              >
                {new Date(note.createdAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>
              {note.text && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Copy the text"
                  onClick={() => navigator.clipboard.writeText(note.text ?? "")}
                >
                  <CopyIcon />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label="Delete the note"
                onClick={() => remove(note)}
              >
                <Trash2Icon />
              </Button>
            </div>
            {note.text !== null ? (
              <p className="whitespace-pre-wrap">
                {note.text || (
                  <span className="text-muted-foreground">
                    Nothing was said.
                  </span>
                )}
              </p>
            ) : running.includes(note.id) ? (
              <p role="status" className="animate-pulse text-muted-foreground">
                Writing it down…
              </p>
            ) : (
              <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                This note has no text yet.
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => transcribe(note)}
                >
                  Write it down
                </Button>
              </p>
            )}
            <Player note={note} />
          </li>
        ))}
      </ul>
    </>
  )
}

function Player({ note: { audio, type } }: { note: Note }) {
  const player = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const element = player.current
    const url = URL.createObjectURL(new Blob([audio], { type }))
    element?.setAttribute("src", url)
    return () => {
      element?.removeAttribute("src")
      URL.revokeObjectURL(url)
    }
  }, [audio, type])
  return <audio ref={player} controls className="h-10 w-full" />
}
