// Access: who gets which gateway servers, tools and skills. Every agent follows
// "agents" and every bot follows "bots" until it is given access of its own.
import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { GatewayView, GatewayPrincipal } from "@throne/protocol"
import { Effect, Schema as S } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Confirm, Empty, ErrorLine } from "../settings/parts.ts"
import {
  Grant,
  getPolicy,
  savePolicy,
  setMode,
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
const Shared = S.Literals(["agents", "bots"])
const Access = S.Struct({
  policy: Policy,
  custom: S.Array(S.String),
  servers: S.Array(GatewayView),
  grants: S.Array(Grant),
  skills: Skills.fields.skills,
  skillError: S.String,
})
type Access = typeof Access.Type
const Change = { grant: Grant, revoke: S.Boolean }
const Many = { grants: S.Array(Grant), revoke: S.Boolean }
const Default = { shared: Shared, everything: S.Boolean, grants: S.Array(Grant) }
const Mode = { ...GatewayPrincipal.fields, grants: S.Array(Grant) }
export const GrantMessage = UiSchema.TaggedEnum({
  Loaded: { access: Access },
  Failed: { reason: S.String },
  Rejected: { reason: S.String },
  Reload: {},
  Picked: { principal: S.String },
  PickedDefault: Default,
  PickedMode: Mode,
  AskedReset: { confirming: S.Boolean },
  Searched: { value: S.String },
  Toggled: Change,
  ToggledMany: Many,
  OpenedTools: { id: S.String },
  LoadedTools: { id: S.String, tools: Catalog.fields.tools },
  FailedTools: { id: S.String, reason: S.String },
  FilteredTools: { value: S.String },
  Saved: {},
})
const M = GrantMessage

const sharedOf = (id: string): typeof Shared.Type =>
  id === "bots" || id.startsWith("bot:") ? "bots" : "agents"
const everyone = { agents: "all agents", bots: "all bots" } as const
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const usable = (access: Access) => access.skills.filter((s) => s.name && !s.problem)
/** What a bot or agent gets, and whose grants say so. */
export function resolve(access: Access, id: string) {
  const shared = sharedOf(id)
  const own = id !== shared && access.custom.includes(id)
  const all = shared === "bots" ? access.policy.botsDefault : access.policy.agentsDefault
  const source = own ? id : shared
  return {
    shared,
    own,
    everything: !own && all !== "custom",
    source,
    grants: access.grants.filter((g) => g.principal === source),
  }
}
/** Everything on offer now, as grants of its own: where picking starts from. */
const everything = (access: Access, principal: string): Grant[] => [
  ...access.servers
    .filter((s) => s.enabled)
    .map((s): Grant => ({ principal, kind: "server", target: s.id, tools: null })),
  ...usable(access).map((s): Grant => ({ principal, kind: "skill", target: s.name, tools: null })),
]
function summary(access: Access, id: string) {
  const at = resolve(access, id)
  if (at.everything) return "Everything"
  const servers = at.grants.filter(
    (g) => g.kind === "server" && access.servers.some((s) => s.id === g.target && s.enabled),
  ).length
  const skills = at.grants.filter(
    (g) => g.kind === "skill" && usable(access).some((s) => s.name === g.target),
  ).length
  return servers || skills
    ? [servers && plural(servers, "server"), skills && plural(skills, "skill")]
        .filter(Boolean)
        .join(" · ")
    : "Nothing"
}

export const LoadAccess = Command.make("gateway/LoadAccess", {}, () =>
  Effect.promise(async () => {
    const [servers, grants, skills, policy] = await Promise.all([
      listServers(),
      listGrants(),
      listSkills(),
      getPolicy(),
    ])
    if (!servers.ok) return M.Failed({ reason: servers.reason })
    if (!grants.ok) return M.Failed({ reason: grants.reason })
    if (!policy.ok) return M.Failed({ reason: policy.reason })
    return M.Loaded({
      access: {
        ...servers.value,
        grants: grants.value.grants,
        custom: grants.value.custom ?? [],
        policy: policy.value,
        skills: skills.ok ? skills.value.skills : [],
        skillError: skills.ok ? "" : skills.reason,
      },
    })
  }),
)
const each = async (grants: readonly Grant[], revoke: boolean) => {
  for (const grant of grants) {
    const result = await changeGrant(grant, revoke)
    if (!result.ok) return result.reason
  }
  return ""
}
/** "Only these" starts from the grants given, so nobody drops to nothing on the switch. */
export const SaveDefault = Command.make(
  "gateway/SaveDefault",
  { args: Default },
  ({ shared, everything: all, grants }) =>
    Effect.promise(async () => {
      const failed = await each(grants, false)
      if (failed) return M.Rejected({ reason: failed })
      const value = all ? "all" : "custom"
      const result = await savePolicy(
        shared === "bots" ? { botsDefault: value } : { agentsDefault: value },
      )
      return result.ok ? M.Reload() : M.Rejected({ reason: result.reason })
    }),
)
export const SaveMode = Command.make(
  "gateway/SaveMode",
  { args: Mode },
  ({ principal, mode, grants }) =>
    Effect.promise(async () => {
      const result = await setMode({ principal, mode })
      if (!result.ok) return M.Rejected({ reason: result.reason })
      const failed = await each(grants, false)
      return failed ? M.Rejected({ reason: failed }) : M.Reload()
    }),
)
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
  { args: Change, mode: "queue" },
  ({ grant, revoke }) =>
    Effect.promise(async () => {
      const result = await changeGrant(grant, revoke)
      return result.ok ? M.Saved() : M.Rejected({ reason: result.reason })
    }),
)
export const ApplyMany = Command.make("gateway/ApplyMany", { args: Many }, ({ grants, revoke }) =>
  Effect.promise(async () => {
    const failed = await each(grants, revoke)
    return failed ? M.Rejected({ reason: failed }) : M.Reload()
  }),
)

const closed = { open: "", tools: null, filter: "", toolError: "" }
const matches = (value: string, query: string) =>
  value.toLowerCase().includes(query.trim().toLowerCase())
const same = (a: Grant, b: Grant) =>
  a.principal === b.principal && a.kind === b.kind && a.target === b.target
export const GrantEditor = Html.component({
  name: "GatewayGrantEditor",
  props: S.Struct({
    /** One bot's own access, with no list of who beside it. */
    bot: S.NullOr(S.String),
    principals: Principals,
    show: S.Literals(["all", "server", "skill"]),
  }),
  model: S.Struct({
    access: S.NullOr(Access),
    principal: S.String,
    query: S.String,
    confirming: S.Boolean,
    error: S.String,
    saving: S.Boolean,
    /** Ticks sent and not yet answered, and whether one was refused. */
    pending: S.Number,
    stale: S.Boolean,
    open: S.String,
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
      principal: $.props.bot === null ? "" : `bot:${$.props.bot}`,
      access: null,
      query: "",
      confirming: false,
      error: "",
      saving: false,
      pending: 0,
      stale: false,
    }).run(LoadAccess.make()),
  update: {
    Loaded: ($, { access }) => $.evolve({ access, saving: false, confirming: false }),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    // What is on screen may be ahead of what was saved: read it again, once
    // every tick still on its way has been answered.
    Rejected: ($, { reason }) => {
      const pending = Math.max(0, $.model.pending - 1)
      const next = $.evolve({ error: reason, pending, stale: pending > 0, saving: pending > 0 })
      return pending > 0 ? next : next.run(LoadAccess.make())
    },
    Reload: ($) => $.run(LoadAccess.make()),
    Picked: ($, { principal }) =>
      $.evolve({ ...closed, principal, query: "", confirming: false, error: "" }),
    PickedDefault: ($, change) =>
      $.model.saving || $.model.pending
        ? $.model
        : $.evolve({ ...closed, saving: true, error: "" }).run(
            SaveDefault.make({
              shared: change.shared,
              everything: change.everything,
              grants: change.grants,
            }),
          ),
    PickedMode: ($, change) =>
      $.model.saving || $.model.pending
        ? $.model
        : $.evolve({ ...closed, saving: true, error: "", confirming: false }).run(
            SaveMode.make({
              principal: change.principal,
              mode: change.mode,
              grants: change.grants,
            }),
          ),
    AskedReset: ($, { confirming }) => $.evolve({ confirming }),
    Searched: ($, { value }) => $.evolve({ query: value }),
    Toggled: ($, { grant, revoke }) => {
      const access = $.model.access
      if (!access || $.model.saving) return $.model
      const rest = access.grants.filter((g) => !same(g, grant))
      return $.evolve({
        error: "",
        pending: $.model.pending + 1,
        access: { ...access, grants: revoke ? rest : [...rest, grant] },
        ...(revoke && $.model.open === grant.target ? closed : {}),
      }).run(ApplyGrant.make({ grant, revoke }))
    },
    ToggledMany: ($, change) =>
      $.model.saving || $.model.pending || !change.grants.length
        ? $.model
        : $.evolve({ ...closed, saving: true, error: "" }).run(
            ApplyMany.make({ grants: change.grants, revoke: change.revoke }),
          ),
    OpenedTools: ($, { id }) =>
      $.model.open === id
        ? $.evolve(closed)
        : $.evolve({ ...closed, open: id }).run(LoadTools.make({ id })),
    LoadedTools: ($, { id, tools }) => (id !== $.model.open ? $.model : $.evolve({ tools })),
    FailedTools: ($, { id, reason }) =>
      id !== $.model.open ? $.model : $.evolve({ toolError: reason }),
    FilteredTools: ($, { value }) => $.evolve({ filter: value }),
    Saved: ($) => {
      const pending = Math.max(0, $.model.pending - 1)
      return pending > 0 || !$.model.stale
        ? $.evolve({ pending })
        : $.evolve({ pending, stale: false }).run(LoadAccess.make())
    },
  },
  view: (h, m) => {
    const { access, principal, saving } = m
    if (!access) return m.error ? ErrorLine(h, m.error) : Loading(h, "Loading access…")
    const { bot, show } = h.props
    const labels = new Map<string, string>([
      ["agents", "All agents"],
      ["bots", "All bots"],
      ...h.props.principals.map((p) => [p.id, p.label] as const),
    ])
    const labelOf = (id: string) => labels.get(id) ?? id.replace(/^(bot|agent):/, "")
    const bots = h.props.principals.filter((p) => p.id.startsWith("bot:"))
    const agents = h.props.principals.filter((p) => p.id.startsWith("agent:"))
    const ownAgents = access.custom.filter((id) => id.startsWith("agent:"))

    const checkbox = (label: string, on: boolean, locked: boolean, message: typeof M.Type) =>
      h.input
        .attr("type", "checkbox")
        .class("mt-1 flex-none accent-accent")
        .attr("aria-label", label)
        .checked(on)
        .disabled(locked)
        .on("change", message)

    const toolsOf = (grant: Grant, total: number) => {
      const picked = grant.tools ?? []
      const names = new Map(m.tools?.map((t) => [t.name, t.description]))
      for (const name of picked)
        if (!names.has(name)) names.set(name, "Outside the current catalog")
      const shown = [...names].filter(([name, text]) => matches(`${name} ${text}`, m.filter))
      const save = (tools: Grant["tools"]) =>
        M.Toggled({ grant: { ...grant, tools }, revoke: false })
      return h.div.class("flex min-w-0 flex-col gap-2 py-2 pl-6").children(
        h.label.class("flex items-start gap-2 text-13").children(
          checkbox(
            "All tools, including future ones",
            grant.tools === null,
            saving || !m.tools,
            // Unticked, it keeps every tool there is now: untick the ones to take away.
            save(grant.tools === null ? (m.tools ?? []).map((t) => t.name) : null),
          ),
          "All tools, including future ones",
        ),
        m.toolError
          ? ErrorLine(h, m.toolError)
          : !m.tools
            ? Loading(h, "Loading tools…")
            : grant.tools !== null &&
              h.div.class("flex flex-col gap-2").children(
                total > 8 &&
                  h.input
                    .class(fieldClass("max-w-field"))
                    .attr("placeholder", "Find a tool")
                    .attr("aria-label", "Find a tool")
                    .value(m.filter)
                    .on("input", ({ value }) => M.FilteredTools({ value })),
                !shown.length
                  ? Empty(h, m.filter ? "No matching tools." : "This server lists no tools.")
                  : h.div.class("max-h-pre overflow-y-auto").children(
                      shown.map(([name, text]) =>
                        h.label
                          .key(name)
                          .class("flex cursor-pointer items-start gap-2 py-1 wrap-anywhere")
                          .children(
                            checkbox(
                              name,
                              picked.includes(name),
                              saving,
                              save(
                                picked.includes(name)
                                  ? picked.filter((x) => x !== name)
                                  : [...picked, name],
                              ),
                            ),
                            h.span.children(
                              h.span.class("font-mono text-13 text-strong").children(name),
                              text && h.span.class("block text-12 text-muted").children(text),
                            ),
                          ),
                      ),
                    ),
              ),
      )
    }

    const checklist = (source: string, all: boolean, editable: boolean, kind: Grant["kind"]) => {
      const granted = new Map(
        access.grants
          .filter((g) => g.principal === source && g.kind === kind)
          .map((g) => [g.target, g]),
      )
      const offered =
        kind === "server"
          ? access.servers.map((s) => ({
              id: s.id,
              name: s.name,
              note: s.enabled ? "" : "disabled",
              text: "",
              tools: s.toolCount,
            }))
          : usable(access).map((s) => ({
              id: s.name,
              name: s.name,
              note: "",
              text: s.description,
              tools: 0,
            }))
      // A grant can outlive what it names: it stays listed so it can be taken away.
      for (const id of granted.keys())
        if (!offered.some((o) => o.id === id))
          offered.push({ id, name: id, note: "gone", text: "", tools: 0 })
      const rows = offered.filter((o) => matches(`${o.id} ${o.name} ${o.text}`, m.query))
      const has = (id: string) => all || granted.has(id)
      const title = kind === "server" ? "Servers" : "Skills"
      // All and None act on the rows in view, so a search narrows them too.
      const missing = rows.filter((o) => !granted.has(o.id) && o.note !== "gone")
      const held = rows.flatMap((o) => granted.get(o.id) ?? [])
      return h.section.class("flex min-w-0 flex-col gap-1").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.h4
            .class("mr-auto text-11 font-medium tracking-wide text-muted uppercase")
            .children(title),
          h.span
            .class("text-12 text-muted tabular-nums")
            .children(`${offered.filter((o) => has(o.id)).length} of ${offered.length}`),
          editable &&
            offered.length > 1 && [
              Button(h, { kind: "link", label: "All", ariaLabel: `Give every ${kind}` })
                .disabled(saving || !missing.length)
                .on(
                  "click",
                  M.ToggledMany({
                    grants: missing.map((o) => ({
                      principal: source,
                      kind,
                      target: o.id,
                      tools: null,
                    })),
                    revoke: false,
                  }),
                ),
              Button(h, { kind: "link", label: "None", ariaLabel: `Take every ${kind} away` })
                .disabled(saving || !held.length)
                .on("click", M.ToggledMany({ grants: held, revoke: true })),
            ],
        ),
        kind === "skill" && access.skillError
          ? ErrorLine(h, access.skillError)
          : !rows.length
            ? Empty(
                h,
                m.query
                  ? `No matching ${kind}s.`
                  : kind === "server"
                    ? "No servers yet. Add one under Servers."
                    : "No skills yet. Add a skill folder under Skills.",
              )
            : h.ul.class("divide-y divide-line").children(
                rows.map((o) => {
                  const grant = granted.get(o.id)
                  const fresh: Grant = { principal: source, kind, target: o.id, tools: null }
                  return h.li
                    .key(o.id)
                    .class("py-1 text-13")
                    .children(
                      h.div.class("flex min-w-0 items-start gap-2").children(
                        h.label
                          .class(
                            "flex min-w-0 flex-1 items-start gap-2 wrap-anywhere",
                            editable && "cursor-pointer",
                          )
                          .children(
                            checkbox(
                              `${o.name}${kind === "skill" ? " skill" : ""}`,
                              has(o.id),
                              !editable || saving,
                              M.Toggled({ grant: grant ?? fresh, revoke: !!grant }),
                            ),
                            h.span
                              .class("min-w-0")
                              .children(
                                h.span.class("text-strong").children(o.name),
                                o.note &&
                                  h.span.class("text-12 text-muted").children(` (${o.note})`),
                                o.text &&
                                  h.span
                                    .class("truncate-1 block text-12 text-muted")
                                    .children(o.text),
                              ),
                          ),
                        kind === "server" &&
                          has(o.id) &&
                          (editable && grant
                            ? Button(h, {
                                kind: "link",
                                label:
                                  grant.tools === null
                                    ? "All tools"
                                    : `${grant.tools.length} of ${Math.max(o.tools, grant.tools.length)} tools`,
                                ariaLabel: `Choose tools for ${o.id}`,
                              })
                                .attr("aria-expanded", String(m.open === o.id))
                                .disabled(saving)
                                .on("click", M.OpenedTools({ id: o.id }))
                            : h.span
                                .class("flex-none text-12 text-muted")
                                .children(
                                  !grant || grant.tools === null
                                    ? "All tools"
                                    : plural(grant.tools.length, "tool"),
                                )),
                      ),
                      editable && grant && m.open === o.id && toolsOf(grant, o.tools),
                    )
                }),
              ),
      )
    }

    const lists = (source: string, all: boolean, editable: boolean) => [
      editable &&
        access.servers.length + usable(access).length > 8 &&
        h.input
          .class(fieldClass("max-w-field"))
          .attr("aria-label", "Find a server or skill")
          .attr("placeholder", show === "all" ? "Find a server or skill" : `Find a ${show}`)
          .value(m.query)
          .on("input", ({ value }) => M.Searched({ value })),
      show !== "skill" && checklist(source, all, editable, "server"),
      show !== "server" && checklist(source, all, editable, "skill"),
    ]

    const detail = (id: string) => {
      const at = resolve(access, id)
      const name = labelOf(id)
      const group = everyone[at.shared]
      // A list starts from everything there is, which takes knowing the skills.
      const unread = access.skillError
        ? M.Failed({
            reason: `Throne could not read the skills (${access.skillError}), so a list would start without them. Try again once they load.`,
          })
        : null
      const live = at.grants.some((g) =>
        g.kind === "server"
          ? access.servers.some((s) => s.id === g.target && s.enabled)
          : usable(access).some((s) => s.name === g.target),
      )
      if (id === at.shared) {
        const followers = (at.shared === "bots" ? bots : agents).filter(
          (p) => !access.custom.includes(p.id),
        )
        return [
          Segmented(h, {
            label: `What ${group} get`,
            items: [
              {
                label: "Everything",
                on: at.everything,
                message: M.PickedDefault({ shared: at.shared, everything: true, grants: [] }),
              },
              {
                label: "Only these",
                on: !at.everything,
                message:
                  (!live && unread) ||
                  M.PickedDefault({
                    shared: at.shared,
                    everything: false,
                    grants: live ? [] : everything(access, at.shared),
                  }),
              },
            ],
          }),
          h.p
            .class("text-12 text-muted wrap-anywhere")
            .children(
              at.everything
                ? `Every server, tool and skill, including ones added later. `
                : `Only what is ticked below. `,
              followers.length
                ? `${plural(followers.length, at.shared === "bots" ? "bot" : "agent")} ${followers.length === 1 ? "follows" : "follow"} this: ${followers.map((p) => labelOf(p.id)).join(", ")}.`
                : `Nothing follows this right now.`,
            ),
          ...lists(at.shared, at.everything, !at.everything),
        ]
      }
      return [
        Segmented(h, {
          label: `Access for ${name}`,
          items: [
            {
              label: `Same as ${group}`,
              on: !at.own,
              message: at.own ? M.AskedReset({ confirming: true }) : M.Picked({ principal: id }),
            },
            {
              label: "Its own",
              on: at.own,
              message: at.own
                ? M.Picked({ principal: id })
                : (at.everything && unread) ||
                  M.PickedMode({
                    principal: id,
                    mode: "custom",
                    grants: (at.everything ? everything(access, id) : at.grants).map((g) => ({
                      ...g,
                      principal: id,
                    })),
                  }),
            },
          ],
        }),
        m.confirming &&
          Confirm(h, {
            question: `Drop what is ticked for ${name} and follow ${group}?`,
            yes: "Follow",
            no: "Cancel",
            confirm: M.PickedMode({ principal: id, mode: "default", grants: [] }),
            cancel: M.AskedReset({ confirming: false }),
          }),
        h.p
          .class("text-12 text-muted wrap-anywhere")
          .children(
            at.own
              ? "Only what is ticked below. A tick saves at once."
              : at.everything
                ? `Follows ${group}: every server, tool and skill. Pick “Its own” to take some away.`
                : `Follows ${group}: ${summary(access, id).toLowerCase()}. Pick “Its own” to change it for ${name} alone.`,
          ),
        ...lists(at.source, at.everything, at.own),
      ]
    }

    if (bot !== null)
      return h.div
        .class("flex min-w-0 flex-col gap-3")
        .children(m.error && ErrorLine(h, m.error), detail(principal))

    const pick = (id: string) => {
      const at = resolve(access, id)
      const what = id === at.shared || at.own ? summary(access, id) : "default"
      return h.li.key(id).children(
        h.button
          .class(
            "flex w-full min-w-0 items-center gap-2 rounded-control px-2 py-1 text-left text-13 cursor-pointer",
            id === principal ? "bg-here text-strong" : "text-ink hover:text-strong",
          )
          .attr("type", "button")
          .attr("aria-current", id === principal ? "true" : undefined)
          .attr("aria-label", `${labelOf(id)}, ${what}`)
          .on("click", M.Picked({ principal: id }))
          .children(
            h.span.class("truncate-1 mr-auto").children(labelOf(id)),
            h.span.class("flex-none text-12 text-muted").children(what),
          ),
      )
    }
    const heading = (text: string) =>
      h.li
        .key(`group ${text}`)
        .class("px-2 pt-3 pb-1 text-11 font-medium tracking-wide text-muted uppercase")
        .children(text)
    const others = agents.filter((p) => !ownAgents.includes(p.id) && p.id !== principal)
    return h.div.class("flex min-w-0 flex-col gap-3").children(
      m.error && ErrorLine(h, m.error),
      h.div.class("ga-split flex min-w-0 gap-4").children(
        h.ul
          .class("ga-list min-w-0 flex-col gap-1")
          .attr("aria-label", "Who")
          .attr("data-detail", principal ? "" : undefined)
          .children(
            heading("Defaults"),
            pick("agents"),
            pick("bots"),
            !!bots.length && heading("Bots"),
            bots.map((p) => pick(p.id)),
            (!!agents.length || !!ownAgents.length) && heading("Agents"),
            [
              ...new Set([...ownAgents, ...(principal.startsWith("agent:") ? [principal] : [])]),
            ].map(pick),
            !!others.length &&
              h.li.key("agent picker").children(
                h.select
                  .class(fieldClass("w-full"))
                  .attr("aria-label", "Choose an agent")
                  .value("")
                  .on("change", ({ value }) => M.Picked({ principal: value }))
                  .children(
                    h.option.attr("value", "").children("Choose an agent…"),
                    others.map((p) => h.option.key(p.id).attr("value", p.id).children(p.label)),
                  ),
              ),
          ),
        principal
          ? h.div
              .class("flex min-w-0 flex-1 flex-col gap-3")
              .attr("role", "region")
              .attr("aria-label", `Access for ${labelOf(principal)}`)
              .children(
                h.div
                  .class("ga-back")
                  .children(
                    Button(h, { kind: "quiet", icon: "left", label: "Everyone" }).on(
                      "click",
                      M.Picked({ principal: "" }),
                    ),
                  ),
                h.h3.class("text-16 font-medium text-strong").children(labelOf(principal)),
                detail(principal),
              )
          : h.div
              .class("ga-none min-w-0 flex-1")
              .children(Empty(h, "Choose who to set access for.")),
      ),
    )
  },
})
