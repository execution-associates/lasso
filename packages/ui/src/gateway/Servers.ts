import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { GatewayInput, GatewayView } from "@lasso/protocol"
import { Effect, Schema as S, Stream } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Panel } from "../ui/Panel.ts"
import { Loading } from "../ui/Loading.ts"
import { Confirm, Empty, ErrorLine, State } from "../settings/parts.ts"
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

const DetailMessage = UiSchema.TaggedEnum({
  Loaded: { catalog: Catalog, who: S.String },
  Failed: { reason: S.String },
})
const Details = Command.make("gateway/Details", { args: { id: S.String } }, ({ id }) =>
  Effect.promise(async () => {
    const [detail, access] = await Promise.all([getCatalog(id), listGrants()])
    if (!detail.ok) return DetailMessage.Failed({ reason: detail.reason })
    const who = access.ok
      ? access.value.grants
          .filter((g) => g.kind === "server" && g.target === id)
          .map((g) => g.principal)
          .join(", ") || "None"
      : access.reason
    return DetailMessage.Loaded({ catalog: detail.value, who })
  }),
)
const ServerDetails = Html.component({
  name: "GatewayServerDetails",
  props: S.Struct({ id: S.String }),
  model: S.Struct({ catalog: S.NullOr(Catalog), who: S.String, error: S.String }),
  message: DetailMessage,
  restore: false,
}).make({
  init: ($) => $.set({ catalog: null, who: "", error: "" }).run(Details.make($.props)),
  update: {
    Loaded: ($, { catalog, who }) => $.evolve({ catalog, who }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, m) => {
    const c = m.catalog
    if (!c) return m.error ? ErrorLine(h, m.error) : Loading(h, "Loading catalog…")
    const entries = (label: string, items: typeof c.tools) =>
      h.div.children(
        h.h4.class("font-medium text-strong").children(`${label} · ${items.length}`),
        h.ul
          .class("max-h-pre overflow-y-auto")
          .children(
            items.map((x) =>
              h.li
                .key(x.name)
                .class("py-1")
                .children(h.code.class("text-strong").children(x.name), " ", x.description),
            ),
          ),
      )
    return h.div
      .class("flex flex-col gap-2 text-12 wrap-anywhere text-muted")
      .children(
        h.p.children(`Explicit grants · ${m.who}. See Grants for inherited access.`),
        c.server.description && h.p.children(c.server.description),
        c.instructions &&
          h.p.class("max-h-pre overflow-y-auto whitespace-pre-wrap").children(c.instructions),
        entries("Tools", c.tools),
        entries("Prompts", c.prompts),
      )
  },
})
const Action = S.Literals(["Connect", "Disconnect", "Refresh", "Remove", "Enable", "Disable"])
const Operation = { action: Action, server: GatewayView }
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
async function authorize(id: string) {
  const tab = window.open("about:blank", "_blank")
  if (!tab) return { ok: false as const, reason: "Allow pop-ups to connect this server." }
  tab.opener = null
  const r = await connectServer(id)
  if (!r.ok) {
    tab.close()
    return { ...r, startFailed: true }
  }
  const url = URL.parse(r.value.authorizationUrl)
  if (
    !url ||
    !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
  ) {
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
    expanded: S.String,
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
      expanded: "",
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
    Toggled: ($, { id }) => $.evolve({ expanded: id === $.model.expanded ? "" : id }),
    ClickedEdit: ($, { server }) => $.evolve({ editing: true, server, confirming: "", error: "" }),
    CancelledForm: ($) => $.evolve({ editing: false, server: null }),
    SavedForm: ($) =>
      $.evolve({ editing: false, server: null, query: "", expanded: "" }).run(LoadServers.make()),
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
    const count = (status: GatewayView["status"]) =>
      servers.filter((s) => s.status === status).length
    const shown = servers.filter((s) =>
      `${s.id} ${s.name} ${s.url} ${statusLabel(s.status)}`
        .toLowerCase()
        .includes(m.query.trim().toLowerCase()),
    )
    const row = (server: GatewayView) => {
      const { id, name, auth, status, enabled, lastSync } = server,
        open = m.expanded === id
      const actionButton = (action: typeof Action.Type) =>
        Button(h, { kind: "link", label: action, ariaLabel: `${action} ${id}` })
          .disabled(locked)
          .on("click", M.Requested({ server, action }))
      return h.li
        .key(id)
        .class("flex min-w-0 flex-col gap-2 py-3 wrap-anywhere")
        .children(
          h.div
            .class("flex flex-wrap items-center gap-2 text-13")
            .children(
              h.span.class("font-medium text-strong").children(name),
              h.code.class("text-12 text-muted").children(id),
              State(
                h,
                status === "connected"
                  ? "running"
                  : status === "needs_auth"
                    ? "needs-you"
                    : status === "error"
                      ? "error"
                      : "quiet",
                statusLabel(status),
              ),
              m.busy === id && Loading(h, "Working…"),
            ),
          h.p
            .class("text-12 text-muted")
            .children(
              `${URL.parse(server.url)?.host ?? ""} · ${auth === "oauth" ? "OAuth" : auth} · ${server.toolCount} tools · ${lastSync === null ? "Never synced" : `Synced ${new Date(lastSync).toLocaleString()}`}`,
            ),
          (status === "error" ||
            (server.message !== status && server.message !== "Credentials required")) &&
            ErrorLine(h, server.message),
          h.div.class("row-actions flex flex-wrap items-center gap-x-3 gap-y-2").children(
            Button(h, { label: open ? "Hide details" : "Details", ariaLabel: `Details for ${id}` })
              .attr("aria-expanded", String(open))
              .on("click", M.Toggled({ id })),
            needsSignIn(server)
              ? Button(h, { kind: "primary", label: "Sign in", ariaLabel: `Sign in to ${id}` })
                  .disabled(locked)
                  .on("click", M.Requested({ action: "Connect", server }))
              : auth === "oauth" && enabled && actionButton("Connect"),
            auth !== "none" && server.secretSet && actionButton("Disconnect"),
            enabled && actionButton("Refresh"),
            actionButton(enabled ? "Disable" : "Enable"),
            Button(h, { kind: "link", label: "Edit", ariaLabel: `Edit ${id}` })
              .disabled(locked)
              .on("click", M.ClickedEdit({ server })),
            m.confirming === id
              ? Confirm(h, {
                  question: `Remove ${id}, its credentials and grants?`,
                  yes: "Remove",
                  no: "Keep",
                  confirm: M.Requested({ server, action: "Remove" }),
                  cancel: M.ClickedRemove({ id: "" }),
                })
              : Button(h, { kind: "link", label: "Remove", ariaLabel: `Remove ${id}` })
                  .disabled(locked)
                  .on("click", M.ClickedRemove({ id })),
          ),
          open && ServerDetails(h, { key: `${id}-${lastSync}`, props: { id } }),
        )
    }
    return Panel(
      h,
      {
        title: "Servers",
        description: `${count("connected")} connected · ${count("needs_auth")} ${count("needs_auth") === 1 ? "needs" : "need"} sign-in · ${count("syncing")} syncing · ${count("error")} ${count("error") === 1 ? "error" : "errors"}${count("disabled") ? ` · ${count("disabled")} disabled` : ""}`,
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
        h.input
          .class(fieldClass("max-w-field"))
          .attr("placeholder", "Find a server")
          .attr("aria-label", "Find a server")
          .value(m.query)
          .on("input", ({ value }) => M.Filtered({ query: value })),
      !shown.length
        ? Empty(
            h,
            servers.length
              ? "No matching servers."
              : "Add a server to start sharing tools and prompts.",
          )
        : h.ul.class("divide-y divide-line").children(shown.map(row)),
    )
  },
})
