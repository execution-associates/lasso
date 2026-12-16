import { Mount } from "@effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import type { RichAction, RichBlock } from "./rich.ts"
/** What a Doc's editor reports. */
export type DocEditorEvent =
  | { _tag: "Outline"; headings: Array<{ level: number; text: string }>; ownTitle: boolean }
  | { readonly _tag: "Live"; readonly level: string }
  | { readonly _tag: "Offline" }
  | { readonly _tag: "Gone" }
  | { readonly _tag: "Refused"; readonly reason: string }
  | { readonly _tag: "People"; readonly names: ReadonlyArray<string> }

export type RichEditorEvent = DocEditorEvent | { readonly _tag: "Block"; readonly block: RichBlock }

/** The rich editors open now, by their Doc, for the toolbar's and the outline's actions. */
const richEditors = new Map<string, (action: RichAction) => void>()

/** Asks the Doc's open rich editor to do something (a toolbar button, an outline entry). */
export const runRich = (id: string, action: RichAction) => {
  richEditors.get(id)?.(action)
}

export const RichDoc = Mount.makeStream(
  "RichDoc",
  {
    args: {
      id: Schema.String,
      editable: Schema.Boolean,
      byline: Schema.String,
      placeholder: Schema.String,
    },
  },
  (node: HTMLElement, args, changes) =>
    Stream.callback<RichEditorEvent>(
      Effect.fnUntraced(function* (events) {
        const emit = (event: RichEditorEvent) => Queue.offerUnsafe(events, event)
        let wanted = args
        let session: ReturnType<typeof import("./rich.ts").openEditor> | undefined
        let ended = false
        const act = (action: RichAction) => session?.act(action)
        void import("./rich.ts")
          .then(({ openEditor }) => {
            if (ended) return
            session = openEditor(node, wanted, emit)
            richEditors.set(args.id, act)
          })
          .catch(() =>
            emit({ _tag: "Refused", reason: "Could not load the editor. Reload to try again." }),
          )
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            ended = true
            if (richEditors.get(args.id) === act) richEditors.delete(args.id)
            session?.close()
          }),
        )
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            wanted = next
            session?.update(next)
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)
