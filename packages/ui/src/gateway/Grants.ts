import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { GatewayView } from "@lasso/protocol"
import { Effect, Schema as S } from "effect"
import { changeGatewayServer, loadMcp } from "../bot/client.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Loading } from "../ui/Loading.ts"
import { Empty, ErrorLine } from "../settings/parts.ts"
import {
  Grant,
  Skills,
  Catalog,
  changeGrant,
  getCatalog,
  listGrants,
  listServers,
  listSkills,
} from "./client.ts"

export const Principals = S.Array(S.Struct({ id: S.String, label: S.String }))
const Access = S.Struct({
  servers: S.Array(GatewayView),
  grants: S.Array(Grant),
  skills: Skills.fields.skills,
  skillError: S.String,
})
const Change = { grant: Grant, revoke: S.Boolean }
export const GrantMessage = UiSchema.TaggedEnum({
  Loaded: { access: Access },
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
export const LoadAccess = Command.make("gateway/LoadAccess", { args: { bot: Bot } }, ({ bot }) =>
  Effect.promise(async () => {
    const [servers, grants, skills] = await Promise.all([
      listServers(),
      bot === null ? listGrants() : loadBotGrants(bot),
      bot === null ? listSkills() : null,
    ])
    if (!servers.ok) return M.Failed({ reason: servers.reason })
    if (!grants.ok) return M.Failed({ reason: grants.reason })
    return M.Loaded({
      access: {
        ...servers.value,
        ...grants.value,
        skills: skills?.ok ? skills.value.skills : [],
        skillError: skills && !skills.ok ? skills.reason : "",
      },
    })
  }),
)
export async function loadBotGrants(bot: string) {
  const reply = await loadMcp(bot)
  if (!reply.ok) return reply
  const grants = reply.value
    .filter(
      (s) =>
        s.gateway &&
        s.granted !== false &&
        s.url?.split("?")[0]?.endsWith("/gw/skills/mcp") !== true,
    )
    .map((s): Grant => ({
      principal: `bot:${bot}`,
      kind: "server",
      target: s.name,
      tools: s.tools ?? null,
    }))
  return { ok: true as const, value: { grants } }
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
      onlyGranted: false,
      error: "",
      saving: false,
    }).run(LoadAccess.make({ bot: $.props.bot })),
  update: {
    Loaded: ($, { access }) => $.evolve({ access }),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    PickedPrincipal: ($, { principal }) => $.evolve({ ...closed, principal, error: "", query: "" }),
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
    const choices = new Map(h.props.principals.map((p) => [p.id, p.label]))
    for (const g of access.grants)
      if (!choices.has(g.principal)) choices.set(g.principal, g.principal)
    choices.set(principal, choices.get(principal) ?? principal)
    const granted = access.grants.filter((g) => g.principal === principal)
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
                  : h.div.class("max-h-64 overflow-y-auto").children(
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
          ? access.servers.map((s) => [s.id, s.name] as const)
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
      h.props.bot === null &&
        h.select
          .class(fieldClass("max-w-field"))
          .attr("aria-label", "Grant access to")
          .value(principal)
          .disabled(saving)
          .on("change", ({ value }) => M.PickedPrincipal({ principal: value }))
          .children(
            [...choices].map(([id, label]) => h.option.key(id).attr("value", id).children(label)),
          ),
      principal.startsWith("agent:") &&
        Empty(
          h,
          granted.length
            ? "Individual grants replace all defaults. Revoking the last restores the defaults."
            : "This agent inherits the defaults. Its first individual grant replaces all defaults.",
        ),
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
