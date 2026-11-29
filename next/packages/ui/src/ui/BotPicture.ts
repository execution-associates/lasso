// A bot's picture, round, as today's lasso draws it beside the bot: the image
// lasso keeps in its folder (GET /api/bots/<name>/avatar), laid over its initial
// on the accent, which shows whenever it has none. `rev` changes after an upload,
// so the image is read again.
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

export const pictureUrl = (name: string, rev = 0) =>
  `/api/bots/${encodeURIComponent(name)}/avatar${rev > 0 ? `?v=${rev}` : ""}`

export const BotPicture = <M>(
  h: Html.H<M>,
  name: string,
  options: { readonly rev?: number; readonly size?: "row" | "head" | "large" | "tile" } = {},
) =>
  h.span
    .class(
      cx(
        "bot-picture relative inline-grid flex-none place-items-center overflow-hidden rounded-full bg-accent font-label font-bold text-surface uppercase",
        options.size === "tile"
          ? "size-picture-tile text-18"
          : options.size === "large"
            ? "size-8 text-14"
            : options.size === "head"
              ? "size-6 text-12"
              : "size-4 text-11",
      ),
    )
    .attr("aria-hidden", "true")
    .children(
      name.slice(0, 1),
      // A layer over the initial, covering it once the picture loads. A background
      // (not an <img>) so a bot with none (its avatar answers 404) draws nothing
      // there, no broken-image icon, and the initial shows through.
      h.span
        .class("absolute inset-0 bg-cover bg-center")
        .style({ backgroundImage: `url("${pictureUrl(name, options.rev ?? 0)}")` }),
    )
