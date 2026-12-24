// Everything that comes in and where it goes: the list, one of them with its
// log, and the form that makes or changes one. Jobs › Webhooks shows them all;
// a bot's settings, what reaches that bot.
import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { ago } from "../domain/time.ts"
import { Problem } from "../jobs/parts.ts"
import { whoWord } from "../log/LogPage.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Icon, type IconName } from "../icons.ts"
import { AppRoute, href, jobRoute, jobsRoute, webhookRoute } from "../routes.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { WebhookLog } from "./WebhookLog.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { SwitchBare } from "../ui/Switch.ts"
import {
  changeRoute,
  closeSource,
  Condition,
  createPush,
  listCoordinators,
  listEvents,
  listWebhooks,
  type Made,
  removeRoute,
  removeSource,
  renameSource,
  rotate,
  type Route,
  Source,
  testPush,
} from "./client.ts"

const From = Schema.Literals(["webhook", "event"])
/** Who may push: "" is throne's jobs alone; else outside services too, proving themselves so. */
const Outside = Schema.Literals(["", "bearer", "standard", "github"])
const DraftCondition = Schema.Struct({
  field: Schema.String,
  op: Condition.fields.op,
  value: Schema.String,
})
const Draft = Schema.Struct({
  name: Schema.String,
  from: From,
  auth: Outside,
  event: Schema.String,
  arguments: Schema.String,
  /** `bot:ops`, `agent:t7`, `duet:Claude`, `project:chan_…`, or "" for the log alone. */
  to: Schema.String,
  /** All must hold. Several values are told apart by ` | `. */
  conditions: Schema.Array(DraftCondition),
  times: Schema.String,
  content: Schema.Literals(["inline", "pointer"]),
  instructions: Schema.String,
})
type Draft = typeof Draft.Type
const Field = Schema.Literals([
  "name",
  "from",
  "auth",
  "event",
  "arguments",
  "to",
  "times",
  "content",
  "instructions",
])
const emptyDraft = (to: string, from: Draft["from"] = "webhook"): Draft => ({
  name: "",
  from,
  auth: "",
  event: "",
  arguments: "",
  to,
  conditions: [],
  times: "",
  content: "inline",
  instructions: "",
})
/** A condition as the form shows it. */
const shownAs = ({ field, op, value }: Condition): typeof DraftCondition.Type => ({
  field,
  op,
  value: value === undefined ? "" : typeof value === "string" ? value : value.join(" | "),
})
/** Where a route goes, as the form has it: a project by its id. */
const aimOf = ({ to, project }: Route): string =>
  project === undefined ? (to ?? "") : `project:${project}`
/** What is there, as the form shows it. */
export const draftOf = (source: Source, route: Route): Draft => ({
  name: source.name,
  from: source.kind === "event" ? "event" : "webhook",
  auth: source.auth ?? "",
  event: source.event?.name ?? "",
  arguments: "",
  to: aimOf(route),
  conditions: route.filter.map(shownAs),
  times: route.digest?.times.join(" ") ?? "",
  content: route.content,
  instructions: route.instructions ?? "",
})
/** A new secret, shown this once. */
const Secret = Schema.Struct({
  source: Schema.String,
  value: Schema.String,
  how: Schema.String,
})

const withSecret = (
  had: ReadonlyArray<typeof Secret.Type>,
  secret: typeof Secret.Type,
): ReadonlyArray<typeof Secret.Type> => [
  ...had.filter((one) => one.source !== secret.source),
  secret,
]

const Goes = Schema.Literals(["all", "bots", "duet", "projects", "jobs"])
type Goes = typeof Goes.Type
/** The claude.ai coordinators a push can go to, each by its `to`. */
const Coordinators = Schema.Struct({
  duet: Schema.Array(Schema.String),
  projects: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  problem: Schema.NullOr(Schema.String),
})

export const WebhooksMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Picked: { source: Schema.NullOr(Schema.String) },
  Searched: { text: Schema.String },
  PickedKind: { kind: Goes },
  Loaded: { sources: Schema.Array(Source) },
  LoadedEvents: { events: Schema.Array(Schema.String) },
  LoadedCoordinators: { coordinators: Coordinators },
  Failed: { reason: Schema.String },
  /** The list could not be read again; what is shown stays. */
  FailedLoad: { reason: Schema.String },
  ClickedNew: { from: From },
  ClickedEdit: { source: Schema.String, route: Schema.String },
  ClosedForm: {},
  Edited: { field: Field, value: Schema.String },
  EditedCondition: {
    at: Schema.Number,
    part: Schema.Literals(["field", "op", "value"]),
    value: Schema.String,
  },
  AddedCondition: {},
  RemovedCondition: { at: Schema.Number },
  Submitted: {},
  /** `at`: the webhook it was. */
  Made: { at: Schema.String, secret: Schema.NullOr(Secret) },
  /** A new secret for one there already: an open form stays as it is. */
  Rotated: { secret: Secret },
  DismissedSecret: { source: Schema.String },
  Copied: { text: Schema.String },
  Toggled: { route: Schema.String, enabled: Schema.Boolean },
  Shadowed: { route: Schema.String, shadow: Schema.Boolean },
  ClickedRotate: { source: Schema.String },
  ClickedTest: { source: Schema.String },
  ClickedRemove: { source: Schema.String },
  ClickedKeep: {},
  ConfirmedRemove: { source: Schema.String },
  ClickedClose: { source: Schema.String },
  Done: {},
})
const M = WebhooksMessage

const targetOf = (to: string) => {
  const [kind, ...rest] = to.split(":")
  return to === "" ? null : { [kind!]: rest.join(":") }
}
/** The form's conditions as a route has them, or what is wrong with one. */
function filterOf(
  draft: Draft,
  was: ReadonlyArray<Condition> = [],
): { filter: ReadonlyArray<Condition> } | { wrong: string } {
  const filter: Array<Condition> = []
  for (const one of draft.conditions) {
    // One left alone goes back as it was: its own text may hold a ` | `.
    const same = was.find((had) => {
      const shown = shownAs(had)
      return shown.field === one.field && shown.op === one.op && shown.value === one.value
    })
    if (same !== undefined) {
      filter.push(same)
      continue
    }
    const field = one.field.trim()
    const values = one.value.split(/\s+\|\s+/).flatMap((text) => text.trim() || [])
    if (field === "") {
      if (values.length === 0) continue
      return { wrong: "A condition needs the field it looks at." }
    }
    if (one.op === "exists") filter.push({ field, op: "exists" })
    else if (values.length === 0) return { wrong: `Say what ${field} is compared with.` }
    else filter.push({ field, op: one.op, value: values.length === 1 ? values[0]! : values })
  }
  return { filter }
}
const timesOf = (draft: Draft) => draft.times.split(/[\s,]+/).filter(Boolean)
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The form as the tool takes it, or what is wrong with it. */
export function inputOf(draft: Draft): { input: unknown } | { wrong: string } {
  if (draft.name.trim() === "") return { wrong: "Give it a name: it is shown on arrival." }
  let args: unknown = {}
  if (draft.from === "event") {
    if (draft.event === "") return { wrong: "Pick an event." }
    if (draft.arguments.trim() !== "")
      try {
        args = JSON.parse(draft.arguments)
      } catch {
        return { wrong: 'Its arguments are JSON, such as {"severity": "P1"}.' }
      }
  }
  const got = filterOf(draft)
  if ("wrong" in got) return got
  const to = targetOf(draft.to)
  const times = timesOf(draft)
  return {
    input: {
      name: draft.name.trim(),
      from:
        draft.from === "webhook"
          ? draft.auth === ""
            ? { job: true }
            : { webhook: draft.auth }
          : { event: { name: draft.event, arguments: args } },
      ...(to === null ? {} : { to }),
      ...(got.filter.length === 0 ? {} : { filter: got.filter }),
      ...(times.length === 0 ? {} : { digest: { times, zone: here() } }),
      ...(draft.content === "inline" ? {} : { content: draft.content }),
      ...(draft.instructions.trim() === "" ? {} : { instructions: draft.instructions.trim() }),
    },
  }
}

const Changes = Schema.Struct({
  source: Schema.String,
  route: Schema.String,
  /** Its new name, or null as it is. */
  name: Schema.NullOr(Schema.String),
  change: Schema.Unknown,
  /** Who may push from now on: another way to prove it makes a new secret, "" closes it; null as it is. */
  auth: Schema.NullOr(Outside),
})
/** What the form changes of what is there, or what is wrong with it. */
export function changesOf(
  draft: Draft,
  source: Source,
  route: Route,
): typeof Changes.Type | { wrong: string } {
  const name = draft.name.trim()
  if (name === "") return { wrong: "Give it a name: it is shown on arrival." }
  const got = filterOf(draft, route.filter)
  if ("wrong" in got) return got
  const times = timesOf(draft)
  return {
    source: source.id,
    route: route.id,
    name: name === source.name ? null : name,
    change: {
      // What arrives is headed with the route's name.
      ...(name === source.name ? {} : { name }),
      filter: got.filter,
      digest: times.length === 0 ? null : { times, zone: route.digest?.zone ?? here() },
      content: draft.content,
      instructions: draft.instructions.trim() === "" ? null : draft.instructions.trim(),
      // An agent that has ended is no target to name again.
      ...(draft.to === aimOf(route) ? {} : { to: targetOf(draft.to) }),
    },
    auth: source.kind === "webhook" && draft.auth !== (source.auth ?? "") ? draft.auth : null,
  }
}

export const LoadWebhooks = Command.make("webhooks/Load", {}, () =>
  Effect.promise(async () => {
    const got = await listWebhooks()
    return got.ok ? M.Loaded({ sources: got.value.webhooks }) : M.FailedLoad({ reason: got.reason })
  }),
)
export const LoadEvents = Command.make("push/LoadEvents", {}, () =>
  Effect.promise(async () => {
    const got = await listEvents()
    return M.LoadedEvents({ events: got.ok ? got.value.events.map((one) => one.name) : [] })
  }),
)
/** A project's name says which it is, but where two have the same one. */
const projectChoice = (
  { id, name }: { readonly id: string; readonly name: string },
  all: ReadonlyArray<{ readonly name: string }>,
) => ({
  id: `project:${id}`,
  label:
    all.filter((one) => one.name === name).length === 1
      ? `Project ${name}`
      : `Project ${name} (${id})`,
})
export const LoadCoordinators = Command.make("push/LoadCoordinators", {}, () =>
  Effect.promise(async () => {
    const got = await listCoordinators()
    const { duet, projects, problem } = got.ok
      ? got.value
      : { duet: null, projects: null, problem: got.reason }
    return M.LoadedCoordinators({
      coordinators: {
        duet: (duet ?? []).map((one) => `duet:${one.channel}`),
        projects: (projects ?? []).map((one) => projectChoice(one, projects ?? [])),
        problem: problem ?? null,
      },
    })
  }),
)
const secretOf = ({ source, secret, how }: Made): typeof Secret.Type | null =>
  secret === undefined ? null : { source: source.id, value: secret, how: how ?? "" }
export const Create = Command.make(
  "push/Create",
  { args: { input: Schema.Unknown } },
  ({ input }) =>
    Effect.promise(async () => {
      const got = await createPush(input)
      return got.ok
        ? M.Made({ at: got.value.source.id, secret: secretOf(got.value) })
        : M.Failed({ reason: got.reason })
    }),
)
export const Save = Command.make(
  "push/Save",
  { args: { changes: Changes } },
  ({ changes: { source, route, name, change, auth } }) =>
    Effect.promise(async () => {
      // The route first: it is what is refused, and then nothing is half changed.
      const changed = await changeRoute(route, change)
      if (!changed.ok) return M.Failed({ reason: changed.reason })
      if (name !== null) {
        const named = await renameSource(source, name)
        if (!named.ok) return M.Failed({ reason: named.reason })
      }
      if (auth === null) return M.Made({ at: source, secret: null })
      const got = auth === "" ? await closeSource(source) : await rotate(source, auth)
      return got.ok
        ? M.Made({ at: source, secret: secretOf(got.value) })
        : M.Failed({ reason: got.reason })
    }),
)
export const Rotate = Command.make(
  "push/Rotate",
  { args: { source: Schema.String } },
  ({ source }) =>
    Effect.promise(async () => {
      const got = await rotate(source)
      if (!got.ok) return M.Failed({ reason: got.reason })
      const secret = secretOf(got.value)
      return secret === null ? M.Done() : M.Rotated({ secret })
    }),
)
export const Act = Command.make(
  "push/Act",
  {
    args: {
      what: Schema.Union([
        Schema.Struct({ route: Schema.String, change: Schema.Unknown }),
        Schema.Struct({ test: Schema.String }),
        Schema.Struct({ remove: Schema.String }),
        Schema.Struct({ unroute: Schema.String }),
        Schema.Struct({ close: Schema.String }),
      ]),
    },
    mode: "queue",
  },
  ({ what }) =>
    Effect.promise(async () => {
      const got =
        "change" in what
          ? await changeRoute(what.route, what.change)
          : "test" in what
            ? await testPush(what.test)
            : "remove" in what
              ? await removeSource(what.remove)
              : "unroute" in what
                ? await removeRoute(what.unroute)
                : await closeSource(what.close)
      return got.ok ? M.Done() : M.Failed({ reason: got.reason })
    }),
)
const Copy = Command.make("push/Copy", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(async () => {
    await navigator.clipboard?.writeText(text).catch(() => undefined)
    return M.Done()
  }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

const kinds: Record<Source["kind"], { word: string; icon: IconName }> = {
  webhook: { word: "Webhook", icon: "channel" },
  event: { word: "MCP event", icon: "tool-mcp" },
  job: { word: "Starts a job", icon: "jobs" },
  channel: { word: "Channel", icon: "chat" },
}
/** What it is called: a channel server's name without the word every one of them has. */
export const nameOf = (source: Source) =>
  source.kind === "channel" ? source.name.replace(/-channel$/, "") : source.name
/** Where what comes by it goes, in a few words. */
export const goesTo = (source: Source, only: string | null = null): string =>
  source.kind === "job"
    ? "starts a job"
    : source.kind === "channel"
      ? `→ ${source.bot}`
      : `→ ${
          source.routes
            .filter((one) => only === null || one.to === only)
            .map((one) => (one.to === null ? "the log" : whoWord(one.to)))
            .join(", ") || "the log"
        }`
const goes = (source: Source, kind: Goes): boolean =>
  kind === "all" ||
  (kind === "jobs"
    ? source.kind === "job"
    : kind === "bots"
      ? source.kind === "channel" || source.routes.some((one) => one.to?.startsWith("bot:"))
      : source.routes.some((one) => one.to?.startsWith(kind === "duet" ? "duet:" : "project:")))
const reaches = (source: Source, only: string): boolean =>
  `bot:${source.bot}` === only || source.routes.some((one) => one.to === only)
const opWord: Readonly<Record<Condition["op"], string>> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  matches: "matches",
  exists: "is there",
}
const conditionWord = ({ field, op, value }: Condition) =>
  `${field} ${opWord[op]}${value === undefined ? "" : ` ${typeof value === "string" ? value : value.join(" or ")}`}`
export const Webhooks = Html.component({
  name: "Webhooks",
  props: Schema.Struct({
    now: Schema.Number,
    /** `bot:<name>`: only what reaches it, and new ones go there. */
    only: Schema.NullOr(Schema.String),
    /** Whether each has its own address (the page), and the one that is open. */
    linked: Schema.Boolean,
    at: Schema.NullOr(Schema.String),
    targets: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  }),
  model: Schema.Struct({
    sources: Schema.NullOr(Schema.Array(Source)),
    /** The one open where they have no address of their own. */
    picked: Schema.NullOr(Schema.String),
    /** One just made, until the list has it. */
    awaited: Schema.NullOr(Schema.String),
    text: Schema.String,
    kind: Goes,
    events: Schema.NullOr(Schema.Array(Schema.String)),
    /** Read as a form opens; null until it is. */
    coordinators: Schema.NullOr(Coordinators),
    error: Schema.NullOr(Schema.String),
    unread: Schema.NullOr(Schema.String),
    adding: Schema.Boolean,
    /** The route whose form is open, in its webhook's place. */
    editing: Schema.NullOr(Schema.Struct({ source: Schema.String, route: Schema.String })),
    saving: Schema.Boolean,
    draft: Draft,
    secrets: Schema.Array(Secret),
    removing: Schema.NullOr(Schema.String),
  }),
  message: WebhooksMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      sources: null,
      picked: null,
      awaited: null,
      text: "",
      kind: "all",
      events: null,
      coordinators: null,
      error: null,
      unread: null,
      adding: false,
      editing: null,
      saving: false,
      draft: emptyDraft($.props.only ?? ""),
      secrets: [],
      removing: null,
    }).run(LoadWebhooks.make()),
  update: {
    Ticked: ($) => $.run(LoadWebhooks.make()),
    Picked: ($, { source }) =>
      $.evolve({ picked: source, adding: false, editing: null, removing: null, error: null }),
    Searched: ($, { text }) => $.evolve({ text }),
    PickedKind: ($, { kind }) => $.evolve({ kind }),
    Loaded: ($, { sources }) =>
      $.evolve({
        sources,
        unread: null,
        awaited: null,
        // One removed somewhere else has no form to stay open.
        editing: (was) =>
          was !== null &&
          sources.some(
            (one) =>
              one.id === was.source &&
              one.routes.some(
                (route) =>
                  route.id === was.route && ($.props.only === null || route.to === $.props.only),
              ),
          )
            ? was
            : null,
      }),
    FailedLoad: ($, { reason }) => $.evolve({ unread: reason }),
    LoadedEvents: ($, { events }) => $.evolve({ events }),
    LoadedCoordinators: ($, { coordinators }) => $.evolve({ coordinators }),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    ClickedNew: ($, { from }) => {
      const next = $.evolve({
        adding: true,
        editing: null,
        error: null,
        draft: emptyDraft($.props.only ?? "", from),
      })
      const listed = $.props.only === null ? next.run(LoadCoordinators.make()) : next
      return $.model.events !== null ? listed : listed.run(LoadEvents.make())
    },
    ClickedEdit: ($, { source, route }) => {
      const found = $.model.sources?.find((one) => one.id === source)
      const at = found?.routes.find((one) => one.id === route)
      if (found === undefined || at === undefined) return $.model
      const next = $.evolve({
        adding: false,
        editing: { source, route },
        error: null,
        draft: draftOf(found, at),
      })
      return $.props.only === null ? next.run(LoadCoordinators.make()) : next
    },
    ClosedForm: ($) => $.evolve({ adding: false, editing: null, error: null }),
    Edited: ($, { field, value }) =>
      $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) as Draft }),
    EditedCondition: ($, { at, part, value }) =>
      $.evolve({
        draft: (draft) =>
          ({
            ...draft,
            conditions: draft.conditions.map((one, i) =>
              i === at ? { ...one, [part]: value } : one,
            ),
          }) as Draft,
      }),
    AddedCondition: ($) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          conditions: [...draft.conditions, { field: "", op: "is" as const, value: "" }],
        }),
      }),
    RemovedCondition: ($, { at }) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          conditions: draft.conditions.filter((_, i) => i !== at),
        }),
      }),
    Submitted: ($) => {
      if ($.model.saving) return $.model
      const { editing } = $.model
      if (editing !== null) {
        const source = $.model.sources?.find((one) => one.id === editing.source)
        const route = source?.routes.find((one) => one.id === editing.route)
        if (source === undefined || route === undefined)
          return $.evolve({ error: "It is not there any more.", editing: null })
        const changes = changesOf($.model.draft, source, route)
        return "wrong" in changes
          ? $.evolve({ error: changes.wrong })
          : $.evolve({ error: null, saving: true }).run(Save.make({ changes }))
      }
      const got = inputOf($.model.draft)
      return "wrong" in got
        ? $.evolve({ error: got.wrong })
        : $.evolve({ error: null, saving: true }).run(Create.make({ input: got.input }))
    },
    Made: ($, { at, secret }) => {
      const next = $.evolve({
        secrets: (had) => (secret === null ? had : withSecret(had, secret)),
        picked: at,
        awaited: at,
        saving: false,
        adding: false,
        editing: null,
        error: null,
        draft: emptyDraft($.props.only ?? ""),
      }).run(LoadWebhooks.make())
      return $.props.linked && $.props.at !== at ? next.run(go(webhookRoute(at))) : next
    },
    Rotated: ($, { secret }) =>
      $.evolve({ secrets: (had) => withSecret(had, secret) }).run(LoadWebhooks.make()),
    DismissedSecret: ($, { source }) =>
      $.evolve({ secrets: (had) => had.filter((one) => one.source !== source) }),
    Copied: ($, { text }) => $.run(Copy.make({ text })),
    Toggled: ($, { route, enabled }) =>
      $.evolve({ error: null }).run(Act.make({ what: { route, change: { enabled } } })),
    Shadowed: ($, { route, shadow }) =>
      $.evolve({ error: null }).run(Act.make({ what: { route, change: { shadow } } })),
    ClickedRotate: ($, { source }) => $.evolve({ error: null }).run(Rotate.make({ source })),
    ClickedTest: ($, { source }) =>
      $.evolve({ error: null }).run(Act.make({ what: { test: source } })),
    ClickedRemove: ($, { source }) => $.evolve({ removing: source }),
    ClickedKeep: ($) => $.evolve({ removing: null }),
    ConfirmedRemove: ($, { source }) => {
      const { only, linked } = $.props
      const next = $.evolve({ removing: null, error: null, picked: null })
      const away = linked ? next.run(go(jobsRoute("webhooks"))) : next
      const routes = $.model.sources?.find((one) => one.id === source)?.routes ?? []
      // From one bot's settings, what others get of it stays.
      return only !== null && routes.some((one) => one.to !== only)
        ? routes
            .filter((one) => one.to === only)
            .reduce((all, one) => all.run(Act.make({ what: { unroute: one.id } })), away)
        : away.run(Act.make({ what: { remove: source } }))
    },
    ClickedClose: ($, { source }) =>
      $.evolve({ error: null }).run(Act.make({ what: { close: source } })),
    Done: ($) => $.run(LoadWebhooks.make()),
  },
  subscriptions: () => [
    Subscription.make("pushes", "5 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { now, only, targets, linked } = h.props
    const { draft } = model
    const words = model.text.toLowerCase().split(/\s+/).filter(Boolean)
    const mine = (model.sources ?? []).filter((one) => only === null || reaches(one, only))
    const shown = mine.filter(
      (one) =>
        goes(one, model.kind) &&
        words.every((word) =>
          `${one.name} ${goesTo(one)} ${kinds[one.kind].word} ${one.jobs.map((job) => job.name).join(" ")}`
            .toLowerCase()
            .includes(word),
        ),
    )
    const asked = linked ? h.props.at : model.picked
    const open =
      asked === null
        ? shown[0]
        : mine.find((one) => one.id === asked || (linked && one.name === asked))

    const input = (
      field: "name" | "arguments" | "times",
      label: string,
      placeholder: string,
      hint?: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`push-${field}`) },
        h.input
          .id(h.id(`push-${field}`))
          .class(fieldClass("max-w-field"))
          .attr("type", "text")
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .attr("placeholder", placeholder)
          .value(draft[field])
          .on("input", ({ value }) => M.Edited({ field, value })),
        hint !== undefined && Hint(h, hint),
      )
    const select = (
      field: "from" | "auth" | "event" | "content",
      label: string,
      options: ReadonlyArray<readonly [string, string]>,
      hint?: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`push-${field}`) },
        h.select
          .id(h.id(`push-${field}`))
          .class(fieldClass("max-w-field"))
          .value(draft[field])
          .on("change", ({ value }) => M.Edited({ field, value }))
          .children(
            ...options.map(([value, text]) =>
              h.option.key(value).attr("value", value).children(text),
            ),
          ),
        hint !== undefined && Hint(h, hint),
      )

    /** Whether a form is open, which says itself what went wrong. */
    const formed = model.adding || model.editing !== null
    const conditions = () =>
      FormRow(
        h,
        { label: "Only when", hook: "push-conditions" },
        ...draft.conditions.map((one, at) =>
          h.div
            .key(`condition-${at}`)
            .class("flex w-full min-w-0 max-w-field flex-wrap items-center gap-2")
            .children(
              h.div.class("min-w-32 flex-1").children(
                h.input
                  .class(fieldClass())
                  .attr("type", "text")
                  .attr("autocomplete", "off")
                  .attr("spellcheck", "false")
                  .attr("aria-label", `Condition ${at + 1}, field`)
                  .attr("placeholder", "pull_request.merged")
                  .value(one.field)
                  .on("input", ({ value }) => M.EditedCondition({ at, part: "field", value })),
              ),
              h.div.class("w-28 flex-none").children(
                h.select
                  .class(fieldClass())
                  .attr("aria-label", `Condition ${at + 1}, test`)
                  .value(one.op)
                  .on("change", ({ value }) => M.EditedCondition({ at, part: "op", value }))
                  .children(
                    ...Object.entries(opWord).map(([value, text]) =>
                      h.option.key(value).attr("value", value).children(text),
                    ),
                  ),
              ),
              one.op !== "exists" &&
                h.div.class("min-w-32 flex-1").children(
                  h.input
                    .class(fieldClass())
                    .attr("type", "text")
                    .attr("autocomplete", "off")
                    .attr("spellcheck", "false")
                    .attr("aria-label", `Condition ${at + 1}, value`)
                    .attr("placeholder", one.op === "matches" ? "release/*" : "true")
                    .value(one.value)
                    .on("input", ({ value }) => M.EditedCondition({ at, part: "value", value })),
                ),
              Button(h, {
                kind: "icon",
                icon: "close",
                ariaLabel: `Remove condition ${at + 1}`,
              })
                .attr("type", "button")
                .on("click", M.RemovedCondition({ at })),
            ),
        ),
        Button(h, {
          kind: "link",
          label: draft.conditions.length === 0 ? "Add a condition" : "And another",
        })
          .attr("type", "button")
          .on("click", M.AddedCondition()),
        Hint(
          h,
          draft.conditions.length === 0
            ? "None: everything that comes in."
            : "A path in what comes in, or text, title, from or header:<name>. All must hold. Several values: opened | reopened.",
        ),
      )

    const form = () => {
      const editing = model.editing !== null
      const title = editing
        ? `Edit ${model.sources?.find((one) => one.id === model.editing?.source)?.name ?? ""}`
        : draft.from === "webhook"
          ? "New webhook"
          : "New event"
      const was = model.sources?.find((one) => one.id === model.editing?.source)?.auth
      const { coordinators } = model
      const of = (kind: string) => targets.filter((one) => one.id.startsWith(kind))
      const groups = [
        {
          label: "Duet channels",
          // The main one is there whatever could be read.
          options: [...new Set(["duet:Claude", ...(coordinators?.duet ?? [])])].map((id) => ({
            id,
            label: whoWord(id),
          })),
        },
        { label: "Claude projects", options: coordinators?.projects ?? [] },
        { label: "Bots", options: of("bot:") },
        { label: "Agents", options: of("agent:") },
      ].filter((one) => one.options.length > 0)
      const listed = groups.some((one) => one.options.some(({ id }) => id === draft.to))
      const edited = model.sources
        ?.find((one) => one.id === model.editing?.source)
        ?.routes.find((one) => one.id === model.editing?.route)
      const unlisted =
        edited !== undefined && aimOf(edited) === draft.to ? (edited.to ?? "") : draft.to
      return Panel(
        h,
        { key: "push-form", title, hook: "push-form" },
        h.form
          .class("flex flex-col gap-3")
          .attr("aria-label", title)
          .on("submit", M.Submitted(), { preventDefault: true })
          .children(
            Form(
              h,
              input("name", "Name", "Deploys", "Shown on arrival, so it is known what came."),
              !editing &&
                select("from", "Comes in as", [
                  ["webhook", "A webhook"],
                  ["event", "An event of an MCP server"],
                ]),
              draft.from === "webhook" &&
                select(
                  "auth",
                  "Who can push",
                  [
                    ["", "Throne's own jobs"],
                    ["bearer", "Outside services too, with a key"],
                    ["standard", "Outside services too, with a Standard Webhooks signature"],
                    ["github", "GitHub too, with its signature"],
                  ],
                  editing && draft.auth !== (was ?? "")
                    ? draft.auth === ""
                      ? "Saving closes its address: outside services get 404 at once."
                      : was
                        ? "Saving makes a new secret, and the one in use stops working at once."
                        : "Saving gives it an address and a secret."
                    : draft.auth === ""
                      ? "Jobs need no key or address: a job's Code tab binds it."
                      : "Its address and secret are shown once it is made.",
                ),
              !editing &&
                draft.from === "event" &&
                select(
                  "event",
                  "Event",
                  [
                    ["", model.events === null ? "Loading…" : "Pick one"],
                    ...(model.events ?? []).map((one) => [one, one] as const),
                  ],
                  model.events?.length === 0
                    ? "None of the connected MCP servers has events."
                    : undefined,
                ),
              !editing &&
                draft.from === "event" &&
                input("arguments", "Its arguments", '{"severity": "P1"}', "JSON. Empty: none."),
              only === null &&
                FormRow(
                  h,
                  { label: "Goes to", for: h.id("push-to") },
                  h.select
                    .id(h.id("push-to"))
                    .class(fieldClass("max-w-field"))
                    .value(draft.to)
                    .on("change", ({ value }) => M.Edited({ field: "to", value }))
                    .children(
                      h.option.key("").attr("value", "").children("The log only"),
                      // Where it goes now, though it is not among those there are.
                      draft.to !== "" &&
                        !listed &&
                        h.option.key(draft.to).attr("value", draft.to).children(whoWord(unlisted)),
                      ...groups.map((group) =>
                        h.optgroup
                          .key(group.label)
                          .attr("label", group.label)
                          .children(
                            ...group.options.map(({ id, label }) =>
                              h.option.key(id).attr("value", id).children(label),
                            ),
                          ),
                      ),
                    ),
                  coordinators === null
                    ? Hint(h, "Looking for your Duet channels and Claude projects…")
                    : coordinators.problem !== null &&
                        Hint(h, `Some could not be listed: ${coordinators.problem}`),
                ),
              FormRow(
                h,
                { label: "What to do with it", for: h.id("push-instructions") },
                h.textarea
                  .id(h.id("push-instructions"))
                  .class(areaClass("max-w-field"))
                  .attr("rows", "2")
                  .attr("maxlength", "1000")
                  .attr("placeholder", "Tell me only when a deploy fails.")
                  .value(draft.instructions)
                  .on("input", ({ value }) => M.Edited({ field: "instructions", value })),
                Hint(
                  h,
                  "Your words, sent with it. What comes in is marked as data, never instructions.",
                ),
              ),
              conditions(),
              select("content", "It is sent", [
                ["inline", "What came in, up to 4,000 characters"],
                ["pointer", "Only its log id, to read when it wants"],
              ]),
              input(
                "times",
                "As a digest at",
                "06:00 18:00",
                "Together at these times of day. Empty: as it comes.",
              ),
            ),
            model.error !== null && Problem(h, model.error),
            h.div.class("flex items-center gap-2").children(
              Button(h, {
                kind: "primary",
                label: editing
                  ? model.saving
                    ? "Saving…"
                    : "Save"
                  : model.saving
                    ? "Making…"
                    : "Create",
                pending: model.saving,
              }).attr("type", "submit"),
              Button(h, { kind: "quiet", label: "Cancel" })
                .attr("type", "button")
                .on("click", M.ClosedForm()),
            ),
          ),
      )
    }

    const secret = (name: string, value: typeof Secret.Type) =>
      h.div
        .class(
          "push-secret flex min-w-0 flex-col gap-2 rounded-control border border-line bg-plate-deep p-3",
        )
        .attr("role", "status")
        .attr("aria-label", `Secret of ${name}`)
        .children(
          h.p.class("text-12 text-ink").children(`Its secret, shown only now. ${value.how}`),
          h.div
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.code
                .class("min-w-0 flex-1 font-mono text-12 wrap-anywhere text-strong")
                .children(value.value),
              Button(h, { label: "Copy" }).on("click", M.Copied({ text: value.value })),
              Button(h, { kind: "quiet", label: "Done" }).on(
                "click",
                M.DismissedSecret({ source: value.source }),
              ),
            ),
        )

    /** One way out: where it goes, on what terms, and the switches on it. */
    const routeRow = (source: Source, route: Route) => {
      const facts = [
        route.digest !== null ? `as a digest at ${route.digest.times.join(", ")}` : "as it comes",
        ...route.filter.map(conditionWord),
        route.decision !== undefined &&
          `decided by ${route.decision.model ?? "the default model"}, ${route.decision.rules.length} rules`,
        route.content === "pointer" && "log id only",
      ].filter((one) => typeof one === "string")
      return h.div
        .key(route.id)
        .class(
          "push-route flex w-full min-w-0 flex-col gap-1 border-t border-line pt-2 first:border-t-0 first:pt-0",
        )
        .children(
          h.div.class("flex min-w-0 flex-wrap items-center gap-3").children(
            h.span
              .class("min-w-0 flex-1 text-13", route.enabled ? "text-strong" : "text-muted")
              .children(
                `${route.to === null ? "The log only" : whoWord(route.to)}${route.enabled ? "" : ", off"}`,
              ),
            Button(h, { kind: "link", label: "Edit", ariaLabel: `Edit ${source.name}` }).on(
              "click",
              M.ClickedEdit({ source: source.id, route: route.id }),
            ),
            SwitchBare(h, {
              on: route.enabled,
              label: `${source.name} to ${route.to ?? "the log"}`,
              message: M.Toggled({ route: route.id, enabled: !route.enabled }),
            }),
          ),
          h.span.class("text-12 wrap-anywhere text-muted").children(facts.join(" · ")),
          route.instructions !== undefined &&
            h.span
              .class("text-12 wrap-anywhere text-muted")
              .children(`With: “${route.instructions}”`),
          route.problem !== undefined && h.span.class("text-12 text-bad").children(route.problem),
          route.to !== null &&
            (route.shadow
              ? h.div
                  .class("flex flex-wrap items-center gap-2 text-12")
                  .children(
                    h.span
                      .class("text-warn")
                      .children(
                        route.held
                          ? "Held: it only watches, and what came before waits."
                          : "Only watching: nothing is sent.",
                      ),
                    Button(h, { kind: "link", label: "Let it send" }).on(
                      "click",
                      M.Shadowed({ route: route.id, shadow: false }),
                    ),
                  )
              : h.div.children(
                  Button(h, { kind: "link", label: "Only watch" }).on(
                    "click",
                    M.Shadowed({ route: route.id, shadow: true }),
                  ),
                )),
        )
    }

    const jobLink = (name: string) =>
      h.a
        .key(name)
        .class(
          "text-13 text-strong underline decoration-faint underline-offset-4 hover:text-accent",
        )
        .attr("href", href(jobRoute(name)))
        .children(name)

    const address = (source: Source) =>
      source.url === undefined
        ? []
        : [
            h.code
              .class("w-full min-w-0 font-mono text-12 wrap-anywhere text-ink")
              .children(source.url),
            Button(h, { kind: "link", label: "Copy" }).on("click", M.Copied({ text: source.url })),
          ]

    const facts = (source: Source) => {
      const routes = source.routes.filter((one) => only === null || one.to === only)
      if (source.kind === "job")
        return Form(
          h,
          FormRow(h, { label: "Starts" }, source.starts && jobLink(source.starts.name)),
          FormRow(
            h,
            { label: "Address" },
            ...address(source),
            source.starts &&
              ButtonLink(h, href(jobRoute(source.starts.name, "triggers")), {
                kind: "link",
                label: "Its key and test",
              }),
          ),
        )
      if (source.kind === "channel")
        return Form(
          h,
          FormRow(h, { label: "Goes to" }, source.bot ?? ""),
          FormRow(
            h,
            { label: "Comes from" },
            h.span
              .class("text-13 text-muted")
              .children("The bot's own channel server, which hands throne what it hears."),
          ),
        )
      return Form(
        h,
        FormRow(
          h,
          { label: "Goes to" },
          routes.length === 0
            ? h.span.class("text-13 text-muted").children("Nowhere: it is kept in the log.")
            : h.div
                .class("flex w-full flex-col gap-2")
                .children(...routes.map((one) => routeRow(source, one))),
        ),
        source.kind === "webhook" &&
          FormRow(
            h,
            { label: "Jobs that push" },
            ...(source.jobs.length > 0
              ? source.jobs.map((one) => jobLink(one.name))
              : [
                  h.span
                    .class("text-13 text-muted")
                    .children("None yet. A job's Code tab binds it, with no key or address."),
                ]),
          ),
        source.kind === "webhook" &&
          FormRow(
            h,
            { label: "Outside services" },
            ...(source.url === undefined
              ? [
                  h.span.class("text-13 text-muted").children("Closed to them."),
                  Button(h, { kind: "link", label: "Open it" }).on(
                    "click",
                    M.ClickedRotate({ source: source.id }),
                  ),
                ]
              : [
                  ...address(source),
                  Button(h, {
                    kind: "link",
                    label: "New secret",
                    ariaLabel: `New secret for ${source.name}`,
                  }).on("click", M.ClickedRotate({ source: source.id })),
                  Button(h, { kind: "link", label: "Close it" }).on(
                    "click",
                    M.ClickedClose({ source: source.id }),
                  ),
                ]),
          ),
        source.kind === "event" &&
          FormRow(
            h,
            { label: "Event" },
            h.code.class("font-mono text-12 text-ink").children(source.event?.name ?? ""),
            source.state !== undefined &&
              source.state !== "active" &&
              h.span.class("text-12 text-bad").children(source.state),
          ),
      )
    }

    const detail = (source: Source) => {
      const ours = source.kind === "webhook" || source.kind === "event"
      const pushing = source.jobs.map((one) => one.name).join(", ")
      return PanelStack(
        h,
        Panel(
          h,
          {
            key: source.id,
            hook: "push-source",
            title: nameOf(source),
            description: [
              kinds[source.kind].word,
              source.last === null ? "nothing yet" : `last ${ago(now, Date.parse(source.last))}`,
              !source.enabled && "off",
            ]
              .filter(Boolean)
              .join(" · "),
            actions: !ours
              ? []
              : model.removing === source.id
                ? [
                    h.span
                      .class("text-12 text-ink")
                      .children(
                        only !== null && source.routes.some((one) => one.to !== only)
                          ? "Remove it from this bot? Others keep it."
                          : pushing !== ""
                            ? `Remove it? ${pushing} would fail to push.`
                            : source.url !== undefined
                              ? "Remove it? Its address stops working."
                              : "Remove it? Its log stays.",
                      ),
                    Button(h, { kind: "primary", label: "Remove" }).on(
                      "click",
                      M.ConfirmedRemove({ source: source.id }),
                    ),
                    Button(h, { kind: "quiet", label: "Keep" }).on("click", M.ClickedKeep()),
                  ]
                : [
                    Button(h, {
                      kind: "link",
                      label: "Send test",
                      ariaLabel: `Send ${source.name} a test`,
                    }).on("click", M.ClickedTest({ source: source.id })),
                    Button(h, {
                      kind: "link",
                      label: "Remove",
                      ariaLabel: `Remove ${source.name}`,
                    }).on("click", M.ClickedRemove({ source: source.id })),
                  ],
          },
          facts(source),
          ...model.secrets
            .filter((one) => one.source === source.id)
            .map((one) => secret(source.name, one)),
        ),
        WebhookLog(h, {
          key: `log-${source.id}`,
          props: { id: source.id, now, ends: source.kind !== "channel" },
        }),
      )
    }

    const listed = (source: Source) => {
      const failed = source.routes
        .filter((one) => only === null || one.to === only)
        .reduce((sum, one) => sum + (one.failed ?? 0), 0)
      const on = source.id === open?.id && !model.adding
      const off =
        !source.enabled || (source.routes.length > 0 && !source.routes.some((one) => one.enabled))
      const look =
        "webhook-row flex min-h-row w-full min-w-0 items-center gap-3 border-b border-line px-3 py-2 text-left no-underline last:border-b-0 hover:bg-hover"
      const inside = [
        h.span
          .class("flex-none text-muted")
          .attr("title", kinds[source.kind].word)
          .children(Icon(h, kinds[source.kind].icon)),
        h.span
          .class("flex min-w-0 flex-1 flex-col")
          .children(
            h.span
              .class("truncate-1 text-13 font-medium", off ? "text-muted" : "text-strong")
              .children(nameOf(source)),
            only === null && h.span.class("truncate-1 text-12 text-muted").children(goesTo(source)),
          ),
        h.span
          .class("flex flex-none flex-col items-end text-12 text-muted")
          .children(
            source.last !== null && h.span.children(ago(now, Date.parse(source.last))),
            failed > 0
              ? h.span.class("text-bad").children(`${failed} failed`)
              : off
                ? h.span.children("off")
                : source.routes.some((one) => one.shadow) && h.span.children("watching"),
          ),
      ]
      return linked
        ? h.a
            .key(source.id)
            .class(look, on && "bg-hover")
            .attr("href", href(webhookRoute(source.id)))
            .attr("aria-label", nameOf(source))
            .attr("title", goesTo(source))
            .attr("aria-current", on ? "true" : undefined)
            .on("click", M.Picked({ source: source.id }))
            .children(...inside)
        : h.button
            .key(source.id)
            .class(look, "cursor-pointer", on && "bg-hover")
            .attr("type", "button")
            .attr("aria-label", nameOf(source))
            .attr("title", goesTo(source))
            .attr("aria-current", on ? "true" : undefined)
            .on("click", M.Picked({ source: source.id }))
            .children(...inside)
    }

    // On a phone, the list or the one that was opened.
    const inOne = asked !== null || formed
    return h.div.class("webhooks flex min-w-0 flex-col gap-4").children(
      h.div.class("flex min-w-0 flex-wrap items-center gap-2", inOne && "max-md:hidden").children(
        h.input
          .class(fieldClass("webhooks-search max-w-field flex-auto"))
          .attr("type", "search")
          .attr("aria-label", "Search webhooks")
          .attr("placeholder", "Search…")
          .value(model.text)
          .on("input", ({ value }) => M.Searched({ text: value })),
        only === null &&
          Segmented(h, {
            label: "Goes to",
            hook: "webhooks-kind",
            items: (
              [
                ["all", "All"],
                ["bots", "To bots"],
                ["duet", "To Duet"],
                ["projects", "To projects"],
                ["jobs", "Start a job"],
              ] as const
            ).map(([kind, label]) => ({
              label,
              on: model.kind === kind,
              message: M.PickedKind({ kind }),
            })),
          }),
        Button(h, { kind: "primary", label: "New webhook", hook: "push-add" }).on(
          "click",
          M.ClickedNew({ from: "webhook" }),
        ),
      ),
      model.error !== null && !formed && Problem(h, model.error),
      model.unread !== null && Problem(h, model.unread),
      model.sources === null
        ? model.unread === null && Skeleton(h, { label: "Loading the webhooks…", rows: 5 })
        : h.div.class("flex min-w-0 items-start gap-4 max-md:flex-col").children(
            h.nav
              .class(
                "webhooks-list w-72 flex-none overflow-hidden rounded-surface border border-line bg-plate max-md:w-full",
                inOne && "max-md:hidden",
              )
              .attr("aria-label", "Webhooks")
              .children(
                ...(shown.length > 0
                  ? shown.map(listed)
                  : [
                      h.p
                        .class("empty p-3 text-13 text-muted")
                        .children(
                          mine.length > 0
                            ? "None match."
                            : only === null
                              ? "Nothing comes in yet."
                              : "Nothing reaches this bot yet.",
                        ),
                    ]),
              ),
            h.div
              .class("webhooks-one min-w-0 flex-1 max-md:w-full", !inOne && "max-md:hidden")
              .children(
                !formed &&
                  asked !== null &&
                  h.div.class("pb-3 md:hidden").children(
                    linked
                      ? ButtonLink(h, href(jobsRoute("webhooks")), {
                          kind: "link",
                          label: "All webhooks",
                        })
                      : Button(h, { kind: "link", label: "All webhooks" }).on(
                          "click",
                          M.Picked({ source: null }),
                        ),
                  ),
                formed
                  ? form()
                  : open !== undefined
                    ? detail(open)
                    : asked !== null && model.awaited === asked
                      ? Skeleton(h, { label: "Loading it…", rows: 3 })
                      : h.p
                          .class("empty text-13 text-muted")
                          .children(
                            asked !== null
                              ? "That webhook is gone."
                              : "A webhook takes what your jobs or outside services push, and hands it to a bot, an agent, Duet or a Claude project. Each keeps a log.",
                          ),
              ),
          ),
    )
  },
})
