// A chat with no terminal yet (a bot starting), drawn as the chat it will be:
// the reading column with the skeleton turns and its status, and the composer
// in its place, disabled, saying what it waits for, since there is nothing to
// type into. Never a blank box with a word in it.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import type { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { AppRoute } from "../routes.ts"
import { ChatSkeleton } from "./ChatSkeleton.ts"
import { ChatView } from "./Chat.ts"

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
            .children(ChatSkeleton(h, options.status)),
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
 * An agent's or a bot's chat. Its composer works at once: until its session
 * has been read the stream shows the skeleton and the status, but a message
 * goes straight to the terminal, which never waits on the transcript.
 */
export const ChatOrLoading = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  name: string = terminal.title,
  terminalAt?: AppRoute,
  status: string = `Loading ${name}'s session…`,
  /** Drawn inside its page's pane (ChatView's `inPane`). */
  inPane: boolean = false,
): View.Content<AppMessage, never> =>
  ChatView(h, model, terminal, name, terminalAt, status, inPane) as View.Content<
    AppMessage,
    never
  >
