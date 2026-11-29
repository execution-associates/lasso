// lasso's sidebar as a Claude Code pane: Agents, Inbox and Usage, drawn with
// the terminal's own elements. Data is live through Queries (lasso.ts); every
// button runs a Command against lasso's /api.
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  AnswerAsk,
  type Ask,
  DropAsk,
  FleetPanes,
  FocusPane,
  type HostPane,
  Inbox,
  type Live,
  Outcome,
  SnoozeAsk,
  type UsageLimit,
  UsageNow,
  type UsageProvider
} from "./lasso.ts"
import { button, col, input, row, text } from "./ui.ts"

type H = any

// ------------------------------------------------------------------ model

const Tab = Schema.Literals(["agents", "inbox", "usage"])
type Tab = typeof Tab.Type

// The pane's body width in cells, from the surface: rows are cut to fit it.
const SidebarProps = Schema.Struct({ columns: Schema.Number })

const SidebarModel = Schema.Struct({
  tab: Tab,
  now: Schema.Number,
  spin: Schema.Number,
  // Asks this pane has acted on: hidden at once, before the next poll agrees.
  handled: Schema.Array(Schema.String),
  // Asks with a request in flight, to draw their buttons as busy.
  busy: Schema.Array(Schema.String),
  notice: Schema.optional(Schema.String)
})
type SidebarModel = typeof SidebarModel.Type

const SidebarMessage = UiSchema.TaggedEnum({
  PressedTab: { tab: Tab },
  Ticked: { at: Schema.Number },
  Spun: {},
  PressedAgent: { host: Schema.String, pane_id: Schema.String, workspace_id: Schema.optional(Schema.String) },
  PressedOption: { id: Schema.String, choice: Schema.String },
  SubmittedOther: { id: Schema.String, value: Schema.String },
  PressedLater: { id: Schema.String },
  PressedDrop: { id: Schema.String },
  PressedDismissNotice: {},
  CompletedLasso: { outcome: Outcome }
})

// ------------------------------------------------------------------ helpers

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"]

const ago = (ms: number) => {
  const s = Math.floor(ms / 1000)
  if (s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

const until = (iso: string | null | undefined, now: number) => {
  if (!iso) return ""
  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms)) return ""
  if (ms <= 0) return "resetting"
  const m = Math.round(ms / 60000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

const valueOf = <A>(r: AsyncResult.AsyncResult<Live<A>, unknown>): { value?: A; error?: string; loading: boolean } => {
  if (!AsyncResult.isSuccess(r)) return { loading: true }
  const out: { value?: A; error?: string; loading: boolean } = { loading: false }
  if (r.value.value !== undefined) out.value = r.value.value
  if (r.value.error !== undefined) out.error = r.value.error
  return out
}

// herdr's own attention order: blocked, done, working, idle, the rest.
const rank = (s?: string | null) =>
  s === "blocked" ? 0 : s === "done" ? 1 : s === "working" ? 2 : s === "idle" ? 3 : 4

const nameOf = (p: HostPane) =>
  (p.workspace_label !== "Scratch" && p.workspace_label) || p.pane_label || p.tab_label || p.terminal_title || p.pane_id

// A Button's label cannot truncate itself, so long names are cut here: a row
// stays one line however narrow the pane.
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// Rows per machine before "+N more": the attention order puts what needs you first.
const PER_HOST = 15

const statusMark = (p: HostPane, spin: number): [string, string | undefined] => {
  switch (p.agent_status) {
    case "blocked":
      return ["●", "error"]
    case "done":
      return ["✓", "claude"]
    case "working":
      return [SPINNER[spin % SPINNER.length] ?? "·", "claude"]
    case "idle":
      return ["○", "subtle"]
    default:
      return ["·", "subtle"]
  }
}

const openAsks = (asks: ReadonlyArray<Ask>, handled: ReadonlyArray<string>) =>
  asks.filter((a) => (a.state === "new" || a.state === "seen") && !handled.includes(a.id))

// ------------------------------------------------------------------ views

const header = (h: H, m: SidebarModel, blocked: number, waiting: number) =>
  col(h, { gap: 1 },
    row(h, { justifyContent: "space-between", paddingX: 1 },
      text(h, { color: "claude", bold: true }, "◆ lasso"),
      blocked > 0
        ? text(h, { color: "error" }, `● ${blocked} blocked`)
        : text(h, { dimColor: true }, "fleet")
    ),
    row(h, { gap: 2, paddingX: 1 },
      button(h, { label: "Agents", hotkey: "1", plain: true, dimColor: m.tab !== "agents" }, SidebarMessage.PressedTab({ tab: "agents" })),
      button(h, { label: waiting > 0 ? `Inbox (${waiting})` : "Inbox", hotkey: "2", plain: true, dimColor: m.tab !== "inbox" }, SidebarMessage.PressedTab({ tab: "inbox" })),
      button(h, { label: "Usage", hotkey: "3", plain: true, dimColor: m.tab !== "usage" }, SidebarMessage.PressedTab({ tab: "usage" }))
    )
  )

const notice = (h: H, m: SidebarModel) =>
  m.notice !== undefined &&
  row(h, { gap: 1, paddingX: 1 },
    text(h, { color: "error", wrap: "wrap" }, m.notice),
    button(h, { label: "✕", plain: true, dimColor: true }, SidebarMessage.PressedDismissNotice())
  )

const empty = (h: H, s: string) => row(h, { paddingX: 1 }, text(h, { dimColor: true, italic: true }, s))

const agents = (h: H, m: SidebarModel, panes: ReadonlyArray<HostPane>, errors: Record<string, string>, columns: number) => {
  // What is left for the name once the mark, repo and age columns (with their
  // gaps) and the padding are taken.
  const nameWidth = Math.max(8, columns - 2 - 2 - 15 - 5)
  const list = panes.filter((p) => p.has_agent)
  if (list.length === 0 && Object.keys(errors).length === 0) return empty(h, "No agents running.")
  // One group per machine, the local one first, agents in attention order.
  const hosts = [...new Set(list.map((p) => p.host))].sort((a, b) =>
    a === "local" ? -1 : b === "local" ? 1 : a.localeCompare(b)
  )
  return col(h, { gap: 1 },
    ...hosts.map((host) => {
      const group = list
        .filter((p) => p.host === host)
        .sort((a, b) => rank(a.agent_status) - rank(b.agent_status) || (b.transcript_at ?? 0) - (a.transcript_at ?? 0))
      const label = group[0]?.host_label || host
      const working = group.filter((p) => p.agent_status === "working").length
      return col(h, { paddingX: 1 },
        row(h, { gap: 1 },
          text(h, { bold: true }, label),
          text(h, { dimColor: true }, `${group.length} agent${group.length === 1 ? "" : "s"}${working ? ` · ${working} working` : ""}`)
        ),
        ...group.slice(0, PER_HOST).map((p) => {
          const [mark, color] = statusMark(p, m.spin)
          return row(h, { gap: 1 },
            text(h, { color }, mark),
            row(h, { flexGrow: 1, flexShrink: 1, minWidth: 0 },
              button(h, { label: clip(nameOf(p), nameWidth), plain: true, dimColor: p.agent_status === "idle" },
                SidebarMessage.PressedAgent({ host: p.host, pane_id: p.pane_id, ...(p.workspace_id ? { workspace_id: p.workspace_id } : {}) }))
            ),
            row(h, { width: 14, flexShrink: 0 }, text(h, { dimColor: true, wrap: "truncate-end" }, p.repo ?? "")),
            row(h, { width: 4, flexShrink: 0, justifyContent: "flex-end" },
              text(h, { dimColor: true }, p.transcript_at ? ago(m.now - p.transcript_at) : ""))
          )
        })
      )
    }),
    ...Object.entries(errors).map(([host, err]) =>
      row(h, { paddingX: 1, gap: 1 }, text(h, { color: "warning" }, "!"), text(h, { dimColor: true, wrap: "truncate-end" }, `${host}: ${err}`))
    )
  )
}

const badge = (a: Ask): [string, string] | undefined =>
  a.blocking === "money" ? ["$ money", "error"] : a.blocking === "people" ? ["◉ people", "warning"] : a.blocking === "deadline" ? ["◷ deadline", "claude"] : undefined

const askCard = (h: H, m: SidebarModel, a: Ask) => {
  const busy = m.busy.includes(a.id)
  const b = badge(a)
  const from = a.agent ? `⌘ ${a.agent.name || a.agent.pane_id}` : a.bot
  return col(h, { borderStyle: "round", borderColor: b?.[1] === "error" ? "error" : undefined, borderDimColor: b === undefined, paddingX: 1 },
    row(h, { gap: 1, justifyContent: "space-between" },
      row(h, { gap: 1 },
        b && text(h, { color: b[1], bold: true }, b[0]),
        text(h, { dimColor: true }, [from, a.subject || a.area].filter(Boolean).join(" · "))
      ),
      text(h, { dimColor: true }, ago(m.now - Date.parse(a.created_at)))
    ),
    text(h, { bold: true, wrap: "wrap" }, a.question),
    a.why ? text(h, { dimColor: true, wrap: "wrap" }, a.why) : false,
    busy
      ? text(h, { color: "claude" }, `${SPINNER[m.spin % SPINNER.length]} sending…`)
      : col(h, {},
        row(h, { gap: 1, flexWrap: "wrap" } as any,
          ...(a.options ?? []).map((o) =>
            button(h, { label: o.label, ...(o.default ? { variant: "primary" as const } : {}) },
              SidebarMessage.PressedOption({ id: a.id, choice: o.id }))
          )
        ),
        a.allow_other ? input(h, { placeholder: "Or answer in your own words", submitLabel: "Send" }, ({ value }) =>
          value.trim() === "" ? undefined : SidebarMessage.SubmittedOther({ id: a.id, value: value.trim() })) : false,
        row(h, { gap: 2 },
          button(h, { label: "Later", plain: true, dimColor: true }, SidebarMessage.PressedLater({ id: a.id })),
          button(h, { label: "Drop", plain: true, dimColor: true }, SidebarMessage.PressedDrop({ id: a.id }))
        )
      )
  )
}

const inbox = (h: H, m: SidebarModel, asks: ReadonlyArray<Ask>, reason: string | undefined) => {
  const open = openAsks(asks, m.handled).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  if (open.length === 0) return empty(h, reason ? reason : "Nothing waiting on you.")
  return col(h, { gap: 1 }, ...open.map((a) => askCard(h, m, a)))
}

// A usage bar: filled to `percent`, with a notch where an even pace would be.
const usageBar = (h: H, l: UsageLimit, width: number) => {
  const pct = Math.max(0, Math.min(100, l.percent))
  const eighths = Math.round((pct / 100) * width * 8)
  const full = Math.floor(eighths / 8)
  const filled = "█".repeat(full) + (EIGHTHS[eighths % 8] ?? "")
  const cells = filled.length
  const notchAt = l.elapsedPct >= 0 ? Math.min(width - 1, Math.floor((l.elapsedPct / 100) * width)) : -1
  const color = pct >= 90 ? "error" : pct >= 70 ? "warning" : "success"
  const rest = width - cells
  const before = notchAt >= cells ? notchAt - cells : rest
  return row(h, {},
    text(h, { color }, filled),
    text(h, { color: "subtle" }, "░".repeat(Math.max(0, before))),
    notchAt >= cells && text(h, { color: "text" }, "│"),
    notchAt >= cells && text(h, { color: "subtle" }, "░".repeat(Math.max(0, rest - before - 1)))
  )
}

const usage = (h: H, m: SidebarModel, providers: ReadonlyArray<UsageProvider>) => {
  if (providers.length === 0) return empty(h, "No usage providers configured.")
  return col(h, { gap: 1, paddingX: 1 },
    ...providers.map((p) =>
      col(h, {},
        row(h, { gap: 1 }, text(h, { bold: true }, p.name), p.plan ? text(h, { dimColor: true }, p.plan) : false),
        p.err
          ? text(h, { color: "warning", wrap: "wrap" }, p.err)
          : col(h, {},
            ...(p.limits ?? []).map((l) =>
              row(h, { gap: 1 },
                row(h, { width: 8, flexShrink: 0 }, text(h, { dimColor: true, wrap: "truncate-end" }, l.label)),
                usageBar(h, l, 20),
                row(h, { width: 4, flexShrink: 0, justifyContent: "flex-end" }, text(h, { bold: true }, `${Math.round(l.percent)}%`)),
                text(h, { dimColor: true }, until(l.resetsAt, m.now))
              )
            )
          )
      )
    ),
    text(h, { dimColor: true }, "│ marks an even pace through the window")
  )
}

// ------------------------------------------------------------------ component

// Every lasso Command reports an Outcome; the sidebar hears it as one message.
const run = (cmd: any) =>
  cmd.pipe(Command.map((outcome: Outcome) => SidebarMessage.CompletedLasso({ outcome })))

export const Sidebar = Component.define({
  name: "LassoSidebar",
  props: SidebarProps,
  model: SidebarModel,
  message: SidebarMessage,
  queries: {
    panes: { query: FleetPanes, args: () => ({}) },
    asks: { query: Inbox, args: () => ({}) },
    // Usage costs a call per provider upstream: only while its tab shows.
    usage: { query: UsageNow, args: ({ model }: { model: SidebarModel }) => (model.tab === "usage" ? {} : undefined) }
  }
}).make({
  init: () => ({ tab: "agents" as const, now: Date.now(), spin: 0, handled: [], busy: [] }),
  update: {
    PressedTab: ($, { tab }) => $.evolve({ tab }),
    Ticked: ($, { at }) => $.evolve({ now: at }),
    Spun: ($) => $.evolve({ spin: (s) => s + 1 }),
    PressedAgent: ($, args) => $.run(run(FocusPane.make(args))),
    PressedOption: ($, { id, choice }) =>
      $.evolve({ busy: (b) => [...b, id] }).run(run(AnswerAsk.make({ id, choice }))),
    SubmittedOther: ($, { id, value }) =>
      $.evolve({ busy: (b) => [...b, id] }).run(run(AnswerAsk.make({ id, other: value }))),
    PressedLater: ($, { id }) =>
      $.evolve({ busy: (b) => [...b, id] }).run(
        run(SnoozeAsk.make({ id, until: new Date($.model.now + 3600_000).toISOString() }))
      ),
    PressedDrop: ($, { id }) => $.evolve({ busy: (b) => [...b, id] }).run(run(DropAsk.make({ id }))),
    PressedDismissNotice: ($) => $.set({ ...$.model, notice: undefined } as SidebarModel),
    CompletedLasso: ($, { outcome }) => {
      const busy = $.model.busy.filter((id) => id !== outcome.target)
      if (outcome.error !== undefined)
        return $.set({ ...$.model, busy, notice: `Couldn't ${outcome.action}: ${outcome.error}` })
      const handled = outcome.action === "focus" ? $.model.handled : [...$.model.handled, outcome.target]
      return $.evolve({ busy, handled })
    }
  },
  subscriptions: ({ model, queries }) => {
    const panes = valueOf<{ panes?: ReadonlyArray<HostPane> | null }>(queries.panes as any).value?.panes ?? []
    const animating = model.busy.length > 0 || (model.tab === "agents" && panes.some((p) => p.agent_status === "working"))
    return [
      Subscription.make("clock", Stream.tick("5 seconds").pipe(Stream.map(() => SidebarMessage.Ticked({ at: Date.now() })))),
      animating && Subscription.make("spin", Stream.tick("150 millis").pipe(Stream.as(SidebarMessage.Spun())))
    ]
  },
  view: (h, m) => {
    const panes = valueOf(h.queries.panes as any) as { value?: { panes?: ReadonlyArray<HostPane> | null; errors?: Record<string, string> | null }; error?: string; loading: boolean }
    const asks = valueOf(h.queries.asks as any) as { value?: { asks?: ReadonlyArray<Ask> | null; reason?: string | null }; error?: string; loading: boolean }
    const use = valueOf(h.queries.usage as any) as { value?: { providers?: ReadonlyArray<UsageProvider> | null }; error?: string; loading: boolean }
    const paneList = panes.value?.panes ?? []
    const blocked = paneList.filter((p) => p.has_agent && p.agent_status === "blocked").length
    const waiting = openAsks(asks.value?.asks ?? [], m.handled).length
    const unreachable = panes.error ?? asks.error

    const body = (() => {
      if (unreachable && !panes.value && !asks.value) return empty(h, unreachable)
      switch (m.tab) {
        case "agents":
          return panes.loading ? empty(h, "Loading…") : agents(h, m, paneList, panes.value?.errors ?? {}, h.props.columns)
        case "inbox":
          return asks.loading ? empty(h, "Loading…") : inbox(h, m, asks.value?.asks ?? [], asks.value?.reason ?? undefined)
        case "usage":
          return use.loading ? empty(h, "Loading…") : use.error ? empty(h, use.error) : usage(h, m, use.value?.providers ?? [])
      }
    })()

    return col(h, { gap: 1 }, header(h, m, blocked, waiting), notice(h, m), body)
  }
})
