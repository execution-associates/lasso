import { Command, Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { GatewayView, GatewayAccess, GatewayPrincipal, GatewaySettings } from "@lasso/protocol"
import { Effect, Schema as S } from "effect"
import { changeGatewayServer, loadMcp } from "../bot/client.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Loading } from "../ui/Loading.ts"
import { Switch } from "../ui/Switch.ts"
import { Confirm, Empty, ErrorLine } from "../settings/parts.ts"
import {
  Grant,
  getPolicy,
  savePolicy,
  setMode,
  getAccess,
  Policy,
  Skills,
  Catalog,
  changeGrant,
  getCatalog,
  listGrants,
  listServers,
  listSkills,
} from "./client.ts"

export const Principals = S.Array(S.Struct({ id: S.String, label: S.String }))
function privacy(a: GatewayAccess) {
  if (a.private) return "private"
  const reasons = a.privateReasons?.map((reason) => {
    if (reason === "people") return "invited people"
    if (reason === "webhook") return "job webhook"
    if (reason === "launch_channels") return "extra launch channels"
    if (reason.startsWith("channel:")) return `${reason.slice(8)} channel`
    return "could not verify access"
  })
  return reasons?.length ? `has other people (${reasons.join(", ")})` : "has other people"
}
const DefaultKey = S.Literals(["agentsDefault", "privateBotsDefault"])
const DefaultChange = { key: DefaultKey, value: GatewaySettings.fields.agentsDefault }
const Access = S.Struct({
  policy: S.NullOr(Policy),
  custom: S.Array(S.String),
  effective: S.Record(S.String, GatewayAccess),
  failures: S.Record(S.String, S.String),
  servers: S.Array(GatewayView),
  grants: S.Array(Grant),
  skills: Skills.fields.skills,
  skillError: S.String,
})
const Change = { grant: Grant, revoke: S.Boolean }
export const GrantMessage = UiSchema.TaggedEnum({
  Loaded: { access: Access },
  ToggledDefault: DefaultChange,
  ClickedReset: { confirming: S.Boolean },
  ChangedMode: GatewayPrincipal.fields,
  Reload: {},
  Failed: { reason: S.String },
  PickedPrincipal: { principal: S.String },
  Searched: { value: S.String },
  ToggledGranted: {},
  ClickedEdit: { id: S.String, tools: Grant.fields.tools },
  ClickedCancel: {},
  LoadedTools: { id: S.String, tools: Catalog.fields.tools },
  FailedTools: { id: S.String, reason: S.String },
  FilteredTools: { value: S.String },
  ToggledTool: { name: S.String },
  ToggledAll: {},
  ClickedApply: Change,
  Saved: Change,
})
const M = GrantMessage
const Bot = S.NullOr(S.String)
export const SaveDefault = Command.make(
  "gateway/SaveDefault",
  { args: DefaultChange },
  ({ key, value }) =>
    Effect.promise(async () => {
      const result = await savePolicy({ [key]: value })
      return result.ok ? M.Reload() : M.Failed({ reason: result.reason })
    }),
)
export const SaveMode = Command.make(
  "gateway/SaveMode",
  { args: GatewayPrincipal.fields },
  (input) =>
    Effect.promise(async () => {
      const result = await setMode(input)
      return result.ok ? M.Reload() : M.Failed({ reason: result.reason })
    }),
)
export const LoadAccess = Command.make(
  "gateway/LoadAccess",
  { args: { bot: Bot, ids: S.Array(S.String) } },
  ({ bot, ids }) =>
    Effect.promise(async () => {
      const effective: Record<string, GatewayAccess> = {}
      const failures: Record<string, string> = {}
      const [servers, grants, skills, policy] = await Promise.all([
        listServers(),
        bot === null ? listGrants() : loadBotGrants(bot),
        bot === null ? listSkills() : null,
        bot === null ? getPolicy() : null,
        Effect.runPromise(
          Effect.forEach(
            ids,
            (id) =>
              Effect.promise(async () => {
                const result = await getAccess(id)
                if (result.ok) effective[id] = result.value
                else failures[id] = result.reason
              }),
            { concurrency: 4 },
          ),
        ),
      ])
      if (!servers.ok) return M.Failed({ reason: servers.reason })
      if (!grants.ok) return M.Failed({ reason: grants.reason })
      if (policy && !policy.ok) return M.Failed({ reason: policy.reason })
      if (!bot && grants.value.custom === undefined)
        return M.Failed({ reason: "Gateway defaults are not available yet." })
      return M.Loaded({
        access: {
          ...servers.value,
          grants: grants.value.grants,
          custom: grants.value.custom ?? [],
          effective,
          failures,
          policy: policy?.value ?? null,
          skills: skills?.ok ? skills.value.skills : [],
          skillError: skills && !skills.ok ? skills.reason : "",
        },
      })
    }),
)
const load = (
  props: { bot: typeof Bot.Type; principals: typeof Principals.Type },
  principal: string,
) =>
  LoadAccess.make({
    bot: props.bot,
    ids: props.bot
      ? [`bot:${props.bot}`]
      : [
          ...props.principals.filter((p) => p.id.startsWith("bot:")).map((p) => p.id),
          ...(principal.startsWith("agent:") ? [principal] : []),
        ],
  })
export async function loadBotGrants(bot: string) {
  const reply = await loadMcp(bot)
  if (!reply.ok) return reply
  const grants = reply.value
    .filter(
      (s) =>
        s.gateway &&
        !s.inherited &&
        s.granted !== false &&
        s.url?.split("?")[0]?.endsWith("/gw/skills/mcp") !== true,
    )
    .map((s): Grant => ({
      principal: `bot:${bot}`,
      kind: "server",
      target: s.name,
      tools: s.tools ?? null,
    }))
  return { ok: true as const, value: { grants, custom: [] } }
}
export const LoadTools = Command.make("gateway/LoadTools", { args: { id: S.String } }, ({ id }) =>
  Effect.promise(async () => {
    const result = await getCatalog(id)
    return result.ok
      ? M.LoadedTools({ id, tools: result.value.tools })
      : M.FailedTools({ id, reason: result.reason })
  }),
)
export const ApplyGrant = Command.make(
  "gateway/ApplyGrant",
  { args: { ...Change, bot: Bot }, mode: "queue" },
  ({ grant, revoke, bot }) =>
    Effect.promise(async () => {
      const result = await (bot === null
        ? changeGrant(grant, revoke)
        : changeGatewayServer(bot, grant.target, revoke ? undefined : grant.tools))
      return result.ok ? M.Saved({ grant, revoke }) : M.Failed({ reason: result.reason })
    }),
)
const selectedAccess = Html.ref("GatewayGrantEditor.selection", "div")
const closed = { editing: "", selected: [], all: false, tools: null, filter: "", toolError: "" }
const matches = (value: string, query: string) =>
  value.toLowerCase().includes(query.trim().toLowerCase())
export const GrantEditor = Html.component({
  name: "GatewayGrantEditor",
  props: S.Struct({ bot: Bot, principals: Principals }),
  model: S.Struct({
    access: S.NullOr(Access),
    principal: S.String,
    query: S.String,
    confirming: S.Boolean,
    onlyGranted: S.Boolean,
    error: S.String,
    saving: S.Boolean,
    editing: S.String,
    selected: S.Array(S.String),
    all: S.Boolean,
    tools: S.NullOr(Catalog.fields.tools),
    filter: S.String,
    toolError: S.String,
  }),
  message: M,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      ...closed,
      principal: $.props.bot === null ? "agents" : `bot:${$.props.bot}`,
      access: null,
      query: "",
      confirming: false,
      onlyGranted: false,
      error: "",
      saving: false,
    }).run(load($.props, "")),
  update: {
    Loaded: ($, { access }) =>
      $.evolve({
        access,
        saving: false,
        confirming: false,
        principal:
          $.model.principal === "agents" && access.policy?.agentsDefault !== "custom"
            ? ""
            : $.model.principal,
      }),
    ToggledDefault: ($, { key, value }) =>
      $.evolve({
        ...closed,
        saving: true,
        error: "",
        confirming: false,
        principal: key === "agentsDefault" && value === "custom" ? "agents" : $.model.principal,
      }).run(SaveDefault.make({ key, value })),
    ClickedReset: ($, { confirming }) => $.evolve({ confirming }),
    ChangedMode: ($, { principal, mode }) =>
      $.evolve({
        ...closed,
        saving: true,
        error: "",
        confirming: false,
        query: "",
        onlyGranted: false,
      }).run(SaveMode.make({ principal, mode })),
    Reload: ($) => $.evolve({ access: null }).run(load($.props, $.model.principal)),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    PickedPrincipal: ($, { principal }) => {
      const next = $.evolve({
        ...closed,
        principal,
        saving: principal.startsWith("agent:"),
        error: "",
        query: "",
        onlyGranted: false,
        confirming: false,
      })
      if (principal.startsWith("agent:")) return next.run(load($.props, principal))
      return $.model.access?.effective[principal]
        ? next.run(
            HtmlCommand.scrollIntoView(selectedAccess, () => Component.noop, { block: "nearest" }),
          )
        : next
    },
    Searched: ($, { value }) => $.evolve({ query: value }),
    ToggledGranted: ($) => $.evolve({ onlyGranted: !$.model.onlyGranted }),
    ClickedEdit: ($, { id, tools }) =>
      $.evolve({
        ...closed,
        editing: id,
        selected: tools ?? [],
        all: tools === null,
        error: "",
      }).run(LoadTools.make({ id })),
    ClickedCancel: ($) => $.evolve({ ...closed, error: "" }),
    LoadedTools: ($, { id, tools }) => (id !== $.model.editing ? $.model : $.evolve({ tools })),
    FailedTools: ($, { id, reason }) =>
      id !== $.model.editing ? $.model : $.evolve({ toolError: reason }),
    FilteredTools: ($, { value }) => $.evolve({ filter: value }),
    ToggledAll: ($) => $.evolve({ all: !$.model.all }),
    ToggledTool: ($, { name }) =>
      $.evolve({
        selected: (xs) => (xs.includes(name) ? xs.filter((x) => x !== name) : [...xs, name]),
      }),
    ClickedApply: ($, { grant, revoke }) =>
      $.model.saving
        ? $.model
        : $.evolve({ saving: true, error: "" }).run(
            ApplyGrant.make({ grant, revoke, bot: $.props.bot }),
          ),
    Saved: ($, { grant, revoke }) => {
      const access = $.model.access
      if (!access) return $.model
      const rest = access.grants.filter(
        (g) =>
          g.principal !== grant.principal || g.kind !== grant.kind || g.target !== grant.target,
      )
      return $.evolve({
        ...closed,
        saving: false,
        access: { ...access, grants: revoke ? rest : [...rest, grant] },
      })
    },
  },
  view: (h, m) => {
    const { access, principal, saving } = m
    if (!access) return m.error ? ErrorLine(h, m.error) : Loading(h, "Loading gateway grants…")
    const policy = access.policy
    const current = access.effective[principal]
    const defaults = principal === "agents" && policy?.agentsDefault === "custom"
    const editable = defaults || current?.mode === "custom"
    const granted = access.grants.filter((g) => g.principal === principal)
    const summary = (id: string) => {
      const a = access.effective[id]
      if (!a) return access.failures[id] ?? "Loading…"
      const n =
        a.mode === "custom"
          ? access.grants.filter(
              (g) =>
                g.principal === id &&
                g.kind === "server" &&
                access.servers.some((s) => s.id === g.target && s.enabled),
            ).length
          : a.servers.length
      return a.all
        ? "Everything"
        : `${a.mode === "custom" ? "Custom" : "Default"} (${n} ${n === 1 ? "server" : "servers"})`
    }
    const agents = new Map(
      h.props.principals.filter((p) => p.id.startsWith("agent:")).map((p) => [p.id, p.label]),
    )
    for (const id of access.custom)
      if (id.startsWith("agent:") && !agents.has(id)) agents.set(id, id)
    const choose = (id: string, label: string) => {
      const a = access.effective[id]
      return h.button
        .key(id)
        .attr("type", "button")
        .class(
          "flex w-full flex-wrap items-center gap-2 rounded-chip px-2 py-2 text-left text-13 wrap-anywhere hover:bg-plate",
          id === principal ? "bg-plate text-accent" : "text-strong",
        )
        .attr(
          "aria-label",
          id === "agents"
            ? label
            : [label, a?.private === undefined ? "" : privacy(a), summary(id)]
                .filter(Boolean)
                .join(", "),
        )
        .attr("aria-pressed", String(principal === id))
        .disabled(saving)
        .on("click", M.PickedPrincipal({ principal: id }))
        .children(
          label,
          a?.private !== undefined &&
            h.span
              .class("rounded-chip border border-line px-1 text-12 text-muted")
              .children(privacy(a)),
          id !== "agents" && h.span.class("ml-auto text-12 text-muted").children(summary(id)),
        )
    }
    const toggle = (key: typeof DefaultKey.Type, label: string) =>
      Switch(h, {
        label,
        on: policy?.[key] === "all",
        disabled: saving,
        message: M.ToggledDefault({ key, value: policy?.[key] === "all" ? "custom" : "all" }),
      })
    const picker =
      !h.props.bot &&
      h.div.class("flex min-w-0 flex-col gap-3").children(
        policy?.agentsDefault && policy.privateBotsDefault
          ? h.div
              .class("flex flex-col gap-3")
              .children(
                toggle("agentsDefault", "Agents get every server, tool and skill"),
                toggle("privateBotsDefault", "Bots that only talk to you get everything"),
                Empty(
                  h,
                  "Bots other people can reach — invited people, outside channels or webhooks — only get what you grant them.",
                ),
              )
          : Empty(h, "Gateway defaults are not available yet."),
        h.div.class("border-t border-line pt-2").children(
          policy?.agentsDefault === "custom" && choose("agents", "All agents (default)"),
          h.props.principals
            .filter((p) => p.id.startsWith("bot:"))
            .map((p) => choose(p.id, p.label)),
        ),
        agents.size > 0 &&
          h.select
            .class(fieldClass("max-w-field"))
            .attr("aria-label", "Grant access to")
            .value(principal.startsWith("agent:") ? principal : "")
            .disabled(saving)
            .on("change", ({ value }) => M.PickedPrincipal({ principal: value }))
            .children(
              h.option.attr("value", "").children("Choose an agent…"),
              [...agents].map(([id, label]) => h.option.key(id).attr("value", id).children(label)),
            ),
      )
    const intro =
      current &&
      h.div
        .ref(selectedAccess)
        .class("flex min-w-0 flex-col gap-2 border-t border-line pt-3 text-13 wrap-anywhere")
        .children(
          h.props.bot &&
            current.private !== undefined &&
            h.span
              .class("self-start rounded-chip border border-line px-1 text-12 text-muted")
              .children(privacy(current)),
          !h.props.bot &&
            h.h3
              .class("font-medium text-strong")
              .children(h.props.principals.find((p) => p.id === principal)?.label ?? principal),
          h.p.children(
            current.mode === "custom"
              ? "Custom access. Only the grants below apply."
              : current.all
                ? current.private
                  ? "This bot gets every gateway server (default for private bots)."
                  : "This agent gets every server, tool and skill by default."
                : current.private === false
                  ? "This bot only gets what you grant (other people can talk to it)."
                  : current.private
                    ? "This private bot only gets what you grant."
                    : "This agent uses the grants for all agents.",
          ),
          current.mode === "default" &&
            h.details
              .key(principal)
              .class("text-12 text-muted")
              .children(
                h.summary
                  .class("cursor-pointer text-ink")
                  .children(
                    `${current.servers.length} ${current.servers.length === 1 ? "server" : "servers"} · ${current.skills.length} ${current.skills.length === 1 ? "skill" : "skills"}`,
                  ),
                h.div.class("flex max-h-pre flex-col gap-1 overflow-y-auto py-2").children(
                  current.servers.map(({ id, tools }) =>
                    h.p
                      .key(id)
                      .children(
                        `${id} · ${tools === null ? "All tools" : tools.join(", ") || "No tools"}${current.all || principal.startsWith("agent:") ? " · Inherited" : ""}`,
                      ),
                  ),
                  current.skills.length > 0 &&
                    h.p.children(`Skills · ${current.skills.join(", ")}`),
                  !current.all &&
                    !current.servers.length &&
                    !current.skills.length &&
                    "No servers or skills granted.",
                ),
              ),
          current.mode === "custom" &&
            h.props.bot &&
            current.skills.length > 0 &&
            Empty(
              h,
              `Skills · ${current.skills.join(", ")}. Edit in Settings › MCP gateway › Grants.`,
            ),
          h.div.class("flex flex-wrap items-center gap-2").children(
            current.mode === "custom"
              ? m.confirming
                ? Confirm(h, {
                    question: "Delete these grants and use the default access?",
                    yes: "Reset",
                    no: "Cancel",
                    confirm: M.ChangedMode({ principal, mode: "default" }),
                    cancel: M.ClickedReset({ confirming: false }),
                  })
                : Button(h, { label: "Reset to default" })
                    .disabled(saving)
                    .on("click", M.ClickedReset({ confirming: true }))
              : Button(h, {
                  label:
                    current.all || current.servers.length || current.skills.length
                      ? "Restrict…"
                      : "Choose grants",
                })
                  .disabled(saving)
                  .on("click", M.ChangedMode({ principal, mode: "custom" })),
            current.mode === "default" && Empty(h, "Custom access starts with no grants."),
          ),
        )
    if (!editable)
      return h.div
        .class("flex min-w-0 flex-col gap-3")
        .children(
          picker,
          m.error && ErrorLine(h, m.error),
          intro ||
            (principal &&
              Empty(
                h,
                access.failures[principal] ??
                  (saving ? "Loading access…" : "Access is not available yet."),
              )),
        )
    const editor = (target: string) => {
      const tools = new Map(m.tools?.map((t) => [t.name, t.description]))
      for (const name of m.selected)
        if (!tools.has(name)) tools.set(name, "Outside the current catalog")
      const shown = [...tools].filter(([name, description]) =>
        matches(`${name} ${description}`, m.filter),
      )
      return h.div.class("flex min-w-0 flex-col gap-2 py-2").children(
        h.label
          .class("flex items-center gap-2 text-13")
          .children(
            h.input
              .attr("type", "checkbox")
              .class("accent-accent")
              .checked(m.all)
              .on("change", M.ToggledAll()),
            "All tools, including future tools",
          ),
        !m.all &&
          h.div.class("flex flex-col gap-2").children(
            h.input
              .class(fieldClass())
              .attr("placeholder", "Search tools")
              .attr("aria-label", "Search tools")
              .value(m.filter)
              .on("input", ({ value }) => M.FilteredTools({ value })),
            m.toolError
              ? ErrorLine(h, m.toolError)
              : !m.tools
                ? Loading(h, "Loading tools…")
                : !shown.length
                  ? Empty(
                      h,
                      m.filter
                        ? "No matching tools."
                        : "No tools in the catalog. Refresh the server to check again.",
                    )
                  : h.div.class("max-h-pre overflow-y-auto").children(
                      shown.map(([name, desc]) =>
                        h.label
                          .key(name)
                          .class("flex cursor-pointer items-start gap-2 py-1 wrap-anywhere")
                          .children(
                            h.input
                              .class("mt-1 accent-accent")
                              .attr("type", "checkbox")
                              .checked(m.selected.includes(name))
                              .attr("aria-label", name)
                              .on("change", M.ToggledTool({ name })),
                            h.span.children(
                              h.span.class("font-mono text-13 text-strong").children(name),
                              h.span.class("block text-12 text-muted").children(desc),
                            ),
                          ),
                      ),
                    ),
            Empty(h, `${m.selected.length} selected. Prompts and resources remain available.`),
          ),
        h.div.class("flex flex-wrap gap-2").children(
          Button(h, { kind: "primary", label: "Save grant", pending: saving })
            .disabled(saving || (!m.all && !m.tools))
            .on(
              "click",
              M.ClickedApply({
                grant: { principal, kind: "server", target, tools: m.all ? null : m.selected },
                revoke: false,
              }),
            ),
          Button(h, { label: "Cancel", kind: "quiet" })
            .disabled(saving)
            .on("click", M.ClickedCancel()),
        ),
      )
    }
    const list = (kind: Grant["kind"]) => {
      const names = new Map(
        kind === "server"
          ? access.servers.map((s) => [s.id, s.enabled ? s.name : `${s.name} (disabled)`] as const)
          : access.skills.filter((s) => s.name && !s.problem).map((s) => [s.name, s.name] as const),
      )
      const existing = new Map(granted.filter((g) => g.kind === kind).map((g) => [g.target, g]))
      for (const id of existing.keys()) if (!names.has(id)) names.set(id, id)
      const rows = [...names].filter(
        ([id, name]) => (!m.onlyGranted || existing.has(id)) && matches(`${id} ${name}`, m.query),
      )
      return !rows.length
        ? Empty(h, m.query || m.onlyGranted ? `No matching ${kind}s.` : `No ${kind}s yet.`)
        : h.ul.class("divide-y divide-line").children(
            rows.map(([id, name]) => {
              const g = existing.get(id)
              const editing = m.editing === id && kind === "server"
              return h.li
                .key(id)
                .class("py-2 text-13")
                .children(
                  h.div.class("flex flex-wrap items-center gap-2").children(
                    h.span
                      .class("mr-auto wrap-anywhere text-strong")
                      .children(
                        name,
                        id !== name &&
                          h.span.class("font-mono text-12 text-muted").children(` · ${id}`),
                      ),
                    g &&
                      h.span
                        .class("text-12 text-muted")
                        .children(
                          kind === "skill"
                            ? "Granted"
                            : g.tools === null
                              ? "All tools"
                              : `${g.tools.length} ${g.tools.length === 1 ? "tool" : "tools"}`,
                        ),
                    !editing &&
                      kind === "server" &&
                      Button(h, {
                        label: g ? "Edit tools" : "Restrict tools",
                        ariaLabel: `${g ? "Edit" : "Restrict"} tools for ${id}`,
                        kind: "link",
                      })
                        .disabled(saving || !!m.editing)
                        .on("click", M.ClickedEdit({ id, tools: g ? g.tools : [] })),
                    !editing &&
                      Button(h, {
                        label: g ? "Revoke" : kind === "skill" ? "Grant" : "Grant all",
                        ariaLabel: `${g ? "Revoke" : "Grant"} ${kind} ${id}`,
                      })
                        .disabled(saving || !!m.editing)
                        .on(
                          "click",
                          M.ClickedApply({
                            grant: g ?? { principal, kind, target: id, tools: null },
                            revoke: !!g,
                          }),
                        ),
                  ),
                  editing && editor(id),
                )
            }),
          )
    }
    return h.div.class("flex min-w-0 flex-col gap-3").children(
      picker,
      intro,
      defaults && h.h3.class("text-13 font-medium text-strong").children("All agents (default)"),
      h.input
        .class(fieldClass("max-w-field"))
        .disabled(!!m.editing)
        .attr("aria-label", "Filter grants")
        .attr("placeholder", h.props.bot ? "Find a server" : "Find a server or skill")
        .value(m.query)
        .on("input", ({ value }) => M.Searched({ value })),
      h.label
        .class("flex items-center gap-2 text-12 text-muted")
        .children(
          h.input
            .attr("type", "checkbox")
            .class("accent-accent")
            .disabled(!!m.editing)
            .checked(m.onlyGranted)
            .on("change", M.ToggledGranted()),
          `Granted only (${granted.length})`,
        ),
      m.error && ErrorLine(h, m.error),
      h.h3.class("text-13 font-medium text-strong").children("Servers"),
      list("server"),
      h.props.bot === null && h.h3.class("text-13 font-medium text-strong").children("Skills"),
      h.props.bot === null && (access.skillError ? ErrorLine(h, access.skillError) : list("skill")),
    )
  },
})
