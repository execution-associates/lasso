// A bot's picture, round, as today's lasso draws it beside the bot: the image
// lasso keeps in its folder (GET /api/bots/<name>/avatar), over its initial on
// the accent, which shows whenever it has none. `rev` changes after an upload,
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
        "bot-picture inline-grid flex-none place-items-center overflow-hidden rounded-full bg-accent bg-cover bg-center font-label font-bold text-surface uppercase",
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
    .style({ backgroundImage: `url("${pictureUrl(name, options.rev ?? 0)}")` })
    .children(name.slice(0, 1))
