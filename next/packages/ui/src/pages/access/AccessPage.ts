import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { absent, request } from "../../api.ts"
import {
  type Agent,
  AgentMode,
  cellKey,
  cellOf,
  checkUpstream,
  draftOfGrant,
  emptyUpstream,
  GrantDraft,
  grantedTools,
  grantOf,
  Matrix,
  pinnedTools,
  reachOf,
  requestOfGrant,
  SkillAccess,
  skillAllowed,
  skillsText,
  type Upstream,
  type UpstreamDraft,
  UpstreamSpec,
  upstreamAttention,
  withAccess,
  withAgent,
  withDefaultPins,
  withGrant,
  withPin,
  withSkill,
  withSkillMode,
  withTool,
} from "../../domain/gate.ts"
import { AppRoute, botFaceRoute } from "../../routes.ts"

const UpstreamText = Schema.Literals(["name", "command", "args", "url"])
const SkillMode = Schema.Literals(["all", "named", "none"])

export const AccessPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededLoadMatrix: { matrix: Matrix },
  FailedLoadMatrix: { reason: Schema.String, absent: Schema.Boolean },
  ClickedCell: { agent: Schema.String, upstream: Schema.NullOr(Schema.String) },
  ClickedClosePanel: {},
  UpdatedFilter: { value: Schema.String },
  PickedAccess: { mode: Schema.Literals(["all", "tools", "none"]) },
  ToggledTool: { tool: Schema.String, checked: Schema.Boolean },
  ToggledPin: { tool: Schema.String, checked: Schema.Boolean },
  ClickedDefaultPins: {},
  PickedSkills: { mode: SkillMode },
  ToggledSkill: { name: Schema.String, checked: Schema.Boolean },
  PickedOwnSkills: { mode: SkillMode },
  ToggledOwnSkill: { name: Schema.String, checked: Schema.Boolean },
  PickedMode: { mode: AgentMode },
  SucceededSave: { key: Schema.String },
  FailedSave: { key: Schema.String, reason: Schema.String },
  ClickedAddUpstream: {},
  ClickedCancelUpstream: {},
  UpdatedUpstreamText: { field: UpstreamText, value: Schema.String },
  PickedUpstreamKind: { kind: Schema.Literals(["stdio", "http"]) },
  ClickedAddPair: {},
  ClickedRemovePair: { index: Schema.Number },
  UpdatedPairName: { index: Schema.Number, value: Schema.String },
  UpdatedPairValue: { index: Schema.Number, value: Schema.String },
  SubmittedUpstream: {},
  SucceededAddUpstream: { name: Schema.String },
  FailedAddUpstream: { reason: Schema.String },
  ClickedRestart: { name: Schema.String },
  ClickedDeleteUpstream: { name: Schema.String },
  ClickedKeepUpstream: {},
  ClickedConfirmDeleteUpstream: { name: Schema.String },
  CompletedChangeUpstream: { reason: Schema.NullOr(Schema.String) },
})

const decodeMatrix = Schema.decodeUnknownSync(Matrix)

/** Reads everything the matrix shows, in one request. A lasso with no gate answers 404. */
export const LoadMatrix = Command.make("access/LoadMatrix", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/gate/matrix")
    if (!answer.ok) {
      return AccessPageMessage.FailedLoadMatrix({ reason: answer.reason, absent: absent(answer) })
    }
    try {
      return AccessPageMessage.SucceededLoadMatrix({ matrix: decodeMatrix(answer.body) })
    } catch {
      return AccessPageMessage.FailedLoadMatrix({
        reason: "gate's answer made no sense",
        absent: false,
      })
    }
  }),
)

/**
 * Makes one grant what the draft says: gate replaces a grant whole, and a
 * draft that grants nothing deletes it. A live session's tool list follows
 * with no restart.
 */
export const SaveGrant = Command.make(
  "access/SaveGrant",
  { args: { agent: Schema.String, upstream: Schema.String, grant: Schema.NullOr(GrantDraft) } },
  ({ agent, upstream, grant }) =>
    Effect.promise(async () => {
      const key = cellKey(agent, upstream)
      const wanted = requestOfGrant(agent, upstream, grant)
      const answer = await request(wanted.method, wanted.path, wanted.body)
      return answer.ok
        ? AccessPageMessage.SucceededSave({ key })
        : AccessPageMessage.FailedSave({ key, reason: answer.reason })
    }),
)

/** Changes an agent's own settings: its mode, or which of gate's skills it may load. */
export const SaveAgent = Command.make(
  "access/SaveAgent",
  {
    args: {
      agent: Schema.String,
      mode: Schema.NullOr(AgentMode),
      skills: Schema.NullOr(SkillAccess),
    },
  },
  ({ agent, mode, skills }) =>
    Effect.promise(async () => {
      const key = cellKey(agent, null)
      const answer = await request("PATCH", `/api/gate/agents/${encodeURIComponent(agent)}`, {
        ...(mode === null ? {} : { mode }),
        ...(skills === null ? {} : { skills }),
      })
      return answer.ok
        ? AccessPageMessage.SucceededSave({ key })
        : AccessPageMessage.FailedSave({ key, reason: answer.reason })
    }),
)

export const AddUpstream = Command.make(
  "access/AddUpstream",
  { args: { name: Schema.String, spec: UpstreamSpec } },
  (upstream) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/gate/upstreams", upstream)
      return answer.ok
        ? AccessPageMessage.SucceededAddUpstream({ name: upstream.name })
        : AccessPageMessage.FailedAddUpstream({ reason: answer.reason })
    }),
)

/** Has gate connect to an upstream now, or again. */
export const RestartUpstream = Command.make(
  "access/RestartUpstream",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request(
        "POST",
        `/api/gate/upstreams/${encodeURIComponent(name)}/restart`,
      )
      return AccessPageMessage.CompletedChangeUpstream({ reason: answer.ok ? null : answer.reason })
    }),
)

export const DeleteUpstream = Command.make(
  "access/DeleteUpstream",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/gate/upstreams/${encodeURIComponent(name)}`)
      return AccessPageMessage.CompletedChangeUpstream({ reason: answer.ok ? null : answer.reason })
    }),
)

/** How often the matrix is read again: an upstream's status is gate's to say. */
export const matrixEvery = "10 seconds"

const Saving = Schema.Struct({
  state: Schema.Literals(["saving", "saved", "refused"]),
  reason: Schema.NullOr(Schema.String),
})

const AccessPageModel = Schema.Struct({
  /** Null until gate has answered. */
  matrix: Schema.NullOr(Matrix),
  /** Whether lasso has no gate at all. */
  absent: Schema.Boolean,
  /** Why the last change to a server was refused. */
  error: Schema.NullOr(Schema.String),
  /** Why the matrix could not be read, until it can be again. */
  unread: Schema.NullOr(Schema.String),
  /** The cell whose panel is open; a null upstream is gate's own column. */
  open: Schema.NullOr(
    Schema.Struct({ agent: Schema.String, upstream: Schema.NullOr(Schema.String) }),
  ),
  filter: Schema.String,
  /** How each cell's last change went, by cell. */
  saving: Schema.Record(Schema.String, Saving),
  /** The matrix as it was before the changes still on their way, to go back to on a refusal. */
  before: Schema.NullOr(Matrix),
  adding: Schema.Boolean,
  name: Schema.String,
  kind: Schema.Literals(["stdio", "http"]),
  command: Schema.String,
  args: Schema.String,
  url: Schema.String,
  pairs: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  wrong: Schema.NullOr(Schema.Struct({ field: Schema.String, reason: Schema.String })),
  submitting: Schema.Boolean,
  /** The upstream whose deleting waits for a second press. */
  deleting: Schema.NullOr(Schema.String),
})
type AccessPageModel = typeof AccessPageModel.Type

const inFlight = (model: AccessPageModel): boolean =>
  Object.values(model.saving).some((one) => one.state === "saving")

const upstreamDraft = (model: AccessPageModel): UpstreamDraft => ({
  name: model.name,
  kind: model.kind,
  command: model.command,
  args: model.args,
  url: model.url,
  pairs: model.pairs,
})

const namesOf = (named: ReadonlyArray<{ readonly name: string }>): ReadonlyArray<string> =>
  named.map((one) => one.name)

/** What a change to the matrix does to the page before gate has answered. */
const changed = (model: AccessPageModel, matrix: Matrix, key: string) => ({
  matrix,
  // The first change on its way remembers what gate last agreed to.
  before: model.before ?? model.matrix,
  saving: { ...model.saving, [key]: { state: "saving" as const, reason: null } },
})

/**
 * A change to the open cell's grant: the page as it shows it at once, and
 * what gate is asked. Null when no cell with an upstream is open.
 */
const grantStep = (
  model: AccessPageModel,
  change: (draft: GrantDraft, upstream: Upstream) => GrantDraft | null,
) => {
  const matrix = model.matrix
  const open = model.open
  const upstream = matrix?.upstreams.find((one) => one.name === open?.upstream)
  if (!matrix || !open || !upstream) return null
  const next = change(draftOfGrant(grantOf(matrix, open.agent, upstream.name)), upstream)
  return {
    fields: changed(
      model,
      withGrant(matrix, open.agent, upstream.name, next),
      cellKey(open.agent, upstream.name),
    ),
    save: { agent: open.agent, upstream: upstream.name, grant: next },
  }
}

/** A change to the open agent's own settings, likewise. */
const agentStep = (
  model: AccessPageModel,
  change: (
    agent: Agent,
    skills: ReadonlyArray<string>,
  ) => { readonly skills?: SkillAccess; readonly mode?: AgentMode },
) => {
  const matrix = model.matrix
  const agent = matrix?.agents.find((one) => one.name === model.open?.agent)
  if (!matrix || !agent) return null
  const next = change(agent, namesOf(matrix.skills))
  return {
    fields: changed(model, withAgent(matrix, agent.name, next), cellKey(agent.name, null)),
    save: { agent: agent.name, mode: next.mode ?? null, skills: next.skills ?? null },
  }
}

/**
 * Which bot sees which MCP server: one row per gate agent, one column per
 * upstream, and in each cell all, some or none of its tools. A cell opens a
 * panel, every change there is sent at once, and a change gate refuses is
 * put back and said in gate's own words.
 */
export const AccessPage = Html.component({
  name: "AccessPage",
  model: AccessPageModel,
  message: AccessPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      matrix: null,
      absent: false,
      error: null,
      unread: null,
      open: null,
      filter: "",
      saving: {},
      before: null,
      adding: false,
      ...emptyUpstream,
      wrong: null,
      submitting: false,
      deleting: null,
    }).run(LoadMatrix.make()),
  update: {
    Ticked: ($) => ($.model.absent ? $.model : $.run(LoadMatrix.make())),
    // A reading that crossed a change on its way would undo what the person just did.
    SucceededLoadMatrix: ($, { matrix }) =>
      inFlight($.model) ? $.model : $.evolve({ matrix, absent: false, unread: null }),
    FailedLoadMatrix: ($, { reason, absent: gone }) =>
      gone ? $.evolve({ absent: true, matrix: null, unread: null }) : $.evolve({ unread: reason }),
    ClickedCell: ($, { agent, upstream }) =>
      $.evolve({
        open: (open) =>
          open?.agent === agent && open.upstream === upstream ? null : { agent, upstream },
        filter: "",
      }),
    ClickedClosePanel: ($) => $.evolve({ open: null }),
    UpdatedFilter: ($, { value }) => $.evolve({ filter: value }),
    PickedAccess: ($, { mode }) => {
      const step = grantStep($.model, (draft, upstream) => withAccess(draft, upstream, mode))
      return step === null ? $.model : $.evolve(step.fields).run(SaveGrant.make(step.save))
    },
    ToggledTool: ($, { tool, checked }) => {
      const step = grantStep($.model, (draft, upstream) => withTool(draft, upstream, tool, checked))
      return step === null ? $.model : $.evolve(step.fields).run(SaveGrant.make(step.save))
    },
    ToggledPin: ($, { tool, checked }) => {
      const step = grantStep($.model, (draft, upstream) => withPin(draft, upstream, tool, checked))
      return step === null ? $.model : $.evolve(step.fields).run(SaveGrant.make(step.save))
    },
    ClickedDefaultPins: ($) => {
      const step = grantStep($.model, (draft) => withDefaultPins(draft))
      return step === null ? $.model : $.evolve(step.fields).run(SaveGrant.make(step.save))
    },
    PickedSkills: ($, { mode }) => {
      const step = grantStep($.model, (draft, upstream) => ({
        ...draft,
        skills: withSkillMode(draft.skills, namesOf(upstream.skills), mode),
      }))
      return step === null ? $.model : $.evolve(step.fields).run(SaveGrant.make(step.save))
    },
    ToggledSkill: ($, { name, checked }) => {
      const step = grantStep($.model, (draft, upstream) => ({
        ...draft,
        skills: withSkill(draft.skills, namesOf(upstream.skills), name, checked),
      }))
      return step === null ? $.model : $.evolve(step.fields).run(SaveGrant.make(step.save))
    },
    PickedOwnSkills: ($, { mode }) => {
      const step = agentStep($.model, (agent, all) => ({
        skills: withSkillMode(agent.skills, all, mode),
      }))
      return step === null ? $.model : $.evolve(step.fields).run(SaveAgent.make(step.save))
    },
    ToggledOwnSkill: ($, { name, checked }) => {
      const step = agentStep($.model, (agent, all) => ({
        skills: withSkill(agent.skills, all, name, checked),
      }))
      return step === null ? $.model : $.evolve(step.fields).run(SaveAgent.make(step.save))
    },
    PickedMode: ($, { mode }) => {
      const step = agentStep($.model, () => ({ mode }))
      return step === null ? $.model : $.evolve(step.fields).run(SaveAgent.make(step.save))
    },
    SucceededSave: ($, { key }) => {
      const saving = { ...$.model.saving, [key]: { state: "saved" as const, reason: null } }
      const settled = !Object.values(saving).some((one) => one.state === "saving")
      // Once nothing is on its way, gate's own word replaces lasso's guess.
      const next = $.evolve({ saving, before: (before) => (settled ? null : before) })
      return settled ? next.run(LoadMatrix.make()) : next
    },
    // Refused: the matrix goes back to what gate last agreed to, and is read again.
    FailedSave: ($, { key, reason }) =>
      $.evolve({
        matrix: (matrix) => $.model.before ?? matrix,
        before: null,
        saving: (saving) =>
          Object.fromEntries([
            ...Object.entries(saving).filter(([, one]) => one.state !== "saving"),
            [key, { state: "refused" as const, reason }],
          ]),
      }).run(LoadMatrix.make()),
    ClickedAddUpstream: ($) => $.evolve({ adding: true, wrong: null }),
    ClickedCancelUpstream: ($) => $.evolve({ adding: false, wrong: null }),
    UpdatedUpstreamText: ($, { field, value }) =>
      $.set({
        ...$.model,
        [field]: value,
        wrong: $.model.wrong?.field === field ? null : $.model.wrong,
      }),
    PickedUpstreamKind: ($, { kind }) => $.evolve({ kind, wrong: null }),
    ClickedAddPair: ($) => $.evolve({ pairs: (pairs) => [...pairs, { name: "", value: "" }] }),
    ClickedRemovePair: ($, { index }) =>
      $.evolve({ pairs: (pairs) => pairs.filter((_, at) => at !== index) }),
    UpdatedPairName: ($, { index, value }) =>
      $.evolve({
        pairs: (pairs) => pairs.map((pair, at) => (at === index ? { ...pair, name: value } : pair)),
      }),
    UpdatedPairValue: ($, { index, value }) =>
      $.evolve({
        pairs: (pairs) => pairs.map((pair, at) => (at === index ? { ...pair, value } : pair)),
      }),
    SubmittedUpstream: ($) => {
      if ($.model.submitting) return $.model
      const checked = checkUpstream(upstreamDraft($.model))
      return checked.ok
        ? $.evolve({ submitting: true, wrong: null }).run(AddUpstream.make(checked.upstream))
        : $.evolve({ wrong: { field: checked.field, reason: checked.reason } })
    },
    SucceededAddUpstream: ($) =>
      $.evolve({ submitting: false, adding: false, ...emptyUpstream }).run(LoadMatrix.make()),
    FailedAddUpstream: ($, { reason }) =>
      $.evolve({ submitting: false, wrong: { field: "", reason } }),
    ClickedRestart: ($, { name }) => $.evolve({ error: null }).run(RestartUpstream.make({ name })),
    ClickedDeleteUpstream: ($, { name }) => $.evolve({ deleting: name }),
    ClickedKeepUpstream: ($) => $.evolve({ deleting: null }),
    ClickedConfirmDeleteUpstream: ($, { name }) =>
      $.evolve({
        deleting: null,
        error: null,
        open: (open) => (open?.upstream === name ? null : open),
      }).run(DeleteUpstream.make({ name })),
    CompletedChangeUpstream: ($, { reason }) => $.evolve({ error: reason }).run(LoadMatrix.make()),
  },
  subscriptions: ({ model }) => [
    !model.absent &&
      Subscription.make("refresh", matrixEvery, (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AccessPageMessage.Ticked()),
        ),
      ),
  ],
  view: (h, model) => {
    const matrix = model.matrix
    if (model.absent) {
      return h.div
        .class("page")
        .children(
          h.header.class("page-head").children(h.h2.class("page-title").children("Access")),
          h.p.class("page-note").children("Gate is not configured on this lasso."),
        )
    }
    if (matrix === null) {
      return h.div
        .class("page")
        .children(
          h.header.class("page-head").children(h.h2.class("page-title").children("Access")),
          model.unread !== null
            ? h.p.class("now-error").attr("role", "alert").children(model.unread)
            : h.p.class("page-note").children("Reading gate…"),
        )
    }
    const open = model.open
    const openAgent = matrix.agents.find((agent) => agent.name === open?.agent)
    const openUpstream = matrix.upstreams.find((upstream) => upstream.name === open?.upstream)

    const status = (key: string) => {
      const saving = model.saving[key]
      return (
        saving !== undefined &&
        h.span
          .class(saving.state === "refused" ? "cell-status cell-refused" : "cell-status")
          .attr("role", saving.state === "refused" ? "alert" : "status")
          .children(
            saving.state === "saving"
              ? "saving…"
              : saving.state === "saved"
                ? "saved"
                : `refused: ${saving.reason ?? ""}`,
          )
      )
    }

    const skillPicker = (
      label: string,
      access: SkillAccess,
      skills: ReadonlyArray<{ readonly name: string; readonly description?: string }>,
      onMode: (mode: typeof SkillMode.Type) => typeof AccessPageMessage.Type,
      onToggle: (name: string, checked: boolean) => typeof AccessPageMessage.Type,
    ) =>
      h.fieldset.class("field grant-group").children(
        h.legend.class("field-label").children(label),
        skills.length === 0
          ? h.p.class("field-hint").children("It has none.")
          : [
              h.div
                .class("launch-checkout grant-modes")
                .attr("role", "radiogroup")
                .attr("aria-label", label)
                .children(
                  (["all", "named", "none"] as const).map((mode) =>
                    h.button
                      .key(mode)
                      .class("launch-choice")
                      .attr("type", "button")
                      .attr("role", "radio")
                      .attr(
                        "aria-checked",
                        (access.mode === "named" && access.names.length === 0
                          ? "none"
                          : access.mode) === mode
                          ? "true"
                          : "false",
                      )
                      .on("click", onMode(mode))
                      .children(mode === "all" ? "All" : mode === "named" ? "Named" : "None"),
                  ),
                ),
              h.ul.class("grant-list").children(
                skills.map((skill) =>
                  h.li
                    .key(skill.name)
                    .class("grant-row")
                    .children(
                      h.label.class("field-check grant-tool").children(
                        h.input
                          .attr("type", "checkbox")
                          .attr("aria-label", skill.name)
                          .checked(skillAllowed(access, skill.name))
                          .on("change", ({ checked }) => onToggle(skill.name, checked)),
                        h.span.class("grant-name").children(skill.name),
                        skill.description !== undefined &&
                          skill.description !== "" &&
                          h.span.class("grant-about").children(skill.description),
                      ),
                    ),
                ),
              ),
            ],
      )

    const grantPanel = (agent: Agent, upstream: Upstream) => {
      const draft = draftOfGrant(grantOf(matrix, agent.name, upstream.name))
      const granted = grantedTools(draft, upstream)
      const pinned = pinnedTools(draft, upstream)
      const mode =
        grantOf(matrix, agent.name, upstream.name) === undefined ? "none" : draft.access.mode
      const filter = model.filter.trim().toLowerCase()
      const tools = upstream.tools.filter(
        (tool) =>
          filter === "" ||
          tool.name.toLowerCase().includes(filter) ||
          (tool.description ?? "").toLowerCase().includes(filter),
      )
      return h.section
        .class("panel grant")
        .attr("aria-label", `${agent.name} on ${upstream.name}`)
        .children(
          h.header
            .class("grant-head")
            .children(
              h.h3.class("panel-title").children(`${agent.name} on ${upstream.name}`),
              status(cellKey(agent.name, upstream.name)),
              h.button
                .class("action action-quiet")
                .on("click", AccessPageMessage.ClickedClosePanel())
                .children("Close"),
            ),
          h.fieldset.class("field grant-group").children(
            h.legend.class("field-label").children("Tools"),
            h.div
              .class("launch-checkout grant-modes")
              .attr("role", "radiogroup")
              .attr("aria-label", "Tools")
              .children(
                (
                  [
                    ["all", "All"],
                    ["tools", "Named"],
                    ["none", "None"],
                  ] as const
                ).map(([value, label]) =>
                  h.button
                    .key(value)
                    .class("launch-choice")
                    .attr("type", "button")
                    .attr("role", "radio")
                    .attr("aria-checked", mode === value ? "true" : "false")
                    .on("click", AccessPageMessage.PickedAccess({ mode: value }))
                    .children(label),
                ),
              ),
            upstream.tools.length === 0
              ? h.p
                  .class("field-hint")
                  .children(
                    "It has reported no tools yet. All still grants whatever it comes to have.",
                  )
              : [
                  upstream.tools.length > 6 &&
                    h.input
                      .class("field-input grant-filter")
                      .attr("type", "search")
                      .attr("aria-label", `Search ${upstream.name}'s tools`)
                      .attr("placeholder", `Search ${upstream.tools.length} tools`)
                      .value(model.filter)
                      .on("input", ({ value }) => AccessPageMessage.UpdatedFilter({ value })),
                  h.ul
                    .class("grant-list")
                    .attr("aria-label", "Tools")
                    .children(
                      tools.length === 0
                        ? h.li.class("field-hint").children("No tool matches.")
                        : tools.map((tool) =>
                            h.li
                              .key(tool.name)
                              .class("grant-row")
                              .children(
                                h.label.class("field-check grant-tool").children(
                                  h.input
                                    .attr("type", "checkbox")
                                    .attr("aria-label", tool.name)
                                    .checked(granted.includes(tool.name))
                                    .on("change", ({ checked }) =>
                                      AccessPageMessage.ToggledTool({ tool: tool.name, checked }),
                                    ),
                                  h.span.class("grant-name").children(tool.name),
                                  tool.description !== undefined &&
                                    tool.description !== "" &&
                                    h.span.class("grant-about").children(tool.description),
                                ),
                                h.label.class("field-check grant-pin").children(
                                  h.input
                                    .attr("type", "checkbox")
                                    .attr("aria-label", `Always load ${tool.name}`)
                                    .checked(pinned.includes(tool.name))
                                    .disabled(!granted.includes(tool.name))
                                    .on("change", ({ checked }) =>
                                      AccessPageMessage.ToggledPin({ tool: tool.name, checked }),
                                    ),
                                  "always loaded",
                                ),
                              ),
                          ),
                    ),
                  h.p
                    .class("field-hint")
                    .children(
                      "A tool that is always loaded is in the bot's list from the start; any other is found by its tool search. ",
                      draft.pinned === undefined
                        ? "These are the server's own choices until you change one."
                        : h.button
                            .class("ask-undo")
                            .attr("type", "button")
                            .on("click", AccessPageMessage.ClickedDefaultPins())
                            .children("Use the server's own choices"),
                    ),
                ],
          ),
          skillPicker(
            `${upstream.name}'s skills`,
            draft.skills,
            upstream.skills,
            (picked) => AccessPageMessage.PickedSkills({ mode: picked }),
            (name, checked) => AccessPageMessage.ToggledSkill({ name, checked }),
          ),
        )
    }

    const ownPanel = (agent: Agent) =>
      h.section
        .class("panel grant")
        .attr("aria-label", `${agent.name} and gate's own`)
        .children(
          h.header
            .class("grant-head")
            .children(
              h.h3.class("panel-title").children(`${agent.name} and gate's own`),
              status(cellKey(agent.name, null)),
              h.button
                .class("action action-quiet")
                .on("click", AccessPageMessage.ClickedClosePanel())
                .children("Close"),
            ),
          h.fieldset.class("field grant-group").children(
            h.legend.class("field-label").children("How it is given its tools"),
            h.div
              .class("launch-checkout grant-modes")
              .attr("role", "radiogroup")
              .attr("aria-label", "How it is given its tools")
              .children(
                (
                  [
                    ["tools", "Tools"],
                    ["code", "Code"],
                  ] as const
                ).map(([value, label]) =>
                  h.button
                    .key(value)
                    .class("launch-choice")
                    .attr("type", "button")
                    .attr("role", "radio")
                    .attr("aria-checked", agent.mode === value ? "true" : "false")
                    .on("click", AccessPageMessage.PickedMode({ mode: value }))
                    .children(label),
                ),
              ),
            h.p
              .class("field-hint")
              .children(
                agent.mode === "code"
                  ? "It is listed two tools, search and execute, and reaches what it is granted from code gate runs in a sandbox."
                  : "It is listed every tool it is granted.",
              ),
          ),
          skillPicker(
            "Gate's own skills",
            agent.skills,
            matrix.skills,
            (picked) => AccessPageMessage.PickedOwnSkills({ mode: picked }),
            (name, checked) => AccessPageMessage.ToggledOwnSkill({ name, checked }),
          ),
        )

    const pairWord = model.kind === "stdio" ? "variable" : "header"
    const upstreamText = (
      field: typeof UpstreamText.Type,
      label: string,
      placeholder: string,
      hint?: string,
    ) =>
      h.div.class("field").children(
        h.label.class("field-label").attr("for", h.id(field)).children(label),
        h.input
          .class("field-input field-mono")
          .id(h.id(field))
          .attr("name", field)
          .attr("autocomplete", "off")
          .attr("autocapitalize", "none")
          .attr("spellcheck", "false")
          .attr("placeholder", placeholder)
          .attr("aria-invalid", model.wrong?.field === field ? "true" : undefined)
          .value(model[field])
          .on("input", ({ value }) => AccessPageMessage.UpdatedUpstreamText({ field, value })),
        hint !== undefined && h.span.class("field-hint").children(hint),
      )

    return h.div.class("page access").children(
      h.header
        .class("page-head")
        .children(
          h.h2.class("page-title").children("Access"),
          h.span.class("page-aside").children("Changes apply at once, to running bots too."),
        ),
      (model.error ?? model.unread) !== null &&
        h.p
          .class("now-error")
          .attr("role", "alert")
          .children(model.error ?? model.unread ?? ""),
      matrix.agents.length === 0
        ? h.p
            .class("page-note")
            .children(
              "No bot is a gate agent yet. Connect one from its Setup face and it gets a row here.",
            )
        : h.div.class("matrix-scroll").children(
            h.table
              .class("matrix")
              .attr("aria-label", "Bots by servers")
              .children(
                h.thead.children(
                  h.tr.children(
                    h.th.attr("scope", "col").children("Bot"),
                    matrix.upstreams.map((upstream) =>
                      h.th
                        .key(upstream.name)
                        .attr("scope", "col")
                        .attr("data-attention", upstreamAttention(upstream.status))
                        .attr("title", upstream.detail !== "" ? upstream.detail : upstream.status)
                        .children(
                          h.span.class("dot"),
                          h.span.class("matrix-upstream").children(upstream.name),
                        ),
                    ),
                    h.th.attr("scope", "col").children("Gate's own"),
                  ),
                ),
                h.tbody.children(
                  matrix.agents.map((agent) =>
                    h.tr.key(agent.name).children(
                      h.th.attr("scope", "row").children(
                        h.a
                          .class("matrix-agent")
                          .attr("href", AppRoute.print(botFaceRoute(agent.name, "setup")))
                          .children(agent.name),
                        agent.sessions > 0 &&
                          h.span
                            .class("matrix-live")
                            .attr("title", "Sessions connected to gate now")
                            .children(`${agent.sessions} live`),
                      ),
                      matrix.upstreams.map((upstream) => {
                        const cell = cellOf(grantOf(matrix, agent.name, upstream.name), upstream)
                        const key = cellKey(agent.name, upstream.name)
                        return h.td.key(upstream.name).children(
                          h.button
                            .class("cell")
                            .attr("data-kind", cell.kind)
                            .attr(
                              "aria-expanded",
                              open?.agent === agent.name && open.upstream === upstream.name
                                ? "true"
                                : "false",
                            )
                            .attr("aria-label", `${agent.name} on ${upstream.name}: ${cell.text}`)
                            .on(
                              "click",
                              AccessPageMessage.ClickedCell({
                                agent: agent.name,
                                upstream: upstream.name,
                              }),
                            )
                            .children(cell.text),
                          status(key),
                        )
                      }),
                      h.td.children(
                        h.button
                          .class("cell")
                          .attr(
                            "data-kind",
                            skillsText(agent.skills, matrix.skills.length) === "none"
                              ? "none"
                              : "some",
                          )
                          .attr(
                            "aria-expanded",
                            open?.agent === agent.name && open.upstream === null ? "true" : "false",
                          )
                          .attr("aria-label", `${agent.name} and gate's own`)
                          .on(
                            "click",
                            AccessPageMessage.ClickedCell({ agent: agent.name, upstream: null }),
                          )
                          .children(
                            `skills ${skillsText(agent.skills, matrix.skills.length)} · ${agent.mode}`,
                          ),
                        status(cellKey(agent.name, null)),
                      ),
                    ),
                  ),
                ),
              ),
          ),
      open !== null &&
        openAgent !== undefined &&
        (open.upstream === null
          ? ownPanel(openAgent)
          : openUpstream !== undefined && grantPanel(openAgent, openUpstream)),
      h.header
        .class("page-head access-servers")
        .children(
          h.h2
            .class("page-title")
            .children(
              matrix.upstreams.length === 0 ? "Servers" : `Servers · ${matrix.upstreams.length}`,
            ),
          !model.adding &&
            h.button
              .class("action")
              .on("click", AccessPageMessage.ClickedAddUpstream())
              .children("Add a server"),
        ),
      matrix.upstreams.length === 0 &&
        !model.adding &&
        h.p
          .class("page-note")
          .children("No servers yet. A server is an MCP server gate connects to for the bots."),
      matrix.upstreams.length > 0 &&
        h.ul
          .class("list")
          .attr("aria-label", "Servers")
          .children(
            matrix.upstreams.map((upstream) =>
              h.li
                .key(upstream.name)
                .class("list-row")
                .attr("data-attention", upstreamAttention(upstream.status))
                .children(
                  h.div
                    .class("list-open")
                    .children(
                      h.span.class("dot"),
                      h.span.class("list-name").children(upstream.name),
                      h.span
                        .class("list-where")
                        .children(
                          upstream.status === "error" ? "down" : upstream.status,
                          upstream.tools.length > 0 && ` · ${upstream.tools.length} tools`,
                        ),
                      h.span
                        .class("list-text list-mono")
                        .children(
                          upstream.detail !== "" ? upstream.detail : reachOf(upstream.spec),
                        ),
                    ),
                  model.deleting === upstream.name
                    ? [
                        h.span
                          .class("bot-confirm")
                          .children(`Delete ${upstream.name}? Every grant on it goes too.`),
                        h.button
                          .class("action action-danger")
                          .on(
                            "click",
                            AccessPageMessage.ClickedConfirmDeleteUpstream({ name: upstream.name }),
                          )
                          .children("Delete"),
                        h.button
                          .class("action")
                          .on("click", AccessPageMessage.ClickedKeepUpstream())
                          .children("Keep"),
                      ]
                    : [
                        h.button
                          .class("action")
                          .attr("aria-label", `Restart ${upstream.name}`)
                          .on("click", AccessPageMessage.ClickedRestart({ name: upstream.name }))
                          .children(upstream.status === "idle" ? "Connect" : "Restart"),
                        h.button
                          .class("action action-quiet")
                          .attr("aria-label", `Delete ${upstream.name}`)
                          .on(
                            "click",
                            AccessPageMessage.ClickedDeleteUpstream({ name: upstream.name }),
                          )
                          .children("Delete…"),
                      ],
                ),
            ),
          ),
      model.adding &&
        h.section.class("panel").children(
          h.h3.class("panel-title").children("Add a server"),
          h.form
            .class("form")
            .attr("novalidate", "")
            .attr("aria-label", "Add a server")
            .on("submit", AccessPageMessage.SubmittedUpstream(), { preventDefault: true })
            .children(
              upstreamText("name", "Name", "github", "Its tools are named <name>__<tool>."),
              h.div.class("field").children(
                h.span.class("field-label").children("How gate reaches it"),
                h.div
                  .class("launch-checkout grant-modes")
                  .attr("role", "radiogroup")
                  .attr("aria-label", "How gate reaches it")
                  .children(
                    (
                      [
                        ["stdio", "A command"],
                        ["http", "A URL"],
                      ] as const
                    ).map(([value, label]) =>
                      h.button
                        .key(value)
                        .class("launch-choice")
                        .attr("type", "button")
                        .attr("role", "radio")
                        .attr("aria-checked", model.kind === value ? "true" : "false")
                        .on("click", AccessPageMessage.PickedUpstreamKind({ kind: value }))
                        .children(label),
                    ),
                  ),
              ),
              model.kind === "stdio"
                ? [
                    upstreamText("command", "Command", "npx"),
                    h.div.class("field").children(
                      h.label.class("field-label").attr("for", h.id("args")).children("Arguments"),
                      h.textarea
                        .class("field-input field-mono")
                        .id(h.id("args"))
                        .attr("name", "args")
                        .attr("rows", "2")
                        .attr("spellcheck", "false")
                        .attr("placeholder", "One per line")
                        .value(model.args)
                        .on("input", ({ value }) =>
                          AccessPageMessage.UpdatedUpstreamText({ field: "args", value }),
                        ),
                    ),
                  ]
                : h.div
                    .class("field-wide")
                    .children(upstreamText("url", "URL", "https://docs.example.com/mcp")),
              h.fieldset.class("field field-env").children(
                h.legend
                  .class("field-label")
                  .children(model.kind === "stdio" ? "Environment" : "Headers"),
                h.p
                  .class("field-hint")
                  .children(
                    "A value that is a credential must be a reference, such as env:NAME or op://vault/item/field, or ${env:NAME} inside a longer value. Gate reads it when it connects. These values are never shown again.",
                  ),
                model.pairs.map((pair, index) =>
                  h.div.class("env-row").children(
                    h.input
                      .class("field-input field-mono env-name")
                      .attr("aria-label", `Name of ${pairWord} ${index + 1}`)
                      .attr("autocomplete", "off")
                      .attr("autocapitalize", "none")
                      .attr("spellcheck", "false")
                      .attr("placeholder", model.kind === "stdio" ? "NAME" : "Authorization")
                      .value(pair.name)
                      .on("input", ({ value }) =>
                        AccessPageMessage.UpdatedPairName({ index, value }),
                      ),
                    h.input
                      .class("field-input field-mono env-reference")
                      .attr("aria-label", `Value of ${pairWord} ${index + 1}`)
                      .attr("autocomplete", "off")
                      .attr("autocapitalize", "none")
                      .attr("spellcheck", "false")
                      .attr(
                        "placeholder",
                        model.kind === "stdio" ? "env:NAME" : "Bearer ${env:NAME}",
                      )
                      .value(pair.value)
                      .on("input", ({ value }) =>
                        AccessPageMessage.UpdatedPairValue({ index, value }),
                      ),
                    h.button
                      .class("action action-quiet env-remove")
                      .attr("type", "button")
                      .attr("aria-label", `Remove ${pairWord} ${index + 1}`)
                      .on("click", AccessPageMessage.ClickedRemovePair({ index }))
                      .children("Remove"),
                  ),
                ),
                h.button
                  .class("action env-add")
                  .attr("type", "button")
                  .on("click", AccessPageMessage.ClickedAddPair())
                  .children(model.kind === "stdio" ? "Add a variable" : "Add a header"),
              ),
              model.wrong !== null &&
                h.p.class("form-error").attr("role", "alert").children(model.wrong.reason),
              h.div.class("form-actions").children(
                h.button
                  .class("action action-primary")
                  .attr("type", "submit")
                  .disabled(model.submitting)
                  .children(model.submitting ? "Adding…" : "Add server"),
                h.button
                  .class("action")
                  .attr("type", "button")
                  .on("click", AccessPageMessage.ClickedCancelUpstream())
                  .children("Cancel"),
              ),
            ),
        ),
    )
  },
})
