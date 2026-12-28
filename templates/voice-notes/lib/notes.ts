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

export async function saveNote(note: Note): Promise<void> {
  await withStore("readwrite", (store) => store.put(note))
}

/** Adds the text to a note. False if somebody has deleted it in the meantime, perhaps in another tab. */
export async function saveText(id: string, text: string): Promise<boolean> {
  let found = false
  await withStore("readwrite", (store) => {
    const request: IDBRequest<Note | undefined> = store.get(id)
    request.onsuccess = () => {
      if (!request.result) return
      found = true
      store.put({ ...request.result, text })
    }
  })
  return found
}

export async function deleteNote(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id))
}
