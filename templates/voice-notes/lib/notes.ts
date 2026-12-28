/** A voice note. It lives in this browser and nowhere else. */
export interface Note {
  id: string
  createdAt: number
  /** The format of the audio, such as "audio/webm". Each browser records its own. */
  type: string
  /** Bytes and not a Blob, because WebKit stored no Blob in a private window when we tried it. */
  audio: ArrayBuffer
  /** What was said, or null as long as that is not known. */
  text: string | null
}

const STORE = "notes"

/** Opens the database for one piece of work, and resolves when that is safely stored. */
async function withStore(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => void
): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("voice-notes", 1)
    opening.onupgradeneeded = () =>
      opening.result.createObjectStore(STORE, { keyPath: "id" })
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error)
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      work(transaction.objectStore(STORE))
    })
  } finally {
    database.close()
  }
}

/** All notes, the newest first. */
export async function loadNotes(): Promise<Note[]> {
  let notes: Note[] = []
  await withStore("readonly", (store) => {
    const request: IDBRequest<Note[]> = store.getAll()
    request.onsuccess = () => (notes = request.result)
  })
  return notes.sort((a, b) => b.createdAt - a.createdAt)
}

/** A note as it is now, because another tab can have changed it. Null if somebody has deleted it. */
export async function loadNote(id: string): Promise<Note | null> {
  let note: Note | null = null
  await withStore("readonly", (store) => {
    const request: IDBRequest<Note | undefined> = store.get(id)
    request.onsuccess = () => (note = request.result ?? null)
  })
  return note
}

export async function saveNote(note: Note): Promise<void> {
  await withStore("readwrite", (store) => store.put(note))
}

/**
 * Adds the text to a note, and resolves with what the note says then. Words that it has already stay: another
 * tab was faster. Spaces alone are no words. Null if somebody has deleted the note in the meantime.
 */
export async function saveText(
  id: string,
  text: string
): Promise<string | null> {
  let kept: string | null = null
  await withStore("readwrite", (store) => {
    const request: IDBRequest<Note | undefined> = store.get(id)
    request.onsuccess = () => {
      if (!request.result) return
      kept = request.result.text?.trim() || text.trim()
      store.put({ ...request.result, text: kept })
    }
  })
  return kept
}

export async function deleteNote(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id))
}
