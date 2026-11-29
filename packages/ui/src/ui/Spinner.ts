// The small ring that turns while something is read or sent, in the text's
// own colour; it holds still under reduced motion.
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

export const Spinner = <M>(h: Html.H<M>, size: "sm" | "md" = "sm") =>
  h.span
    .class(
      cx(
        "spinner inline-block flex-none animate-spin rounded-full border-2 border-current border-t-transparent opacity-70 motion-reduce:animate-none",
        size === "sm" ? "size-3" : "size-4",
      ),
    )
    .attr("aria-hidden", "true")
