// A bot's Connections, as today's throne draws them (src/web/src/components/
// BotSettings.tsx, ConnectionsTab and BotThroneChannel): what a channel is,
// in a sentence; the Throne channel panel, listing what is sending the bot
// messages now; then the servers as cards, filtered All, Channels or Tools,
// a channel marked CHANNEL with the radio glyph and a tool server with its
// type and the wrench. Which servers are channels is the bot's launch (its
// `channels`), a draft of the settings page until saved; a server whose
// source declares claude/channel but is not launched as one says so.
import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Icon } from "../icons.ts"
import { Button } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SwitchBare } from "../ui/Switch.ts"
import { BotConnection, loadConnections } from "./client.ts"
import { emptyClass, errorClass, NotYet } from "./parts.ts"

export const chatServer = "throne-chat"

const Filter = Schema.Literals(["all", "channels", "tools"])
type Filter = typeof Filter.Type

export const BotConnectionsMessage = UiSchema.TaggedEnum({
  SucceededLoad: { connections: Schema.Array(BotConnection) },
  FailedLoad: { absent: Schema.Boolean, reason: Schema.String },
  PickedFilter: { filter: Filter },
  ToggledChannel: { server: Schema.String },
  ClickedConnect: {},
})
const M = BotConnectionsMessage

export const BotConnectionsEvents = UiSchema.TaggedEnum({
  ToggledChannel: { server: Schema.String },
  RequestedConnect: {},
})

export const LoadConnections = Command.make(
  "bot/LoadConnections",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const read = await loadConnections(bot)
      return read.ok
        ? M.SucceededLoad({ connections: read.value })
        : M.FailedLoad({ absent: read.absent, reason: read.reason })
    }),
)

/** The card's second line: what runs, with paths cut to their last segment, or the URL's host and path. */
export const summaryOf = (c: BotConnection): string => {
  const s = c.server
  if (!s) return "not in its .mcp.json"
  if (s.url) {
    try {
      const u = new URL(s.url)
      return u.host + (u.pathname === "/" ? "" : u.pathname)
    } catch {
      return s.url
    }
  }
  const short = (a: string) => (a.includes("/") ? `…/${a.split("/").pop()}` : a)
  return [s.command ?? "", ...s.args].filter(Boolean).map(short).join(" ") || "no command"
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** Whether a row belongs with the channels: launched (in the draft or saved), or able to be. */
const isChannel = (c: BotConnection, launched: ReadonlyArray<string>) =>
  launched.includes(c.name) || c.launched || c.capability === "declared"

export const BotConnections = Html.component({
  name: "BotConnections",
  props: Schema.Struct({
    bot: Schema.String,
    /** Every server launched as a channel, as the settings draft has it now. */
    launched: Schema.Array(Schema.String),
    running: Schema.Boolean,
    chat: Schema.Literals(["unknown", "absent", "present"]),
    connected: Schema.Boolean,
  }),
  model: Schema.Struct({
    reading: Schema.Literals(["reading", "absent", "failed", "ready"]),
    connections: Schema.Array(BotConnection),
    filter: Filter,
    error: Schema.NullOr(Schema.String),
  }),
  message: BotConnectionsMessage,
  events: BotConnectionsEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ reading: "reading", connections: [], filter: "all", error: null }).run(
      LoadConnections.make({ bot: $.props.bot }),
    ),
  update: {
    SucceededLoad: ($, { connections }) => $.evolve({ reading: "ready", connections }),
    FailedLoad: ($, { absent, reason }) =>
      $.evolve({ reading: absent ? "absent" : "failed", error: reason }),
    PickedFilter: ($, { filter }) => $.evolve({ filter }),
    ToggledChannel: ($, { server }) => $.emit(BotConnectionsEvents.ToggledChannel({ server })),
    ClickedConnect: ($) => $.emit(BotConnectionsEvents.RequestedConnect()),
  },
  view: (h, model) => {
    const { bot, launched, running } = h.props
    const rows = model.connections
    const channels = rows.filter((c) => c.name !== chatServer && isChannel(c, launched))
    const tools = rows.filter((c) => c.name !== chatServer && !isChannel(c, launched))
    const chat = rows.find((c) => c.name === chatServer)
    const chatOn = launched.includes(chatServer)
    const shown =
      model.filter === "channels"
        ? channels
        : model.filter === "tools"
          ? tools
          : [...channels, ...tools]

    // ---- the Throne channel panel
    const sourceRow = (key: string, kind: string, name: string, detail: string, on: boolean) =>
      h.li
        .key(key)
        .class("channel-source flex min-w-0 items-baseline gap-2 text-12")
        .children(
          h.span
            .class(
              "h-[6px] w-[6px] flex-none self-center rounded-full",
              on ? "bg-good" : "bg-faint",
            )
            .attr("aria-hidden", "true"),
          h.span
            .class("w-24 flex-none font-mono text-11 uppercase tracking-label text-muted")
            .children(kind),
          h.span.class("flex-none font-mono", on ? "text-strong" : "text-muted").children(name),
          h.span.class("min-w-0 truncate-1 text-muted").children(detail),
        )
    const liveWord = (c: BotConnection) =>
      c.live === "up" ? "running" : c.live === "down" ? "not running" : null
    const sending = [
      ...(chat && chatOn
        ? [
            sourceRow(
              chatServer,
              "People, jobs",
              chatServer,
              [chat.carries, chat.note].filter(Boolean).join(" · "),
              chat.live !== "down",
            ),
          ]
        : []),
      ...channels.map((c) => {
        const on = launched.includes(c.name)
        const detail = [c.carries ?? "MCP server", on ? liveWord(c) : "(off)"]
          .filter(Boolean)
          .join(" · ")
        return sourceRow(c.name, "Connection", c.name, detail, on && c.live !== "down")
      }),
    ]
    const status =
      h.props.chat === "absent"
        ? null
        : h.props.connected && chatOn
          ? h.span
              .class(
                "tag inline-block rounded-chip border border-good px-1 font-mono text-11 uppercase tracking-label text-good",
              )
              .children("on")
          : h.span
              .class(
                "tag inline-block rounded-chip border border-faint px-1 font-mono text-11 uppercase tracking-label text-muted",
              )
              .children("not connected")
    const throneChannel = h.section
      .class("throne-channel flex flex-col gap-3 rounded-surface border border-line p-4")
      .attr("aria-label", "Throne channel")
      .children(
        h.div
          .class("flex flex-col gap-2")
          .children(
            h.span
              .class("flex items-center gap-2")
              .children(
                h.span.class("text-accent").children(Icon(h, "channel")),
                h.h3.class("text-13 font-medium text-strong").children("Throne channel"),
                status ?? false,
              ),
            h.p
              .class("text-12 text-muted")
              .children(
                `How messages reach ${bot} without being asked. Each channel pushes them into its session as Claude Code channel events, and ${bot} answers with that channel's tools. throne-chat carries throne's chat (people, messages, asks and jobs).`,
              ),
          ),
        h.props.chat !== "absent" &&
          !h.props.connected &&
          h.div
            .class("flex flex-wrap items-center gap-3")
            .children(
              h.span.class("text-13 text-muted").children("Not connected to throne's chat yet."),
              Button(h, { label: "Connect it to throne's chat" }).on("click", M.ClickedConnect()),
            ),
        model.reading === "ready" &&
          h.div
            .class("flex flex-col gap-2")
            .children(
              h.span
                .class("text-12 font-medium text-strong")
                .children(`Sending ${bot} messages now`),
              sending.length === 0
                ? h.p
                    .class("text-12 text-muted")
                    .children("Nothing yet. Turn on Channel on a connection below.")
                : h.ul
                    .class("channel-sources flex flex-col gap-1")
                    .attr("aria-label", `Sending ${bot} messages now`)
                    .children(sending),
              !running &&
                sending.length > 0 &&
                h.p
                  .class("text-12 text-warn")
                  .children(`${bot} is stopped, so nothing reaches it until it is started.`),
            ),
      )

    // ---- the cards
    const card = (c: BotConnection) => {
      const on = launched.includes(c.name)
      const channel = isChannel(c, launched)
      const s = c.server
      const vars = s ? Object.keys(s.kind === "stdio" ? s.env : s.headers).length : 0
      const changed = on !== c.launched
      const words = on
        ? `Channel: delivers ${c.carries ?? "messages"} to ${bot}, which answers with its tools.`
        : channel
          ? "Can be a channel — off: it only offers tools, and delivers nothing."
          : "Tools only: the bot calls them; it delivers nothing."
      const detail = [
        vars > 0 ? plural(vars, s?.kind === "stdio" ? "env var" : "header") : null,
        running ? liveWord(c) : null,
        s?.inherited
          ? "Inherited from gateway defaults"
          : s?.gateway
            ? "served by throne’s gateway"
            : s?.managed
              ? "added by throne"
              : null,
      ].filter(Boolean)
      return h.li
        .key(c.name)
        .class(
          "connection-card flex min-w-0 flex-col gap-1 rounded-surface border border-line bg-plate p-3",
          s?.managed && "border-dashed",
        )
        .attr("aria-label", `${c.name}: ${on ? "channel" : channel ? "channel, off" : "tools"}`)
        .children(
          h.span
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.span
                .class(on ? "text-accent" : "text-muted")
                .children(Icon(h, on || channel ? "channel" : "tools")),
              h.span
                .class(
                  "connection-name min-w-0 truncate-1 font-mono text-13 font-medium text-strong",
                )
                .children(c.name),
              changed &&
                h.span
                  .class("h-[6px] w-[6px] flex-none rounded-full bg-accent")
                  .attr("role", "img")
                  .attr("aria-label", "Unsaved changes")
                  .attr("title", "Unsaved: reaches the bot at its next start"),
              h.span
                .class(
                  "connection-kind ml-auto flex-none rounded-chip border px-1 font-mono text-11 uppercase tracking-label",
                  on ? "border-accent text-accent" : "border-faint text-muted",
                )
                .children(on ? "channel" : channel ? "channel · off" : (s?.kind ?? "tools")),
            ),
          h.span
            .class("connection-summary truncate-1 font-mono text-12 text-muted")
            .children(`${on && s ? `${s.kind} · ` : ""}${summaryOf(c)}`),
          h.span.class("connection-words text-12 text-ink").children(words),
          detail.length > 0 && h.span.class("text-12 text-muted").children(detail.join(" · ")),
          c.note !== null &&
            (c.launched || c.capability !== "declared" || c.live === "down") &&
            h.span.class("connection-note text-12 text-warn").children(c.note),
          channel &&
            h.span.class("mt-1 flex items-center gap-2 text-12 text-ink").children(
              SwitchBare(h, {
                on,
                label: `${c.name} as a channel`,
                message: M.ToggledChannel({ server: c.name }),
              }),
              "Channel",
            ),
        )
    }

    return h.div.class("bot-connections flex flex-col gap-4").children(
      h.p
        .class("max-w-prose text-12 text-muted")
        .children(
          "The MCP servers this bot gets. One marked ",
          h.b.class("text-strong").children("channel"),
          " also sends the bot messages (WhatsApp, mail, chat) that it answers without being asked; every other server only offers tools it may call. Keep secrets out of .mcp.json: write ${VAR} in a server's env or headers and set VAR under Environment.",
        ),
      throneChannel,
      model.reading === "reading" && Loading(h, "Loading its connections…"),
      model.reading === "absent" && NotYet(h, "The bot's connections"),
      model.reading === "failed" &&
        h.p
          .class(errorClass)
          .attr("role", "alert")
          .children(model.error ?? ""),
      model.reading === "ready" &&
        h.div.class("flex flex-wrap items-center gap-2").children(
          Segmented(h, {
            label: "Show",
            hook: "connections-filter",
            items: [
              {
                key: "all",
                label: `All ${channels.length + tools.length}`,
                on: model.filter === "all",
                message: M.PickedFilter({ filter: "all" }),
              },
              {
                key: "channels",
                label: `Channels ${channels.length}`,
                on: model.filter === "channels",
                message: M.PickedFilter({ filter: "channels" }),
              },
              {
                key: "tools",
                label: `Tools ${tools.length}`,
                on: model.filter === "tools",
                message: M.PickedFilter({ filter: "tools" }),
              },
            ],
          }),
        ),
      model.reading === "ready" &&
        (shown.length === 0
          ? h.p
              .class(
                cx(
                  emptyClass,
                  "rounded-surface border border-dashed border-line px-3 py-6 text-center",
                ),
              )
              .children(
                model.filter === "channels"
                  ? "No channels yet. A channel is an MCP server that delivers messages to the bot."
                  : model.filter === "tools"
                    ? "No tool servers yet."
                    : "No connections yet.",
              )
          : h.ul
              .class("connection-cards grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2")
              .attr("aria-label", "Connections")
              .children(shown.map(card))),
    )
  },
})
