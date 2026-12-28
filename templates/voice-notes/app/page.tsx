import { Notes } from "@/components/notes"

export default function Page() {
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col gap-6 p-4 sm:py-12">
      <header>
        <h1 className="text-2xl font-semibold">Voice notes</h1>
        <p className="text-sm text-muted-foreground">
          Say it, and read it later. Notes stay in this browser. Only their
          sound goes to a speech model, to be written down.
        </p>
      </header>
      <Notes />
    </main>
  )
}
