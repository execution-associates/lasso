// Now's Bots: one tile per bot, in the person's own order (the rail's,
// kept by lasso), each its picture, its name and one status line with the
// rail's mark. A tile is one link to the bot; a right click opens the rail
// row's menu. Read from the world Now already has; nothing is fetched here.
import type { Html } from "@effect/ui/html"
import type { Bot } from "@lasso/protocol"
import { openAsks } from "../domain/chat.ts"
import { attention, botState, terminalOfBot, type Asking } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { botRoute, href } from "../routes.ts"
import { Mark, type MarkKind } from "../ui.ts"
import { BotPicture } from "../ui/BotPicture.ts"
import { Kicker } from "../ui/Kicker.ts"
import { SkeletonTiles } from "../ui/Loading.ts"

export interface TileState {
  readonly mark: MarkKind
  readonly text: string
  readonly tone: "accent" | "bad" | "ink" | "muted"
  /** Stopped (or held): drawn dimmed, as the rail draws it. */
  readonly off: boolean
}

/**
 * A bot's one line. Down (its outage alerted, and not held) comes first,
 * then the rail's state: asking (with how many open asks), herdr-core's word
 * for a running bot (working, idle, done, error), starting, stopped.
 */
export const tileState = (world: Asking, bot: Bot): TileState => {
  if (bot.health?.down === true && !bot.held && !bot.hold)
    return { mark: "error", text: "down", tone: "bad", off: false }
  const state = botState(world, bot)
  switch (state) {
    case "stopped":
      return { mark: "stopped", text: "stopped", tone: "muted", off: true }
    case "starting":
      return { mark: "starting", text: "starting", tone: "muted", off: false }
    case "needs-you": {
      const asks = openAsks(world.asks).filter((ask) => ask.bot === bot.name).length
      return {
        mark: "needs-you",
        text: asks > 0 ? `asks ${asks}` : "needs you",
        tone: "accent",
        off: false,
      }
    }
    case "running": {
      // herdr-core's word for its terminal (Claude Code reports it): working,
      // idle, done or error; a bot whose session has said nothing yet is only running.
      const terminal = terminalOfBot(world.terminals, bot.name)
      const word = terminal ? (terminal.status?.state ?? null) : (bot.status?.state ?? null)
      if (terminal ? attention(terminal) === "working" : word === "working")
        return { mark: "working", text: "working", tone: "ink", off: false }
      if (word === "error") return { mark: "error", text: "error", tone: "bad", off: false }
      return {
        mark: "running",
        text: word === "idle" || word === "done" ? word : "running",
        tone: "muted",
        off: false,
      }
    }
  }
}

const toneClass: Record<TileState["tone"], string> = {
  accent: "text-accent",
  bad: "text-bad",
  ink: "text-ink",
  muted: "text-muted",
}

const Tile = (h: Html.H<AppMessage>, model: AppModel, bot: Bot) => {
  const state = tileState(model.world, bot)
  const target = `bot:${bot.name}`
  return h.a
    .key(bot.name)
    .class(
      "bot-tile flex min-w-0 flex-1 flex-col items-center gap-2 border border-faint bg-plate-deep px-2 py-3 text-center no-underline",
      "hover:border-input-hover hover:bg-hover focus-visible:border-accent",
      state.off && "bot-tile-off",
    )
    .attr("href", href(botRoute(bot.name)))
    .attr("title", `${bot.name} · ${state.text}`)
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target, x, y }), {
      preventDefault: true,
    })
    .children(
      h.span
        .class(state.off && "opacity-50 grayscale")
        .children(BotPicture(h, bot.name, { rev: model.pictureRev[bot.name] ?? 0, size: "tile" })),
      h.span
        .class(
          "bot-tile-name truncate-1 w-full text-13 font-medium",
          state.off ? "text-muted" : "text-strong",
        )
        .children(bot.name),
      h.span
        .class(
          "bot-tile-state flex min-w-0 items-center gap-2 font-mono text-11",
          toneClass[state.tone],
        )
        .children(Mark(h, state.mark, false), h.span.class("truncate-1").children(state.text)),
    )
}

/**
 * The section: absent when lasso has no bots, a row of skeleton tiles while
 * they load (never "no bots" before lasso has answered).
 */
export const BotGrid = (h: Html.H<AppMessage>, model: AppModel) => {
  const { bots, botsLoaded } = model.world
  if (botsLoaded && bots.length === 0) return false
  return h.section
    .key("bots")
    .class("now-bots flex flex-col gap-2")
    .attr("aria-label", "Bots")
    .children(
      h.h2.children(Kicker(h, "Bots", botsLoaded ? bots.length : undefined)),
      botsLoaded
        ? h.ul.class("bot-grid grid grid-tiles gap-2 max-md:grid-cols-3").children(
            bots.map((bot) =>
              h.li
                .key(bot.name)
                .class("flex min-w-0")
                .children(Tile(h, model, bot)),
            ),
          )
        : SkeletonTiles(h, {
            label: "Loading the bots…",
            tiles: 6,
            hook: "bot-grid grid-tiles max-md:grid-cols-3",
          }),
    )
}
