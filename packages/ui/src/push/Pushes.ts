import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { ago } from "../domain/time.ts"
import { Problem } from "../jobs/parts.ts"
import { whoWord } from "../log/LogPage.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Switch, SwitchBare } from "../ui/Switch.ts"
import {
  Auth,
  changeRoute,
  Condition,
  createPush,
  Delivery,
  listDeliveries,
  listEvents,
  listPushes,
  type Made,
  removeRoute,
  removeSource,
  renameSource,
  retryDelivery,
  rotate,
  type Route,
  Source,
  testPush,
} from "./client.ts"

const From = Schema.Literals(["webhook", "event", "job"])
const DraftCondition = Schema.Struct({
  field: Schema.String,
  op: Condition.fields.op,
  value: Schema.String,
})
const Draft = Schema.Struct({
  name: Schema.String,
  from: From,
  auth: Auth,
  event: Schema.String,
  arguments: Schema.String,
  /** `bot:ops`, `agent:t7`, `duet:Claude`, or "" for the log alone. */
  to: Schema.String,
  /** All must hold. Several values are told apart by ` | `. */
  conditions: Schema.Array(DraftCondition),
  times: Schema.String,
  content: Schema.Literals(["inline", "pointer"]),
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
])
const emptyDraft = (to: string, from: Draft["from"] = "webhook"): Draft => ({
  name: "",
  from,
  auth: "bearer",
  event: "",
  arguments: "",
  to,
  conditions: [],
  times: "",
  content: "inline",
})
/** A condition as the form shows it. */
const shownAs = ({ field, op, value }: Condition): typeof DraftCondition.Type => ({
  field,
  op,
  value: value === undefined ? "" : typeof value === "string" ? value : value.join(" | "),
})
/** What is there, as the form shows it. */
export const draftOf = (source: Source, route: Route): Draft => ({
  name: source.name,
  from: source.kind,
  auth: source.auth ?? "bearer",
  event: source.event?.name ?? "",
  arguments: "",
  to: route.to ?? "",
  conditions: route.filter.map(shownAs),
  times: route.digest?.times.join(" ") ?? "",
  content: route.content,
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

export const PushesMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { sources: Schema.Array(Source) },
  LoadedEvents: { events: Schema.Array(Schema.String) },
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
  Made: { secret: Schema.NullOr(Secret) },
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
  Opened: { route: Schema.String },
  LoadedDeliveries: { route: Schema.String, deliveries: Schema.Array(Delivery) },
  ClickedRetry: { route: Schema.String, id: Schema.Number },
  Done: {},
})
const M = PushesMessage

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
          ? { webhook: draft.auth }
          : draft.from === "event"
            ? { event: { name: draft.event, arguments: args } }
            : { job: true },
      ...(to === null ? {} : { to }),
      ...(got.filter.length === 0 ? {} : { filter: got.filter }),
      ...(times.length === 0 ? {} : { digest: { times, zone: here() } }),
      ...(draft.content === "inline" ? {} : { content: draft.content }),
    },
  }
}

const Changes = Schema.Struct({
  source: Schema.String,
  route: Schema.String,
  /** Its new name, or null as it is. */
  name: Schema.NullOr(Schema.String),
  change: Schema.Unknown,
  /** Another way for callers to prove themselves, which makes a new secret; or null. */
  auth: Schema.NullOr(Auth),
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
      // An agent that has ended is no target to name again.
      ...(draft.to === (route.to ?? "") ? {} : { to: targetOf(draft.to) }),
    },
    auth: source.kind === "webhook" && draft.auth !== source.auth ? draft.auth : null,
  }
}

export const LoadPushes = Command.make("push/LoadPushes", {}, () =>
  Effect.promise(async () => {
    const got = await listPushes()
    return got.ok ? M.Loaded({ sources: got.value.sources }) : M.FailedLoad({ reason: got.reason })
  }),
)
export const LoadEvents = Command.make("push/LoadEvents", {}, () =>
  Effect.promise(async () => {
    const got = await listEvents()
    return M.LoadedEvents({ events: got.ok ? got.value.events.map((one) => one.name) : [] })
  }),
)
export const LoadDeliveries = Command.make(
  "push/LoadDeliveries",
  { args: { route: Schema.String } },
  ({ route }) =>
    Effect.promise(async () => {
      const got = await listDeliveries(route)
      return got.ok
        ? M.LoadedDeliveries({ route, deliveries: got.value.deliveries })
        : M.Failed({ reason: got.reason })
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
      return got.ok ? M.Made({ secret: secretOf(got.value) }) : M.Failed({ reason: got.reason })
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
      if (auth === null) return M.Made({ secret: null })
      const got = await rotate(source, auth)
      return got.ok ? M.Made({ secret: secretOf(got.value) }) : M.Failed({ reason: got.reason })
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
        Schema.Struct({ retry: Schema.Number, of: Schema.String }),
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
                : await retryDelivery(what.of, what.retry)
      return got.ok ? M.Done() : M.Failed({ reason: got.reason })
    }),
)
const Copy = Command.make("push/Copy", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(async () => {
    await navigator.clipboard?.writeText(text).catch(() => undefined)
    return M.Done()
  }),
)

const kindWord = { webhook: "Webhook", event: "MCP event", job: "Job" } as const
const opWord: Readonly<Record<Condition["op"], string>> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  matches: "matches",
  exists: "is there",
}
const conditionWord = ({ field, op, value }: Condition) =>
  `${field} ${opWord[op]}${value === undefined ? "" : ` ${typeof value === "string" ? value : value.join(" or ")}`}`
/** Why a decision came out as it did. */
const whyOf = (verdict: NonNullable<Delivery["verdict"]>, outcome: string | undefined): string =>
  verdict.unclassified !== undefined
    ? `not classified: ${verdict.unclassified}`
    : `${outcome ?? "sent"}: ${verdict.rule ?? "no rule held"}`
const stateTone: Record<string, string> = {
  failed: "text-bad",
  waiting: "text-warn",
  digest: "text-muted",
}

/**
 * What is pushed in and where it goes: every source, each with its routes, the
 * switches that pause one, and its last deliveries. For one bot (`only`), the
 * pushes that go to it.
 */
export const Pushes = Html.component({
  name: "Pushes",
  props: Schema.Struct({
    now: Schema.Number,
    /** `bot:<name>`: only what goes there, and new ones go there. */
    only: Schema.NullOr(Schema.String),
    targets: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  }),
  model: Schema.Struct({
    sources: Schema.NullOr(Schema.Array(Source)),
    events: Schema.NullOr(Schema.Array(Schema.String)),
    error: Schema.NullOr(Schema.String),
    unread: Schema.NullOr(Schema.String),
    adding: Schema.Boolean,
    /** The route whose form is open, in its source's place. */
    editing: Schema.NullOr(Schema.Struct({ source: Schema.String, route: Schema.String })),
    saving: Schema.Boolean,
    draft: Draft,
    secrets: Schema.Array(Secret),
    removing: Schema.NullOr(Schema.String),
    open: Schema.NullOr(Schema.String),
    deliveries: Schema.NullOr(Schema.Array(Delivery)),
  }),
  message: PushesMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      sources: null,
      events: null,
      error: null,
      unread: null,
      adding: false,
      editing: null,
      saving: false,
      draft: emptyDraft($.props.only ?? ""),
      secrets: [],
      removing: null,
      open: null,
      deliveries: null,
    }).run(LoadPushes.make()),
  update: {
    Ticked: ($) => {
      const next = $.run(LoadPushes.make())
      return $.model.open === null ? next : next.run(LoadDeliveries.make({ route: $.model.open }))
    },
    Loaded: ($, { sources }) =>
      $.evolve({
        sources,
        unread: null,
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
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    ClickedNew: ($, { from }) => {
      const next = $.evolve({
        adding: true,
        editing: null,
        error: null,
        draft: emptyDraft($.props.only ?? "", from),
      })
      return $.model.events !== null ? next : next.run(LoadEvents.make())
    },
    ClickedEdit: ($, { source, route }) => {
      const found = $.model.sources?.find((one) => one.id === source)
      const at = found?.routes.find((one) => one.id === route)
      return found === undefined || at === undefined
        ? $.model
        : $.evolve({
            adding: false,
            editing: { source, route },
            error: null,
            draft: draftOf(found, at),
          })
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
    Made: ($, { secret }) =>
      $.evolve({
        secrets: (had) => (secret === null ? had : withSecret(had, secret)),
        saving: false,
        adding: false,
        editing: null,
        error: null,
        draft: emptyDraft($.props.only ?? ""),
      }).run(LoadPushes.make()),
    Rotated: ($, { secret }) =>
      $.evolve({ secrets: (had) => withSecret(had, secret) }).run(LoadPushes.make()),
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
      const next = $.evolve({ removing: null, error: null })
      const { only } = $.props
      const routes = $.model.sources?.find((one) => one.id === source)?.routes ?? []
      // From one bot's settings, what others get of it stays.
      return only !== null && routes.some((one) => one.to !== only)
        ? routes
            .filter((one) => one.to === only)
            .reduce((all, one) => all.run(Act.make({ what: { unroute: one.id } })), next)
        : next.run(Act.make({ what: { remove: source } }))
    },
    Opened: ($, { route }) =>
      $.model.open === route
        ? $.evolve({ open: null, deliveries: null })
        : $.evolve({ open: route, deliveries: null }).run(LoadDeliveries.make({ route })),
    LoadedDeliveries: ($, { route, deliveries }) =>
      $.model.open === route ? $.evolve({ deliveries }) : $.model,
    ClickedRetry: ($, { route, id }) =>
      $.evolve({ error: null }).run(Act.make({ what: { retry: id, of: route } })),
    Done: ($) => {
      const next = $.run(LoadPushes.make())
      return $.model.open === null ? next : next.run(LoadDeliveries.make({ route: $.model.open }))
    },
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
    const { now, only, targets } = h.props
    const { draft } = model
    const shown = (model.sources ?? []).filter(
      (one) => only === null || one.routes.some((route) => route.to === only),
    )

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
      field: "from" | "auth" | "event" | "to" | "content",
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
        : only !== null && draft.from === "webhook"
          ? "New webhook"
          : "New push"
      const was = model.sources?.find((one) => one.id === model.editing?.source)?.auth
      const to: ReadonlyArray<readonly [string, string]> = [
        ["", "The log only"],
        ["duet:Claude", "Duet"],
        ...targets.map((one) => [one.id, one.label] as const),
      ]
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
              (!editing || draft.from !== "job") &&
                input("name", "Name", "Deploys", "Shown on arrival, so it is known what came."),
              !editing &&
                (only === null || draft.from !== "webhook") &&
                select(
                  "from",
                  "Comes in as",
                  (
                    [
                      ["webhook", "A webhook anything can call"],
                      ["event", "An event of an MCP server"],
                      ["job", "What a job sends with ctx.push"],
                    ] as const
                  ).filter(([from]) => only === null || from !== "webhook"),
                ),
              draft.from === "webhook" &&
                select(
                  "auth",
                  "Callers prove themselves with",
                  [
                    ["bearer", "A key"],
                    ["standard", "A Standard Webhooks signature"],
                    ["github", "GitHub's signature"],
                  ],
                  editing && draft.auth !== was
                    ? "Saving makes a new secret, and the one in use stops working at once."
                    : undefined,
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
                select(
                  "to",
                  "Goes to",
                  to.some(([id]) => id === draft.to) ? to : [...to, [draft.to, whoWord(draft.to)]],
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

    const deliveries = (route: Route) => {
      if (model.deliveries === null) return Skeleton(h, { label: "Loading…", rows: 2 })
      if (model.deliveries.length === 0)
        return h.p.class("text-12 text-muted").children("Nothing has come yet.")
      return h.ul.class("flex flex-col").children(
        ...model.deliveries.map((one) =>
          h.li
            .key(String(one.id))
            .class("flex min-w-0 items-center gap-3 py-1 text-12")
            .children(
              h.span
                .class("w-16 flex-none font-medium", stateTone[one.state] ?? "text-ink")
                .children(one.state),
              h.span
                .class("min-w-0 flex-1 truncate-1 text-muted")
                .attr("title", one.error)
                .children(
                  [
                    one.error,
                    one.verdict && whyOf(one.verdict, one.outcome),
                    one.entry !== null && `log ${one.entry}`,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                ),
              one.state === "failed" &&
                Button(h, { kind: "link", label: "Send again" }).on(
                  "click",
                  M.ClickedRetry({ route: route.id, id: one.id }),
                ),
              h.span.class("flex-none text-muted").children(ago(now, Date.parse(one.at))),
            ),
        ),
      )
    }

    const routeRow = (source: Source, route: Route) => {
      const open = model.open === route.id
      const facts = [
        route.digest !== null && `digest at ${route.digest.times.join(", ")}`,
        ...route.filter.map(conditionWord),
        route.decision !== undefined &&
          `decided by ${route.decision.model ?? "the default model"}, ${route.decision.rules.length} rules`,
        route.content === "pointer" && "log id only",
      ].filter((one) => typeof one === "string")
      return h.div
        .key(route.id)
        .class(
          "push-route flex min-w-0 flex-col gap-2 border-t border-line pt-2 first:border-t-0 first:pt-0",
        )
        .children(
          h.div.class("flex min-w-0 flex-wrap items-center gap-3").children(
            h.button
              .class("flex min-w-0 flex-1 cursor-pointer flex-col text-left")
              .attr("type", "button")
              .attr("aria-expanded", open ? "true" : "false")
              .on("click", M.Opened({ route: route.id }))
              .children(
                h.span
                  .class("truncate-1 text-13 text-strong")
                  .children(
                    only !== null
                      ? "Last deliveries"
                      : `→ ${route.to === null ? "the log only" : whoWord(route.to)}`,
                  ),
                (only !== null || facts.length > 0 || route.problem !== undefined) &&
                  h.span
                    .class("truncate-1 text-12", route.problem ? "text-bad" : "text-muted")
                    .children(
                      route.problem ??
                        (facts.length === 0 ? "everything, as it comes" : facts.join(" · ")),
                    ),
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
          open &&
            h.div.class("push-deliveries flex min-w-0 flex-col gap-2 pb-1").children(
              route.to !== null &&
                Switch(h, {
                  on: route.shadow,
                  label: "Only watch",
                  hint: route.held
                    ? "Held: turn this off to let it send, with what has waited."
                    : "Records what it would send, and sends nothing.",
                  message: M.Shadowed({ route: route.id, shadow: !route.shadow }),
                }),
              deliveries(route),
            ),
        )
    }

    const sourcePanel = (source: Source) =>
      Panel(
        h,
        {
          key: source.id,
          hook: "push-source",
          title: source.name,
          description: [
            kindWord[source.kind],
            source.event?.name,
            source.state !== undefined && source.state !== "active" ? source.state : undefined,
            source.last === null ? "nothing yet" : `last ${ago(now, Date.parse(source.last))}`,
          ]
            .filter(Boolean)
            .join(" · "),
          actions:
            model.removing === source.id
              ? [
                  h.span
                    .class("text-12 text-ink")
                    .children(
                      only !== null && source.routes.some((one) => one.to !== only)
                        ? "Remove it from this bot? Others keep it."
                        : source.kind === "webhook"
                          ? "Remove it? Its address stops working."
                          : "Remove it?",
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
        source.url !== undefined &&
          h.div.class("flex min-w-0 items-center gap-2").children(
            h.code
              .class("min-w-0 flex-1 truncate-1 font-mono text-12 text-muted")
              .children(`POST ${source.url}`),
            Button(h, { kind: "link", label: "Copy URL" }).on(
              "click",
              M.Copied({ text: source.url }),
            ),
            Button(h, {
              kind: "link",
              label: "New secret",
              ariaLabel: `New secret for ${source.name}`,
            }).on("click", M.ClickedRotate({ source: source.id })),
          ),
        source.kind === "job" &&
          h.code
            .class("font-mono text-12 wrap-anywhere text-muted")
            .children(`await ctx.push(${JSON.stringify(source.name)}, { text })`),
        ...model.secrets
          .filter((one) => one.source === source.id)
          .map((one) => secret(source.name, one)),
        ...source.routes
          .filter((one) => only === null || one.to === only)
          .map((one) => routeRow(source, one)),
      )

    return PanelStack(
      h,
      h.div.class("flex min-w-0 flex-wrap items-center gap-3").children(
        h.p
          .class("min-w-64 flex-1 text-13 text-muted")
          .children(
            only === null
              ? "Webhooks, MCP events and jobs, pushed into a bot, an agent or Duet as they happen."
              : "Addresses other services POST to, to reach this bot as things happen. MCP events and jobs can push to it too.",
          ),
        !formed &&
          only !== null &&
          Button(h, { kind: "quiet", label: "Event or job" }).on(
            "click",
            M.ClickedNew({ from: "event" }),
          ),
        !formed &&
          Button(h, {
            kind: "primary",
            label: only === null ? "New push" : "New webhook",
            hook: "push-add",
          }).on("click", M.ClickedNew({ from: "webhook" })),
      ),
      model.error !== null && !formed && Problem(h, model.error),
      model.unread !== null && Problem(h, model.unread),
      model.adding && form(),
      model.sources === null &&
        model.unread === null &&
        Skeleton(h, { label: "Loading the pushes…", rows: 3 }),
      model.sources !== null &&
        shown.length === 0 &&
        !model.adding &&
        h.p
          .class("empty text-13 text-muted")
          .children(only === null ? "Nothing is pushed in yet." : "No webhooks yet."),
      ...shown.map((one) => (one.id === model.editing?.source ? form() : sourcePanel(one))),
    )
  },
})
export type { Auth }
