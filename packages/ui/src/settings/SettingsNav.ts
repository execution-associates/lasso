// Settings' sections down the side, and the two rows of Connections that only
// count what is on their own pages.
import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { listServers } from "../gateway/client.ts"
import { href, SettingsSection, settingsRoute } from "../routes.ts"
import { cx } from "../ui/cx.ts"
import { loadAgentSecrets } from "./client.ts"
import { settingsSections } from "./rows.ts"
import { count, SettingPage, SettingRows, unread } from "./Setting.ts"

/** The gateway's servers: how many, and how many need a sign-in or failed. */
const Servers = Schema.Struct({ total: Schema.Number, waiting: Schema.Number })

const readServers = async () => {
  const answer = await listServers()
  return answer.ok
    ? {
        total: answer.value.servers.length,
        waiting: answer.value.servers.filter(
          (one) => one.status === "needs_auth" || one.status === "error",
        ).length,
      }
    : null
}

const every30s = <M>(tick: () => M) =>
  Subscription.make("refresh", "30 seconds", (every) =>
    Stream.tick(every).pipe(Stream.drop(1), Stream.map(tick)),
  )

export const SettingsNavMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Counted: { waiting: Schema.Number },
})
const N = SettingsNavMessage

export const CountWaiting = Command.make("settings/CountWaiting", {}, () =>
  Effect.promise(async () => N.Counted({ waiting: (await readServers())?.waiting ?? 0 })),
)

/** The sections, the open one marked; Connections has a dot while an MCP server needs the person. */
export const SettingsNav = Html.component({
  name: "SettingsNav",
  props: Schema.Struct({ section: Schema.NullOr(SettingsSection) }),
  model: Schema.Struct({ waiting: Schema.Number }),
  message: SettingsNavMessage,
  restore: false,
}).make({
  init: ($) => $.set({ waiting: 0 }).run(CountWaiting.make()),
  update: {
    Ticked: ($) => $.run(CountWaiting.make()),
    Counted: ($, { waiting }) => $.evolve({ waiting }),
  },
  subscriptions: () => [every30s(() => N.Ticked())],
  view: (h, model) => {
    const { section } = h.props
    return h.nav
      .class("settings-nav flex flex-col gap-1", section !== null && "max-md:hidden")
      .attr("aria-label", "Settings sections")
      .children(
        settingsSections.map((one, i) => {
          // With no section in the URL a desktop shows the first; a phone shows only this list.
          const on = one.id === section || (section === null && i === 0)
          return h.a
            .key(one.id)
            .class(
              cx(
                "settings-nav-item row-link flex min-h-row items-center gap-2 rounded-control px-3 text-14 no-underline max-md:min-h-touch max-md:border-b max-md:border-line",
                on
                  ? "bg-here text-strong md:font-medium max-md:bg-transparent"
                  : "text-muted hover:bg-hover hover:text-strong max-md:text-strong",
              ),
            )
            .attr("href", href(settingsRoute(one.id)))
            .attr("aria-current", on ? "page" : undefined)
            .children(
              one.label,
              one.id === "connections" &&
                model.waiting > 0 &&
                h.span
                  .class("settings-nav-dot ml-auto size-mark flex-none rounded-full bg-warn")
                  .attr("role", "img")
                  .attr("aria-label", "Needs you"),
            )
        }),
      )
  },
})

export const ConnectionPagesMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Read: { servers: Schema.NullOr(Servers), secrets: Schema.NullOr(Schema.Number) },
})
const C = ConnectionPagesMessage

export const ReadConnections = Command.make("settings/ReadConnections", {}, () =>
  Effect.promise(async () => {
    const [servers, secrets] = await Promise.all([readServers(), loadAgentSecrets()])
    return C.Read({ servers, secrets: secrets.ok ? secrets.value.secrets.length : null })
  }),
)

/** Connections' MCP gateway and Secrets: what each holds, leading to its page. */
export const ConnectionPages = Html.component({
  name: "ConnectionPages",
  props: Schema.Struct({}),
  model: Schema.Struct({
    read: Schema.Boolean,
    servers: Schema.NullOr(Servers),
    secrets: Schema.NullOr(Schema.Number),
  }),
  message: ConnectionPagesMessage,
  restore: false,
}).make({
  init: ($) => $.set({ read: false, servers: null, secrets: null }).run(ReadConnections.make()),
  update: {
    Ticked: ($) => $.run(ReadConnections.make()),
    Read: ($, { servers, secrets }) => $.evolve({ read: true, servers, secrets }),
  },
  subscriptions: () => [every30s(() => C.Ticked())],
  view: (h, { read, servers, secrets }) => {
    const none = unread(read ? "failed" : null)
    const waiting = servers?.waiting ?? 0
    return SettingRows(
      h,
      SettingPage(h, {
        section: "connections",
        row: "gateway",
        summary:
          servers === null
            ? none
            : `${count(servers.total, "server")}${waiting === 0 ? "" : `, ${waiting} ${waiting === 1 ? "needs" : "need"} attention`}`,
        warn: waiting > 0,
      }),
      SettingPage(h, {
        section: "connections",
        row: "secrets",
        summary: secrets === null ? none : count(secrets, "secret"),
      }),
    )
  },
})
