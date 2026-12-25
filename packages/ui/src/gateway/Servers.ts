import { inClaude } from "../embed/marker.ts"
import { Command, Subscription, UiSchema, type View } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { GatewayInput, GatewayView } from "@throne/protocol"
import { Effect, Schema as S, Stream } from "effect"
import { agoLong, ago } from "../domain/time.ts"
import { RowMenu, type MenuItem } from "../shell/Menu.ts"
import { Mark, type MarkKind } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Panel } from "../ui/Panel.ts"
import { Loading, Spinner } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Confirm, Empty, ErrorLine } from "../settings/parts.ts"
import {
  Catalog,
  connectServer,
  disconnectServer,
  getCatalog,
  getPolicy,
  listGrants,
  listServers,
  refreshServer,
  removeServer,
  saveServer,
} from "./client.ts"
import { ServerForm } from "./ServerForm.ts"

const DetailTab = S.Literals(["Tools", "Instructions", "Prompts"])
export const DetailMessage = UiSchema.TaggedEnum({
  Loaded: { catalog: Catalog, who: S.String },
  Failed: { reason: S.String },
  PickedTab: { tab: DetailTab },
  Filtered: { query: S.String },
  ToggledEntry: { name: S.String },
})
const D = DetailMessage
export const Details = Command.make("gateway/Details", { args: { id: S.String } }, ({ id }) =>
  Effect.promise(async () => {
    const [detail, access] = await Promise.all([getCatalog(id), listGrants()])
    if (!detail.ok) return D.Failed({ reason: detail.reason })
    const who = access.ok
      ? access.value.grants
          .filter((g) => g.kind === "server" && g.target === id)
          .map((g) => g.principal.replace(/^(bot|agent):/, ""))
          .join(", ") || "Nobody by name. Everyone whose access is Everything has it."
      : access.reason
    return D.Loaded({ catalog: detail.value, who })
  }),
)
const authLabel = (s: GatewayView) =>
  s.auth === "oauth"
    ? `OAuth · ${s.secretSet ? "signed in" : "not signed in"}`
    : s.auth === "bearer"
      ? "Bearer token"
      : s.auth === "headers"
        ? "Headers"
        : "None"
/** A description's first sentence, for the one line a tool gets in the list. */
const firstLine = (text: string) => text.trim().split(/\n|(?<=[.!?])\s/, 1)[0] ?? ""
/** One server's facts, then its tools, instructions and prompts, each under its own tab. */
export const ServerDetails = Html.component({
  name: "GatewayServerDetails",
  props: S.Struct({ server: GatewayView }),
  model: S.Struct({
    catalog: S.NullOr(Catalog),
    who: S.String,
    error: S.String,
    tab: DetailTab,
    query: S.String,
    open: S.String,
  }),
  message: DetailMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ catalog: null, who: "", error: "", tab: "Tools", query: "", open: "" }).run(
      Details.make({ id: $.props.server.id }),
    ),
  update: {
    Loaded: ($, { catalog, who }) => $.evolve({ catalog, who }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    PickedTab: ($, { tab }) => $.evolve({ tab, query: "", open: "" }),
    Filtered: ($, { query }) => $.evolve({ query }),
    ToggledEntry: ($, { name }) => $.evolve({ open: name === $.model.open ? "" : name }),
  },
  view: (h, m) => {
    const s = h.props.server,
      c = m.catalog
    const fact = (label: string, value: string, title?: string) => [
      h.dt.class("text-muted").children(label),
      h.dd.class("min-w-0 wrap-anywhere text-ink").attr("title", title).children(value),
    ]
    const facts = h.dl
      .class("gw-facts text-12")
      .children(
        s.transport === "stdio"
          ? fact("Command", [s.command ?? "", ...(s.args ?? [])].join(" "))
          : fact("URL", s.url),
        s.transport === "stdio" && fact("Machine", s.host ?? "This machine"),
        s.transport === "stdio" && !!s.secrets?.length && fact("Secrets", s.secrets.join(", ")),
        fact("Auth", authLabel(s)),
        s.lastSync === null
          ? fact("Synced", "Never")
          : fact("Synced", agoLong(Date.now(), s.lastSync), new Date(s.lastSync).toLocaleString()),
        fact("Access", m.who || "…"),
      )
    if (!c)
      return h.div
        .class("flex flex-col gap-3")
        .children(facts, m.error ? ErrorLine(h, m.error) : Loading(h, "Loading catalog…"))
    const tabs = DetailTab.literals.filter((tab) =>
      tab === "Tools" ? true : tab === "Prompts" ? c.prompts.length > 0 : c.instructions !== "",
    )
    const tab = tabs.includes(m.tab) ? m.tab : "Tools"
    const entries = (noun: string, items: typeof c.tools) => {
      const q = m.query.trim().toLowerCase()
      const shown = items.filter((x) => `${x.name} ${x.description}`.toLowerCase().includes(q))
      return [
        items.length > 8 &&
          h.input
            .class(fieldClass("max-w-field"))
            .attr("placeholder", `Filter ${items.length} ${noun}`)
            .attr("aria-label", `Filter ${noun}`)
            .value(m.query)
            .on("input", ({ value }) => D.Filtered({ query: value })),
        !shown.length
          ? Empty(h, items.length ? `No matching ${noun}.` : `This server lists no ${noun}.`)
          : h.ul.class("gw-scroll divide-y divide-line").children(
              shown.map((x) => {
                const open = m.open === x.name
                return h.li
                  .key(x.name)
                  .class("min-w-0")
                  .children(
                    h.button
                      .class(
                        "gw-entry flex w-full min-w-0 items-baseline gap-3 py-2 text-left text-12 cursor-pointer",
                      )
                      .attr("type", "button")
                      .attr("aria-expanded", String(open))
                      .on("click", D.ToggledEntry({ name: x.name }))
                      .children(
                        h.code.class("flex-none text-strong").children(x.name),
                        " ",
                        !open &&
                          h.span.class("truncate-1 text-muted").children(firstLine(x.description)),
                      ),
                    open &&
                      h.p
                        .class(
                          "max-w-prose pb-3 text-13 whitespace-pre-wrap wrap-anywhere text-ink",
                        )
                        .children(x.description || "No description."),
                  )
              }),
            ),
      ]
    }
    return h.div.class("flex min-w-0 flex-col gap-3").children(
      facts,
      tabs.length > 1 &&
        h.div.children(
          Segmented(h, {
            label: `${s.id} catalog`,
            items: tabs.map((label) => ({
              label,
              on: tab === label,
              message: D.PickedTab({ tab: label }),
              count:
                label === "Tools" ? c.tools.length : label === "Prompts" ? c.prompts.length : 0,
            })),
          }),
        ),
      tab === "Instructions"
        ? h.div
            .class("gw-scroll flex max-w-prose flex-col gap-3 text-13 wrap-anywhere text-ink")
            .children(
              c.instructions
                .split(/\n+/)
                .filter((line) => line.trim())
                .map((line, i) => h.p.key(String(i)).children(line)),
            )
        : tab === "Prompts"
          ? entries("prompts", c.prompts)
          : entries("tools", c.tools),
    )
  },
})
const Action = S.Literals(["Connect", "Disconnect", "Refresh", "Remove", "Enable", "Disable"])
const Operation = { action: Action, server: GatewayView }
const Scope = S.Literals(["All", "Needs attention", "Disabled"])
export const ServerMessage = UiSchema.TaggedEnum({
  Loaded: { servers: S.Array(GatewayView) },
  LoadedCallback: { callback: S.String },
  FailedLoad: { reason: S.String },
  Ticked: {},
  Returned: {},
  ClickedSignInAll: {},
  ClickedSkip: {},
  ClickedStop: {},
  ClickedContinue: {},
  Filtered: { query: S.String },
  Toggled: { id: S.String },
  PickedScope: { scope: Scope },
  OpenedMenu: { x: S.Number, y: S.Number },
  ClosedMenu: {},
  PickedMenu: { id: S.String },
  ClickedEdit: { server: S.NullOr(GatewayView) },
  CancelledForm: {},
  SavedForm: {},
  ClickedRemove: { id: S.String },
  Requested: Operation,
  ClickedRefreshAll: {},
  StartFailed: { id: S.String, reason: S.String },
  AuthorizationStarted: { id: S.String },
  Completed: { error: S.String },
})
const M = ServerMessage
export const LoadServers = Command.make("gateway/LoadServers", {}, () =>
  Effect.promise(async () => {
    const r = await listServers()
    return r.ok ? M.Loaded(r.value) : M.FailedLoad({ reason: r.reason })
  }),
)
export const Callback = Command.make("gateway/Callback", {}, () =>
  Effect.promise(async () => {
    const r = await getPolicy()
    return M.LoadedCallback({ callback: r.ok ? r.value.callbackUrl : r.reason })
  }),
)
const authorizationUrl = (text: string) => {
  const url = URL.parse(text)
  return url?.protocol === "https:" || (url?.protocol === "http:" && url.hostname === "127.0.0.1")
    ? url
    : undefined
}
async function authorize(id: string) {
  if (inClaude()) {
    // No tab can be held open there: the address goes to the person's browser once it is known.
    const r = await connectServer(id)
    if (!r.ok) return { ...r, startFailed: true }
    const url = authorizationUrl(r.value.authorizationUrl)
    if (!url) return { ok: false as const, reason: "Invalid OAuth authorization URL." }
    window.open(url.href, "_blank", "noopener,noreferrer")
    return r
  }
  const tab = window.open("about:blank", "_blank")
  if (!tab) return { ok: false as const, reason: "Allow pop-ups to connect this server." }
  tab.opener = null
  const r = await connectServer(id)
  if (!r.ok) {
    tab.close()
    return { ...r, startFailed: true }
  }
  const url = authorizationUrl(r.value.authorizationUrl)
  if (!url) {
    tab.close()
    return { ok: false as const, reason: "Invalid OAuth authorization URL." }
  }
  tab.location.replace(url.href)
  return r
}
export const RunAction = Command.make(
  "gateway/RunAction",
  { args: Operation, mode: "queue" },
  ({ server, action }) =>
    Effect.promise(async () => {
      const { id } = server
      const r = await (action === "Connect"
        ? authorize(id)
        : action === "Disconnect"
          ? disconnectServer(id)
          : action === "Refresh"
            ? refreshServer(id)
            : action === "Remove"
              ? removeServer(id)
              : saveServer({
                  ...S.decodeUnknownSync(GatewayInput)(server),
                  enabled: action === "Enable",
                }))
      if (action === "Connect" && r.ok) return M.AuthorizationStarted({ id })
      if (!r.ok && "startFailed" in r) return M.StartFailed({ id, reason: r.reason })
      return M.Completed({ error: r.ok ? "" : `${id} · ${r.reason}` })
    }),
)
const RefreshAll = Command.make(
  "gateway/RefreshAll",
  { args: { ids: S.Array(S.String) } },
  ({ ids }) =>
    Effect.promise(async () => {
      const errors: string[] = []
      // Keep upstream handshakes bounded even for a large registry.
      const queue = [...ids]
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let id = queue.shift(); id; id = queue.shift()) {
            const result = await refreshServer(id)
            if (!result.ok) errors.push(`${id} · ${result.reason}`)
          }
        }),
      )
      return M.Completed({ error: errors.join(" · ") })
    }),
)
const needsSignIn = (s: GatewayView) => s.enabled && s.auth === "oauth" && s.status === "needs_auth"
const statusLabel = (s: GatewayView["status"]) => (s === "needs_auth" ? "needs sign-in" : s)
/** A row's name for a screen reader: what is shown, its state, and what a press does. */
const opens = (s: GatewayView) => `${s.name}, ${statusLabel(s.status)}: details for ${s.id}`
const authShort = { oauth: "OAuth", bearer: "Bearer", headers: "Headers", none: "None" } as const
const markOf: Record<GatewayView["status"], MarkKind> = {
  connected: "connected",
  needs_auth: "needs-you",
  error: "error",
  syncing: "working",
  disabled: "quiet",
}
const finished = { queue: [], total: 0, returned: false }
export const Servers = Html.component({
  name: "GatewayServers",
  props: S.Struct({}),
  message: M,
  restore: false,
  model: S.Struct({
    servers: S.NullOr(S.Array(GatewayView)),
    callback: S.String,
    loadError: S.String,
    error: S.String,
    query: S.String,
    selected: S.String,
    scope: Scope,
    menu: S.NullOr(S.Struct({ x: S.Number, y: S.Number })),
    menus: S.Number,
    confirming: S.String,
    busy: S.String,
    skipped: S.Array(S.String),
    queue: S.Array(S.String),
    total: S.Number,
    returned: S.Boolean,
    authorizing: S.Array(S.String),
    editing: S.Boolean,
    server: S.NullOr(GatewayView),
  }),
}).make({
  init: ($) =>
    $.set({
      servers: null,
      callback: "Loading…",
      error: "",
      loadError: "",
      query: "",
      selected: "",
      scope: "All",
      menu: null,
      menus: 0,
      confirming: "",
      busy: "",
      ...finished,
      skipped: [],
      authorizing: [],
      editing: false,
      server: null,
    }).run(LoadServers.make(), Callback.make()),
  update: {
    Loaded: ($, { servers }) => {
      const { queue, returned, busy } = $.model
      const current = servers.find((s) => s.id === queue[0])
      if (
        queue.length &&
        returned &&
        !busy &&
        (!current || !current.enabled || current.status === "connected")
      ) {
        const rest = queue
          .slice(1)
          .filter((id) => servers.some((s) => s.id === id && needsSignIn(s)))
        const next = servers.find((s) => s.id === rest[0])
        const patch = {
          servers,
          loadError: "",
          error: "",
          authorizing: $.model.authorizing.filter((id) => id !== queue[0]),
        }
        return next
          ? $.evolve({ ...patch, queue: rest, returned: false, busy: next.id }).run(
              RunAction.make({ action: "Connect", server: next }),
            )
          : $.evolve({ ...patch, ...finished })
      }
      // OAuth invalidates the catalog. Sync the newly authorized server once,
      // so a successful callback does not leave it marked as unsynced.
      const pending = $.model.authorizing.filter((id) =>
        servers.some(
          (s) => s.id === id && s.enabled && s.auth === "oauth" && s.status !== "connected",
        ),
      )
      const server = servers.find(
        (s) =>
          pending.includes(s.id) && s.status !== "syncing" && s.secretSet && s.lastSync === null,
      )
      if (!server || $.model.busy) return $.evolve({ servers, loadError: "", authorizing: pending })
      return $.evolve({
        servers,
        loadError: "",
        authorizing: pending.filter((id) => id !== server.id),
        busy: server.id,
      }).run(RunAction.make({ action: "Refresh", server }))
    },
    AuthorizationStarted: ($, { id }) =>
      $.evolve({ busy: "", authorizing: (ids) => [...new Set([...ids, id])] }),
    LoadedCallback: ($, { callback }) => $.evolve({ callback }),
    FailedLoad: ($, { reason }) => $.evolve({ loadError: reason }),
    Returned: ($) => $.evolve({ returned: true }).run(LoadServers.make()),
    ClickedSignInAll: ($) => {
      const targets = $.model.servers?.filter(needsSignIn) ?? []
      const server = targets[0]
      if (!server || $.model.busy) return $.model
      return $.evolve({
        skipped: [],
        queue: targets.map((s) => s.id),
        total: targets.length,
        returned: false,
        busy: server.id,
        error: "",
        confirming: "",
      }).run(RunAction.make({ action: "Connect", server }))
    },
    ClickedStop: ($) => $.evolve({ ...finished, error: "" }),
    StartFailed: ($, { id, reason }) => {
      const error = `${id} · ${reason}`
      if ($.model.queue[0] !== id) return $.evolve({ busy: "", error }).run(LoadServers.make())
      const skipped = [...$.model.skipped, error]
      const queue = $.model.queue
        .slice(1)
        .filter((id) => $.model.servers?.some((s) => s.id === id && needsSignIn(s)))
      const server = $.model.servers?.find((s) => s.id === queue[0])
      return server
        ? $.evolve({ queue, skipped, returned: false, busy: server.id, error: "" }).run(
            RunAction.make({ action: "Connect", server }),
          )
        : $.evolve({ ...finished, busy: "", skipped, error: "" }).run(LoadServers.make())
    },
    ClickedSkip: ($) => {
      const queue = $.model.queue
        .slice(1)
        .filter((id) => $.model.servers?.some((s) => s.id === id && needsSignIn(s)))
      const server = $.model.servers?.find((s) => s.id === queue[0])
      return server
        ? $.evolve({ queue, returned: false, busy: server.id, error: "" }).run(
            RunAction.make({ action: "Connect", server }),
          )
        : $.evolve({ ...finished, error: "" })
    },
    ClickedContinue: ($) => {
      const server = $.model.servers?.find((s) => s.id === $.model.queue[0])
      return server
        ? $.evolve({ returned: false, busy: server.id, error: "" }).run(
            RunAction.make({ action: "Connect", server }),
          )
        : $.model
    },
    Ticked: ($) => $.run(LoadServers.make()),
    Filtered: ($, { query }) => $.evolve({ query }),
    Toggled: ($, { id }) =>
      $.evolve({ selected: id === $.model.selected ? "" : id, confirming: "", menu: null }),
    PickedScope: ($, { scope }) => $.evolve({ scope }),
    OpenedMenu: ($, { x, y }) => $.evolve({ menu: { x, y }, menus: (n) => n + 1 }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    PickedMenu: ($, { id }) => {
      const server = $.model.servers?.find((s) => s.id === $.model.selected)
      if (!server || $.model.busy) return $.evolve({ menu: null })
      if (id === "Edit")
        return $.evolve({ menu: null, editing: true, server, confirming: "", error: "" })
      if (id === "Remove") return $.evolve({ menu: null, confirming: server.id })
      if (!S.is(Action)(id)) return $.evolve({ menu: null })
      return $.evolve({ menu: null, busy: server.id, error: "", confirming: "" }).run(
        RunAction.make({ action: id, server }),
      )
    },
    ClickedEdit: ($, { server }) => $.evolve({ editing: true, server, confirming: "", error: "" }),
    CancelledForm: ($) => $.evolve({ editing: false, server: null }),
    SavedForm: ($) => $.evolve({ editing: false, server: null, query: "" }).run(LoadServers.make()),
    ClickedRemove: ($, { id }) => $.evolve({ confirming: id }),
    Requested: ($, { action, server }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: server.id, error: "", confirming: "" }).run(
            RunAction.make({ action, server }),
          ),
    ClickedRefreshAll: ($) =>
      $.evolve({ busy: "*", error: "" }).run(
        RefreshAll.make({ ids: $.model.servers?.filter((s) => s.enabled).map((s) => s.id) ?? [] }),
      ),
    Completed: ($, { error }) => $.evolve({ busy: "", error }).run(LoadServers.make()),
  },
  subscriptions: ({ model: m }) => [
    HtmlSubscription.onWindow("focus", () => M.Returned()),
    Subscription.make(
      "poll",
      m.queue.length || m.servers?.some((s) => s.status === "syncing") ? "3 seconds" : "20 seconds",
      (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => M.Ticked()),
        ),
    ),
  ],
  view: (h, m) => {
    const servers = m.servers
    if (!servers)
      return Panel(
        h,
        { title: "Servers" },
        m.loadError ? ErrorLine(h, m.loadError) : Loading(h, "Loading servers…"),
      )
    if (m.editing)
      return Panel(
        h,
        { title: m.server ? `Edit ${m.server.id}` : "Add server" },
        ServerForm(h, {
          props: { server: m.server, ids: servers.map((s) => s.id), callback: m.callback },
          onEmit: { Saved: () => M.SavedForm(), Cancelled: () => M.CancelledForm() },
        }),
      )
    const active = m.queue[0]
    const locked = !!m.busy || !!active
    const now = Date.now()
    const count = (status: GatewayView["status"]) =>
      servers.filter((s) => s.status === status).length
    const attention = (s: GatewayView) => s.status === "needs_auth" || s.status === "error"
    const groups = [
      { title: "Needs attention", scope: "Needs attention", of: attention },
      {
        title: "Connected",
        scope: "All",
        of: (s: GatewayView) => s.status === "connected" || s.status === "syncing",
      },
      { title: "Disabled", scope: "Disabled", of: (s: GatewayView) => s.status === "disabled" },
    ] as const
    const query = m.query.trim().toLowerCase()
    // A scope emptied by a sign-in or an Enable loses its control, so it reads as All.
    const scope =
      m.scope === "Needs attention"
        ? servers.some(attention)
          ? m.scope
          : "All"
        : m.scope === "Disabled" && !count("disabled")
          ? "All"
          : m.scope
    const shown = groups
      .filter((g) => scope === "All" || scope === g.scope)
      .map((g) => ({
        title: g.title,
        servers: servers.filter(
          (s) =>
            g.of(s) &&
            `${s.id} ${s.name} ${s.url} ${s.command ?? ""} ${statusLabel(s.status)}`
              .toLowerCase()
              .includes(query),
        ),
      }))
      .filter((g) => g.servers.length)
    const selected = servers.find((s) => s.id === m.selected)
    const note = (s: GatewayView) =>
      (s.status === "error" || (s.message !== s.status && s.message !== "Credentials required")) &&
      s.message
    /** What a server most needs, as its one button: sign in, try again, turn on, or sync. */
    const stateButton = (server: GatewayView, detail: boolean) => {
      const { id, status } = server
      const act = (action: typeof Action.Type, label: string, name: string, primary = false) =>
        Button(h, { kind: primary ? "primary" : "secondary", label, ariaLabel: name })
          .disabled(locked)
          .on("click", M.Requested({ server, action }))
      return needsSignIn(server)
        ? act("Connect", "Sign in", `Sign in to ${id}`, true)
        : status === "error" && server.enabled
          ? act("Refresh", "Retry", `Retry ${id}`)
          : !detail
            ? false
            : status === "disabled"
              ? act("Enable", "Enable", `Enable ${id}`)
              : status === "connected" && act("Refresh", "Refresh", `Refresh ${id}`)
    }
    const group = (title: string, rows: View.Children<typeof M.Type, never>) => [
      h.li
        .key(`group ${title}`)
        .class(
          "gw-group col-span-full pt-3 pb-1 text-11 font-medium tracking-wide text-muted uppercase",
        )
        .children(title),
      ...rows,
    ]
    const row = (server: GatewayView) => {
      const { id, lastSync } = server
      const wide = "gw-wide truncate-1 text-12 text-muted"
      return h.li
        .key(id)
        .class("gw-row")
        .children(
          h.span
            .class("flex min-w-0 items-center gap-2")
            .children(
              Mark(h, markOf[server.status], false),
              h.button
                .class(
                  "gw-open truncate-1 text-left text-13 font-medium text-strong cursor-pointer",
                )
                .attr("type", "button")
                .attr("aria-label", opens(server))
                .on("click", M.Toggled({ id }))
                .children(server.name),
              m.busy === id && Spinner(h),
            ),
          h.code.class(wide).children(id),
          h.span
            .class(wide)
            .children(
              server.transport === "stdio"
                ? `stdio${server.host ? ` on ${server.host}` : ""}`
                : (URL.parse(server.url)?.host ?? ""),
            ),
          h.span.class(wide).children(authShort[server.auth]),
          h.span
            .class(wide, "text-right tabular-nums")
            .children(server.toolCount ? `${server.toolCount} tools` : "—"),
          h.span
            .class(wide)
            .attr("title", lastSync === null ? undefined : new Date(lastSync).toLocaleString())
            .children(lastSync === null ? "never" : ago(now, lastSync)),
          h.span
            .class("gw-end flex justify-end text-12 text-muted")
            .children(
              stateButton(server, false) ||
                (server.status !== "connected" && statusLabel(server.status)),
            ),
          note(server) &&
            h.p
              .class("gw-end col-span-full pb-2 text-12 wrap-anywhere text-bad")
              .children(note(server)),
        )
    }
    const sideRow = (server: GatewayView) =>
      h.li.key(server.id).children(
        h.button
          .class(
            "gw-side-row flex w-full min-w-0 items-center gap-2 rounded-control px-2 py-1 text-left text-13 cursor-pointer",
            server.id === m.selected ? "bg-here text-strong" : "text-ink hover:text-strong",
          )
          .attr("type", "button")
          .attr("aria-current", server.id === m.selected ? "true" : undefined)
          .attr("aria-label", opens(server))
          .on("click", M.Toggled({ id: server.id }))
          .children(
            Mark(h, markOf[server.status], false),
            h.span.class("truncate-1").children(server.name),
          ),
      )
    const menuItems = (server: GatewayView): ReadonlyArray<MenuItem> => {
      const item = (id: string, label = id) => ({ id, label, danger: false })
      const shownAs = stateButton(server, true)
      return [
        item("Edit"),
        ...(server.enabled && server.status !== "connected" && server.status !== "error"
          ? [item("Refresh")]
          : []),
        ...(server.auth === "oauth" && server.enabled && !needsSignIn(server)
          ? [item("Connect", "Sign in again")]
          : []),
        ...(server.auth !== "none" && server.secretSet ? [item("Disconnect")] : []),
        ...(server.enabled ? [item("Disable")] : shownAs ? [] : [item("Enable")]),
        { id: "Remove", label: "Remove…", danger: true, apart: true },
      ]
    }
    const detail = (server: GatewayView) => {
      const { id, lastSync } = server
      return h.div
        .class("gw-detail flex min-w-0 flex-1 flex-col gap-3")
        .attr("role", "region")
        .attr("aria-label", `${server.name} details`)
        .children(
          h.div.children(
            Button(h, { kind: "quiet", icon: "left", label: "All servers" }).on(
              "click",
              M.Toggled({ id }),
            ),
          ),
          h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
            h.h3.class("text-16 font-medium text-strong").children(server.name),
            h.code.class("text-12 text-muted").children(id),
            h.span
              .class("inline-flex items-center gap-2 text-12 whitespace-nowrap text-muted")
              .children(Mark(h, markOf[server.status], false), statusLabel(server.status)),
            m.busy === id && Loading(h, "Working…"),
            h.div.class("ml-auto flex items-center gap-2").children(
              stateButton(server, true),
              Button(h, { kind: "icon", icon: "menu", ariaLabel: `Actions for ${id}` })
                .attr("aria-haspopup", "menu")
                .attr("title", "Actions")
                .disabled(locked)
                .on("click", ({ x, y }) => M.OpenedMenu({ x, y })),
            ),
          ),
          server.description && h.p.class("text-13 text-muted").children(server.description),
          note(server) && ErrorLine(h, note(server) || ""),
          m.confirming === id &&
            Confirm(h, {
              question: `Remove ${id}, its credentials and grants?`,
              yes: "Remove",
              no: "Keep",
              confirm: M.Requested({ server, action: "Remove" }),
              cancel: M.ClickedRemove({ id: "" }),
            }),
          ServerDetails(h, { key: `${id}-${lastSync}`, props: { server } }),
          m.menu &&
            RowMenu(h, {
              key: `gateway-menu-${m.menus}`,
              x: m.menu.x,
              y: m.menu.y,
              label: `Actions for ${id}`,
              items: menuItems(server),
              onChose: (item) => M.PickedMenu({ id: item }),
              onDismissed: M.ClosedMenu(),
            }),
        )
    }
    const counts = [
      [count("connected"), "connected"],
      [count("needs_auth"), count("needs_auth") === 1 ? "needs sign-in" : "need sign-in"],
      [count("syncing"), "syncing"],
      [count("error"), count("error") === 1 ? "error" : "errors"],
      [count("disabled"), "disabled"],
    ] as const
    const scopes = [
      ["All", 0],
      ["Needs attention", servers.filter(attention).length],
      ["Disabled", count("disabled")],
    ] as const
    return Panel(
      h,
      {
        title: "Servers",
        description: counts
          .filter(([n]) => n)
          .map(([n, word]) => `${n} ${word}`)
          .join(" · "),
        actions: [
          Button(h, { label: "Refresh all", pending: m.busy === "*" })
            .disabled(locked || !servers.some((s) => s.enabled))
            .on("click", M.ClickedRefreshAll()),
          Button(h, { kind: "primary", label: "Add server" })
            .disabled(locked)
            .on("click", M.ClickedEdit({ server: null })),
        ],
      },
      active
        ? h.div.class("flex flex-wrap items-center gap-2 text-13").children(
            h.span
              .attr("role", "status")
              .class("mr-auto wrap-anywhere")
              .children(`Sign in to ${active} · ${m.total - m.queue.length + 1} of ${m.total}`),
            !!m.error &&
              Button(h, { kind: "primary", label: "Continue" })
                .disabled(!!m.busy)
                .on("click", M.ClickedContinue()),
            Button(h, { label: "Skip" }).disabled(!!m.busy).on("click", M.ClickedSkip()),
            Button(h, { kind: "quiet", label: "Stop" })
              .disabled(!!m.busy)
              .on("click", M.ClickedStop()),
          )
        : servers.some(needsSignIn) &&
            h.div.children(
              Button(h, { label: "Sign in to all" })
                .disabled(locked)
                .on("click", M.ClickedSignInAll()),
            ),
      !active &&
        !!m.skipped.length &&
        h.div.children(
          h.strong.children("Could not start sign-in"),
          m.skipped.map((error) => ErrorLine(h, error)),
        ),
      m.loadError && ErrorLine(h, m.loadError),
      m.error && ErrorLine(h, m.error),
      !!servers.length &&
        h.div
          .class("gw-top flex-wrap items-center gap-3")
          .attr("data-detail", selected ? "" : undefined)
          .children(
            h.input
              .class(fieldClass("max-w-field min-w-0 flex-1"))
              .attr("placeholder", "Find a server")
              .attr("aria-label", "Find a server")
              .value(m.query)
              .on("input", ({ value }) => M.Filtered({ query: value })),
            scopes.some(([label, n]) => label !== "All" && n > 0) &&
              Segmented(h, {
                label: "Show",
                items: scopes.map(([label, n]) => ({
                  label,
                  on: scope === label,
                  message: M.PickedScope({ scope: label }),
                  count: n,
                })),
              }),
          ),
      selected
        ? h.div.class("gw-split flex min-w-0 gap-4").children(
            h.ul
              .class("gw-side flex-none flex-col gap-1 border-r border-line pr-3")
              .attr("aria-label", "Servers")
              .children(
                shown.length
                  ? shown.flatMap((g) => g.servers.map(sideRow))
                  : h.li.class("text-12 text-muted").children("No matching servers."),
              ),
            detail(selected),
          )
        : !shown.length
          ? Empty(
              h,
              servers.length
                ? "No matching servers."
                : "Add a server to start sharing tools and prompts.",
            )
          : h.ul
              .class("gw-rows")
              .children(shown.flatMap((g) => group(g.title, g.servers.map(row)))),
    )
  },
})
