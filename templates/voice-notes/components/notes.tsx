"use client"

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react"
import { CopyIcon, Trash2Icon } from "lucide-react"
import type { RecordingResult } from "recstead"

import { Button } from "@/components/ui/button"
import { VoiceRecorder } from "@/components/voice-recorder"
import {
  deleteNote,
  loadNote,
  loadNotes,
  saveNote,
  saveText,
  type Note,
} from "@/lib/notes"

/** The text of a note is on its way, or what came of that. */
type Work = "running" | "done" | "failed"

const timeOf = ({ createdAt }: Note) =>
  new Date(createdAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })

/** Lets the server write down what was said, and stores that. Null if somebody has deleted the note. */
async function writeDown({ id, type, audio }: Note) {
  // Another tab can have deleted the note, or written it down. Then the server has nothing to do.
  const stored = await loadNote(id)
  if (!stored) return null
  if (stored.text !== null) return stored.text
  const response = await fetch("/api/transcribe", {
    method: "POST",
    headers: { "Content-Type": type },
    body: audio,
    // After two minutes without an answer the note offers to try again.
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`The server answered ${response.status}`)
  const { text } = (await response.json()) as { text: string }
  return saveText(id, text)
}

/** Records voice notes, keeps them in this browser and lets the server write down what was said. */
export function Notes() {
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [work, setWork] = useState<Record<string, Work>>({})
  const [problem, setProblem] = useState("")
  /** When the deleted notes were made. People who listen to the page hear of each, also of one from another tab. */
  const [deleted, setDeleted] = useState<Record<string, string>>({})
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    loadNotes().then(setNotes, () =>
      setProblem("This browser does not let the page keep notes.")
    )
  }, [])

  function forget(note: Note) {
    setNotes((notes) => (notes ?? []).filter(({ id }) => id !== note.id))
    setDeleted((deleted) => ({ ...deleted, [note.id]: timeOf(note) }))
  }

  async function transcribe(note: Note) {
    const { id } = note
    const report = (now: Work) => setWork((work) => ({ ...work, [id]: now }))
    setProblem("")
    report("running")
    try {
      const text = await writeDown(note)
      if (text === null) return forget(note)
      setNotes((notes) =>
        (notes ?? []).map((note) => (note.id === id ? { ...note, text } : note))
      )
      report("done")
    } catch (error) {
      // The note stays, and offers to try again.
      console.error(error)
      report("failed")
    }
  }

  async function remove(note: Note) {
    try {
      await deleteNote(note.id)
      forget(note)
      setProblem("")
    } catch (error) {
      console.error(error)
      setProblem("The note could not be deleted.")
    }
  }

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

  return (
    <>
      <VoiceRecorder onSave={add} />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div role="log" className="sr-only">
        {Object.entries(deleted).map(([id, time]) => (
          <p key={id}>The note of {time} is deleted.</p>
        ))}
      </div>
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
            work={work[note.id]}
            list={list}
            onTranscribe={() => transcribe(note)}
            onDelete={() => {
              if (confirm("Delete this note?")) void remove(note)
            }}
          />
        ))}
      </ul>
    </>
  )
}

function NoteCard({
  note,
  work,
  list,
  onTranscribe,
  onDelete,
}: {
  note: Note
  work: Work | undefined
  list: RefObject<HTMLUListElement | null>
  onTranscribe: () => void
  onDelete: () => void
}) {
  const { createdAt, type, audio, text } = note
  const card = useRef<HTMLLIElement>(null)
  const words = useRef<HTMLDivElement>(null)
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

  // The note can go while the keyboard's focus is in it, also because of another tab. Then the list gets that.
  useLayoutEffect(() => {
    const leaving = card.current
    const next = list.current
    return () => {
      if (leaving?.contains(document.activeElement)) next?.focus()
    }
  }, [list])

  const time = timeOf(note)
  return (
    <li
      ref={card}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
    >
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
      <div
        ref={words}
        tabIndex={-1}
        className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {text !== null ? (
          <p className="wrap-anywhere whitespace-pre-wrap">
            {text || (
              <span className="text-muted-foreground">Nothing was said.</span>
            )}
          </p>
        ) : work === "running" ? (
          <p className="animate-pulse text-muted-foreground">
            Writing it down…
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            This note has no text yet.
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // The button is about to go, and the keyboard's focus stays with the note.
                words.current?.focus()
                onTranscribe()
              }}
            >
              Write it down
            </Button>
          </p>
        )}
      </div>
      <p role="status" className="sr-only">
        {work === "failed"
          ? `The note of ${time} could not be written down.`
          : work === "done"
            ? `The note of ${time} ${text ? "is written down" : "has no words"}.`
            : ""}
      </p>
      <audio ref={player} controls className="h-10 w-full" />
    </li>
  )
}
