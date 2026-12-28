"use client"

import { useEffect, useRef, useState } from "react"
import { CopyIcon, Trash2Icon } from "lucide-react"
import type { RecordingResult } from "recstead"

import { Button } from "@/components/ui/button"
import { VoiceRecorder } from "@/components/voice-recorder"
import {
  deleteNote,
  loadNotes,
  saveNote,
  saveText,
  type Note,
} from "@/lib/notes"

/** Records voice notes, keeps them in this browser and lets the server write down what was said. */
export function Notes() {
  const [notes, setNotes] = useState<Note[] | null>(null)
  /** The notes that are being written down now. */
  const [running, setRunning] = useState<string[]>([])
  const [problem, setProblem] = useState("")
  /** For people who listen to the page. */
  const [news, setNews] = useState("")
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    loadNotes().then(setNotes, () =>
      setProblem("This browser does not let the page keep notes.")
    )
  }, [])

  /** The recorder keeps the recording until this has succeeded. If it fails, the user can try again. */
  async function add({ blob }: RecordingResult, signal: AbortSignal) {
    const note: Note = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      type: blob.type,
      audio: await blob.arrayBuffer(),
      text: null,
    }
    // The user can press Discard while this is going on, before and after the note is stored.
    signal.throwIfAborted()
    await saveNote(note)
    setNotes((notes) => [note, ...(notes ?? [])])
    if (signal.aborted) await remove(note)
    else void transcribe(note)
  }

  async function transcribe({ id, type, audio }: Note) {
    setProblem("")
    setRunning((running) => [...running, id])
    try {
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": type },
        body: audio,
      })
      if (!response.ok)
        throw new Error(`The server answered ${response.status}`)
      const { text } = (await response.json()) as { text: string }
      const kept = await saveText(id, text)
      setNotes((notes) =>
        (notes ?? []).flatMap((note) =>
          note.id !== id ? note : kept ? { ...note, text } : []
        )
      )
      if (kept) setNews("The note is written down.")
    } catch (error) {
      // The note stays, and offers to try again.
      console.error(error)
      setNews("The note could not be written down.")
    } finally {
      setRunning((running) => running.filter((other) => other !== id))
    }
  }

  /** Resolves with whether the note is gone. */
  async function remove({ id }: Note) {
    try {
      await deleteNote(id)
      setNotes((notes) => (notes ?? []).filter((note) => note.id !== id))
      setProblem("")
      return true
    } catch (error) {
      console.error(error)
      setProblem("The note could not be deleted.")
      return false
    }
  }

  return (
    <>
      <VoiceRecorder onSave={add} />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <p role="status" className="sr-only">
        {news}
      </p>
      {notes?.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No notes yet. Press Record and say something.
        </p>
      )}
      <ul
        ref={list}
        tabIndex={-1}
        aria-label="Notes"
        className="flex flex-col gap-4 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {notes?.map((note) => (
          <NoteCard
            key={note.id}
            note={note}
            running={running.includes(note.id)}
            onTranscribe={() => transcribe(note)}
            onDelete={async () => {
              // The button that has the keyboard's focus goes with the note.
              if (confirm("Delete this note?") && (await remove(note)))
                list.current?.focus()
            }}
          />
        ))}
      </ul>
    </>
  )
}

function NoteCard({
  note: { createdAt, type, audio, text },
  running,
  onTranscribe,
  onDelete,
}: {
  note: Note
  running: boolean
  onTranscribe: () => void
  onDelete: () => void
}) {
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

  const time = new Date(createdAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex items-center gap-1">
        <time
          dateTime={new Date(createdAt).toISOString()}
          className="mr-auto text-xs text-muted-foreground"
        >
          {time}
        </time>
        {text && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Copy the text of ${time}`}
            onClick={() => navigator.clipboard.writeText(text)}
          >
            <CopyIcon />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Delete the note of ${time}`}
          onClick={onDelete}
        >
          <Trash2Icon />
        </Button>
      </div>
      {text !== null ? (
        <p className="wrap-anywhere whitespace-pre-wrap">
          {text || (
            <span className="text-muted-foreground">Nothing was said.</span>
          )}
        </p>
      ) : running ? (
        <p className="animate-pulse text-muted-foreground">Writing it down…</p>
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          This note has no text yet.
          <Button variant="outline" size="sm" onClick={onTranscribe}>
            Write it down
          </Button>
        </p>
      )}
      <audio ref={player} controls className="h-10 w-full" />
    </li>
  )
}
