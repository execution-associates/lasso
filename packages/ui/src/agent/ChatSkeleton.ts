// The shape a chat's stream takes while its session is being read: a few
// turns' worth of skeleton (a prompt on its accent rule, an answer's lines) and
// one status line where the newest turn will land. Shared by a chat that has
// no terminal yet and one whose composer already works.
import type { Html } from "@effect/ui/html"
import { cx } from "../ui/cx.ts"
import { Spinner } from "../ui/Spinner.ts"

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
        .class("flex flex-col gap-2 rounded-surface bg-here px-4 py-3 opacity-60")
        .children(bar(h, "w-1/2")),
      h.div.class("flex flex-col gap-2 px-1").children(lines.map((width) => bar(h, width))),
    )

/** The skeleton turns, then the status: "Starting eba…", "Loading eba's session…". */
export const ChatSkeleton = <M>(h: Html.H<M>, status: string) => [
  h.div
    .key("skeleton")
    .class("loading-reveal flex flex-col gap-2")
    .children(turn(h, "a", ["w-full", "w-11/12", "w-3/5"]), turn(h, "b", ["w-full", "w-4/5"])),
  h.p
    .key("skeleton-status")
    .class("chat-loading-status flex items-center gap-2 py-2 text-13 text-muted")
    .attr("role", "status")
    .attr("aria-live", "polite")
    .children(Spinner(h), status),
]
