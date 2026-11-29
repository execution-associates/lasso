// Files in an answer typed on an ask's card, as Claude Code shows them: a
// pasted or dropped image reads "[Image 1]" in the field while it goes to the
// asker's machine (/api/paste-file), and the answer that is sent names its
// path there in place of the shorthand.
import { Mount } from "@effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { pastedFile, uploadPaste } from "../terminal/clipboard.ts"

/** One file of a draft: its number in the shorthand, and its path once it has landed. */
export const DraftFile = Schema.Struct({
  id: Schema.String,
  n: Schema.Number,
  kind: Schema.Literals(["Image", "File"]),
  path: Schema.NullOr(Schema.String),
})
export type DraftFile = typeof DraftFile.Type

/** What the field reports: files starting to go (with where the paste landed), then each one's end. */
export const AnswerFileEvent = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("sending"),
    files: Schema.Array(Schema.Struct({ id: Schema.String, image: Schema.Boolean })),
    start: Schema.Number,
    end: Schema.Number,
  }),
  Schema.Struct({ phase: Schema.Literal("landed"), id: Schema.String, path: Schema.String }),
  Schema.Struct({ phase: Schema.Literal("failed"), id: Schema.String, reason: Schema.String }),
])
export type AnswerFileEvent = typeof AnswerFileEvent.Type

const shorthand = (file: Pick<DraftFile, "kind" | "n">): string => `[${file.kind} ${file.n}]`

/**
 * The draft with new files' shorthand put where they were pasted, and the
 * draft's files with them added, numbered on from the last.
 */
export const addFiles = (
  text: string,
  files: ReadonlyArray<DraftFile>,
  event: Extract<AnswerFileEvent, { phase: "sending" }>,
): { readonly text: string; readonly files: ReadonlyArray<DraftFile> } => {
  const first = files.reduce((top, one) => Math.max(top, one.n), 0) + 1
  const added = event.files.map((one, index): DraftFile => ({
    id: one.id,
    n: first + index,
    kind: one.image ? "Image" : "File",
    path: null,
  }))
  const start = Math.max(0, Math.min(event.start, text.length))
  const end = Math.max(start, Math.min(event.end, text.length))
  const before = text.slice(0, start)
  const after = text.slice(end)
  const inserted = added.map(shorthand).join(" ")
  const lead = before === "" || /\s$/.test(before) ? "" : " "
  const trail = after === "" || /^\s/.test(after) ? "" : " "
  return { text: `${before}${lead}${inserted}${trail}${after}`, files: [...files, ...added] }
}

/** A file that could not go: its shorthand taken out of the draft. */
export const dropFile = (
  text: string,
  files: ReadonlyArray<DraftFile>,
  id: string,
): { readonly text: string; readonly files: ReadonlyArray<DraftFile> } => {
  const gone = files.find((one) => one.id === id)
  if (!gone) return { text, files }
  return {
    text: text.replace(shorthand(gone), "").replace(/ {2,}/g, " "),
    files: files.filter((one) => one.id !== id),
  }
}

/**
 * The answer as it is sent: each shorthand the draft still holds replaced by
 * its file's path. `waiting` when one it holds has not landed yet.
 */
export const resolveFiles = (
  text: string,
  files: ReadonlyArray<DraftFile>,
): { readonly text: string; readonly waiting: boolean } => {
  let waiting = false
  const resolved = text.replace(/\[(Image|File) (\d+)\]/g, (whole, kind: string, n: string) => {
    const file = files.find((one) => one.kind === kind && one.n === Number(n))
    if (!file) return whole
    if (file.path === null) {
      waiting = true
      return whole
    }
    return file.path
  })
  return { text: resolved, waiting }
}

let uploads = 0

/** What the watcher reports: which answer field, and what happened to its files. */
export type FieldFileEvent = { readonly field: string; readonly event: AnswerFileEvent }

/**
 * One watcher for every answer field, on the app's root: a file pasted or
 * dropped on a textarea marked `data-answer-field` goes to the machine its
 * `data-answer-machine` names (this one when "") and the field shows its
 * shorthand. Pasted text stays the field's own.
 */
export const AnswerPastes = Mount.makeStream("AnswerPastes", { args: {} }, (_node: HTMLElement) =>
  Stream.callback<FieldFileEvent>(
    Effect.fnUntraced(function* (queue) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const fieldOf = (target: EventTarget | null) =>
            target instanceof HTMLTextAreaElement && target.dataset.answerField ? target : null
          const send = (field: HTMLTextAreaElement, files: ReadonlyArray<File>) => {
            const key = field.dataset.answerField ?? ""
            const machine = field.dataset.answerMachine ?? ""
            const named = files.map((file) => {
              uploads += 1
              return { file, id: `upload-${uploads}` }
            })
            Queue.offerUnsafe(queue, {
              field: key,
              event: {
                phase: "sending",
                files: named.map(({ file, id }) => ({ id, image: file.type.startsWith("image/") })),
                start: field.selectionStart,
                end: field.selectionEnd,
              },
            })
            for (const { file, id } of named) {
              uploadPaste(file, machine).then(
                (path) =>
                  Queue.offerUnsafe(queue, { field: key, event: { phase: "landed", id, path } }),
                (error: unknown) =>
                  Queue.offerUnsafe(queue, {
                    field: key,
                    event: {
                      phase: "failed",
                      id,
                      reason: error instanceof Error ? error.message : String(error),
                    },
                  }),
              )
            }
          }
          const onPaste = (event: ClipboardEvent) => {
            const field = fieldOf(event.target)
            const file = field ? pastedFile(event.clipboardData) : undefined
            if (!field || !file) return
            event.preventDefault()
            send(field, [file])
          }
          const onDragOver = (event: DragEvent) => {
            if (fieldOf(event.target) && event.dataTransfer?.types.includes("Files"))
              event.preventDefault()
          }
          const onDrop = (event: DragEvent) => {
            const field = fieldOf(event.target)
            const files = Array.from(event.dataTransfer?.files ?? [])
            if (!field || files.length === 0) return
            event.preventDefault()
            send(field, files)
          }
          // The document's, not the node's: a card may sit in a dialog drawn outside it.
          document.addEventListener("paste", onPaste)
          document.addEventListener("dragover", onDragOver)
          document.addEventListener("drop", onDrop)
          return () => {
            document.removeEventListener("paste", onPaste)
            document.removeEventListener("dragover", onDragOver)
            document.removeEventListener("drop", onDrop)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)
