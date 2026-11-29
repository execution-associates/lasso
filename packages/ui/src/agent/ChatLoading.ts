// A chat that is not there yet, drawn as the chat it will be: the reading
// column with a few turns' worth of skeleton (a prompt on its accent rule, an
// answer's lines), one status line where the newest turn will land (a bot
// starting, a session being read), and the composer in its place, disabled,
// saying what it waits for. Never a blank box with a word in it.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import type { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { AppRoute } from "../routes.ts"
import { cx } from "../ui/cx.ts"
import { Spinner } from "../ui/Spinner.ts"
import { ChatView } from "./Chat.ts"

const bar = <M>(h: Html.H<M>, width: string) =>
  h.span.class(cx("block h-3 animate-pulse bg-fill", width)).attr("aria-hidden", "true")

/** One turn's shape: what was asked on its rule, then the answer's lines. */
const turn = <M>(h: Html.H<M>, key: string, lines: ReadonlyArray<string>) =>
  h.div
    .key(key)
    .class("chat-skeleton-turn flex flex-col gap-3 py-2")
    .attr("aria-hidden", "true")
    .children(
      h.div
        .class("flex flex-col gap-2 border-l-2 border-accent bg-here px-4 py-3 opacity-60")
        .children(bar(h, "w-1/2")),
      h.div.class("flex flex-col gap-2 px-1").children(lines.map((width) => bar(h, width))),
    )

export interface ChatLoadingOptions {
  /** What the chat is called, for its section. */
  readonly title: string
  /** The status where the newest turn will be: "Starting eba…", "Loading the session…". */
  readonly status: string
  /** The composer's placeholder while it waits. */
  readonly placeholder: string
}

export const ChatLoading = <M>(h: Html.H<M>, options: ChatLoadingOptions) =>
  h.section
    .class("chat-view chat-loading flex min-h-0 min-w-0 flex-1 flex-col bg-plate")
    .attr("aria-label", `Chat with ${options.title}`)
    .attr("aria-busy", "true")
    .children(
      h.div
        .class("chat-scroll flex min-h-0 flex-1 flex-col-reverse overflow-y-auto")
        .children(
          h.div
            .class("chat-stream chat-column flex w-full flex-col gap-2 pt-6 pb-4")
            .children(
              h.div
                .class("loading-reveal flex flex-col gap-2")
                .children(
                  turn(h, "a", ["w-full", "w-11/12", "w-3/5"]),
                  turn(h, "b", ["w-full", "w-4/5"]),
                ),
              h.p
                .class("chat-loading-status flex items-center gap-2 py-2 text-13 text-muted")
                .attr("role", "status")
                .attr("aria-live", "polite")
                .children(Spinner(h), options.status),
            ),
        ),
      h.div
        .class("compose chat-compose chat-column relative w-full flex-none pt-2 pb-3")
        .children(
          h.div
            .class("compose-box flex items-end gap-2 rounded-input border border-input bg-fill p-1")
            .children(
              h.textarea
                .class(
                  "compose-field min-h-child min-w-0 flex-1 resize-none border-0 bg-transparent py-1 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("rows", "1")
                .attr("aria-label", `Message ${options.title}`)
                .attr("placeholder", options.placeholder)
                .disabled(true),
            ),
        ),
    )

/**
 * An agent's or a bot's chat: its Chat view once its session has been read,
 * until then the chat's own shape, waiting.
 */
export const ChatOrLoading = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  name: string = terminal.title,
  terminalAt?: AppRoute,
): View.Content<AppMessage, never> =>
  model.world.transcripts[terminal.address] === undefined
    ? ChatLoading(h, {
        title: name,
        status: `Loading ${name}'s session…`,
        placeholder: `Loading ${name}'s session…`,
      })
    : (ChatView(h, model, terminal, name, terminalAt) as View.Content<AppMessage, never>)
