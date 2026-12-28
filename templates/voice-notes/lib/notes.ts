/** A voice note. It lives in this browser and nowhere else. */
export interface Note {
  id: string
  createdAt: number
  /** The format of the audio, such as "audio/webm". Each browser records its own. */
  type: string
  /** Bytes and not a Blob, which Safari cannot keep in a private window. */
  audio: ArrayBuffer
  /** What was said, or null as long as that is not known. */
  text: string | null
}

const STORE = "notes"

/** Opens the database for one piece of work, and resolves when that is safely stored. */
async function withStore<Result>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<Result>
): Promise<Result> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("voice-notes", 1)
    opening.onupgradeneeded = () =>
      opening.result.createObjectStore(STORE, { keyPath: "id" })
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error)
  })
  try {
    return await new Promise<Result>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = work(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

/** All notes, the newest first. */
export async function loadNotes(): Promise<Note[]> {
  const notes: Note[] = await withStore("readonly", (store) => store.getAll())
  return notes.sort((a, b) => b.createdAt - a.createdAt)
}

export async function saveNote(note: Note): Promise<void> {
  await withStore("readwrite", (store) => store.put(note))
}

export async function deleteNote(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id))
}
