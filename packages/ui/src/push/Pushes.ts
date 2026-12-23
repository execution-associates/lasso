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
  type Auth,
  changeRoute,
  type Condition,
  createPush,
  Delivery,
  listDeliveries,
  listEvents,
  listPushes,
  type Made,
  removeSource,
  retryDelivery,
  rotate,
  type Route,
  Source,
  testPush,
} from "./client.ts"

const From = Schema.Literals(["webhook", "event", "job"])
const Draft = Schema.Struct({
  name: Schema.String,
  from: From,
  auth: Schema.Literals(["bearer", "standard", "github"]),
  event: Schema.String,
  arguments: Schema.String,
  /** `bot:ops`, `agent:t7`, `duet:Claude`, or "" for the log alone. */
  to: Schema.String,
  field: Schema.String,
  value: Schema.String,
  times: Schema.String,
})
type Draft = typeof Draft.Type
const Field = Schema.Literals([
  "name",
  "from",
  "auth",
  "event",
  "arguments",
  "to",
  "field",
  "value",
  "times",
])
const emptyDraft = (to: string): Draft => ({
  name: "",
  from: "webhook",
  auth: "bearer",
  event: "",
  arguments: "",
  to,
  field: "",
  value: "",
  times: "",
})
/** A new secret, shown this once. */
const Secret = Schema.Struct({
  source: Schema.String,
  value: Schema.String,
  how: Schema.String,
})

export const PushesMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { sources: Schema.Array(Source) },
  LoadedEvents: { events: Schema.Array(Schema.String) },
  Failed: { reason: Schema.String },
  /** The list could not be read again; what is shown stays. */
  FailedLoad: { reason: Schema.String },
  ToggledForm: {},
  Edited: { field: Field, value: Schema.String },
  Submitted: {},
  Made: { secret: Schema.NullOr(Secret) },
  DismissedSecret: {},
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
  const [kind, ...rest] = draft.to.split(":")
  const times = draft.times.split(/[\s,]+/).filter(Boolean)
  const field = draft.field.trim()
  const filter: ReadonlyArray<Condition> =
    field === ""
      ? []
      : draft.value.trim() === ""
        ? [{ field, op: "exists" }]
        : draft.value.includes("*")
          ? [{ field, op: "matches", value: draft.value.trim() }]
          : [{ field, op: "is", value: draft.value.trim() }]
  return {
    input: {
      name: draft.name.trim(),
      from:
        draft.from === "webhook"
          ? { webhook: draft.auth }
          : draft.from === "event"
            ? { event: { name: draft.event, arguments: args } }
            : { job: true },
      ...(draft.to === "" ? {} : { to: { [kind!]: rest.join(":") } }),
      ...(filter.length === 0 ? {} : { filter }),
      ...(times.length === 0
        ? {}
        : { digest: { times, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } }),
    },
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
const secretOf = ({ source, secret, how }: Made) =>
  M.Made({
    secret: secret === undefined ? null : { source: source.id, value: secret, how: how ?? "" },
  })
export const Create = Command.make(
  "push/Create",
  { args: { input: Schema.Unknown } },
  ({ input }) =>
    Effect.promise(async () => {
      const got = await createPush(input)
      return got.ok ? secretOf(got.value) : M.Failed({ reason: got.reason })
    }),
)
export const Rotate = Command.make(
  "push/Rotate",
  { args: { source: Schema.String } },
  ({ source }) =>
    Effect.promise(async () => {
      const got = await rotate(source)
      return got.ok ? secretOf(got.value) : M.Failed({ reason: got.reason })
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
const conditionWord = ({ field, op, value }: Condition) =>
  `${field} ${op === "is_not" ? "is not" : op}${value === undefined ? "" : ` ${typeof value === "string" ? value : value.join(" or ")}`}`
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
    saving: Schema.Boolean,
    draft: Draft,
    secret: Schema.NullOr(Secret),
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
      saving: false,
      draft: emptyDraft($.props.only ?? ""),
      secret: null,
      removing: null,
      open: null,
      deliveries: null,
    }).run(LoadPushes.make()),
  update: {
    Ticked: ($) => {
      const next = $.run(LoadPushes.make())
      return $.model.open === null ? next : next.run(LoadDeliveries.make({ route: $.model.open }))
    },
    Loaded: ($, { sources }) => $.evolve({ sources, unread: null }),
    FailedLoad: ($, { reason }) => $.evolve({ unread: reason }),
    LoadedEvents: ($, { events }) => $.evolve({ events }),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    ToggledForm: ($) => {
      const next = $.evolve({ adding: !$.model.adding, error: null })
      return $.model.adding || $.model.events !== null ? next : next.run(LoadEvents.make())
    },
    Edited: ($, { field, value }) =>
      $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) as Draft }),
    Submitted: ($) => {
      if ($.model.saving) return $.model
      const got = inputOf($.model.draft)
      return "wrong" in got
        ? $.evolve({ error: got.wrong })
        : $.evolve({ error: null, saving: true }).run(Create.make({ input: got.input }))
    },
    Made: ($, { secret }) =>
      $.evolve({
        secret,
        saving: false,
        adding: false,
        error: null,
        draft: emptyDraft($.props.only ?? ""),
      }).run(LoadPushes.make()),
    DismissedSecret: ($) => $.evolve({ secret: null }),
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
    ConfirmedRemove: ($, { source }) =>
      $.evolve({ removing: null, error: null }).run(Act.make({ what: { remove: source } })),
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
      field: "name" | "event" | "arguments" | "field" | "value" | "times",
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
      field: "from" | "auth" | "event" | "to",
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

    const form = () =>
      Panel(
        h,
        { title: "New push", hook: "push-new" },
        h.form
          .class("flex flex-col gap-3")
          .attr("aria-label", "New push")
          .on("submit", M.Submitted(), { preventDefault: true })
          .children(
            Form(
              h,
              input("name", "Name", "Deploys", "Shown on arrival, so it is known what came."),
              select("from", "Comes in as", [
                ["webhook", "A webhook anything can call"],
                ["event", "An event of an MCP server"],
                ["job", "What a job sends with ctx.push"],
              ]),
              draft.from === "webhook" &&
                select("auth", "Callers prove themselves with", [
                  ["bearer", "A key"],
                  ["standard", "A Standard Webhooks signature"],
                  ["github", "GitHub's signature"],
                ]),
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
              draft.from === "event" &&
                input("arguments", "Its arguments", '{"severity": "P1"}', "JSON. Empty: none."),
              only === null &&
                select("to", "Goes to", [
                  ["", "The log only"],
                  ["duet:Claude", "Duet"],
                  ...targets.map((one) => [one.id, one.label] as const),
                ]),
              input(
                "field",
                "Only when",
                "pull_request.merged",
                "A path in what comes in, or text, title, from or header:<name>. Empty: always.",
              ),
              draft.field.trim() !== "" &&
                input(
                  "value",
                  "Is",
                  "true",
                  "With * for anything. Empty: it only has to be there.",
                ),
              input(
                "times",
                "As a digest at",
                "06:00 18:00",
                "Together at these times of day. Empty: as it comes.",
              ),
            ),
            h.div.class("flex items-center gap-2").children(
              Button(h, {
                kind: "primary",
                label: model.saving ? "Making…" : "Create",
                pending: model.saving,
              }).attr("type", "submit"),
              Button(h, { kind: "quiet", label: "Cancel" })
                .attr("type", "button")
                .on("click", M.ToggledForm()),
            ),
          ),
      )

    const secret = (value: typeof Secret.Type) =>
      h.div
        .class(
          "push-secret flex min-w-0 flex-col gap-2 rounded-control border border-line bg-plate-deep p-3",
        )
        .attr("role", "status")
        .children(
          h.p.class("text-12 text-ink").children(`Its secret, shown only now. ${value.how}`),
          h.div
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.code
                .class("min-w-0 flex-1 font-mono text-12 wrap-anywhere text-strong")
                .children(value.value),
              Button(h, { label: "Copy" }).on("click", M.Copied({ text: value.value })),
              Button(h, { kind: "quiet", label: "Done" }).on("click", M.DismissedSecret()),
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

    const routeRow = (route: Route) => {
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
                  .children(`→ ${route.to === null ? "the log only" : whoWord(route.to)}`),
                (facts.length > 0 || route.problem !== undefined) &&
                  h.span
                    .class("truncate-1 text-12", route.problem ? "text-bad" : "text-muted")
                    .children(route.problem ?? facts.join(" · ")),
              ),
            SwitchBare(h, {
              on: route.enabled,
              label: `${route.name} to ${route.to ?? "the log"}`,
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
                  h.span.class("text-12 text-ink").children("Remove it and its routes?"),
                  Button(h, { kind: "primary", label: "Remove" }).on(
                    "click",
                    M.ConfirmedRemove({ source: source.id }),
                  ),
                  Button(h, { kind: "quiet", label: "Keep" }).on("click", M.ClickedKeep()),
                ]
              : [
                  Button(h, { kind: "link", label: "Send test" }).on(
                    "click",
                    M.ClickedTest({ source: source.id }),
                  ),
                  Button(h, { kind: "link", label: "Remove" }).on(
                    "click",
                    M.ClickedRemove({ source: source.id }),
                  ),
                ],
        },
        source.url !== undefined &&
          h.div
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.code
                .class("min-w-0 flex-1 truncate-1 font-mono text-12 text-muted")
                .children(`POST ${source.url}`),
              Button(h, { kind: "link", label: "Copy URL" }).on(
                "click",
                M.Copied({ text: source.url }),
              ),
              Button(h, { kind: "link", label: "New secret" }).on(
                "click",
                M.ClickedRotate({ source: source.id }),
              ),
            ),
        source.kind === "job" &&
          h.code
            .class("font-mono text-12 wrap-anywhere text-muted")
            .children(`await ctx.push(${JSON.stringify(source.name)}, { text })`),
        model.secret?.source === source.id && secret(model.secret),
        ...source.routes.filter((one) => only === null || one.to === only).map(routeRow),
      )

    return PanelStack(
      h,
      h.div
        .class("flex min-w-0 flex-wrap items-center gap-3")
        .children(
          h.p
            .class("min-w-0 flex-1 text-13 text-muted")
            .children(
              only === null
                ? "Webhooks, MCP events and jobs, pushed into a bot, an agent or Duet as they happen."
                : "Webhooks, MCP events and jobs pushed into this bot as they happen.",
            ),
          !model.adding &&
            Button(h, { kind: "primary", label: "New push", hook: "push-add" }).on(
              "click",
              M.ToggledForm(),
            ),
        ),
      model.error !== null && Problem(h, model.error),
      model.unread !== null && Problem(h, model.unread),
      model.adding && form(),
      model.sources === null &&
        model.unread === null &&
        Skeleton(h, { label: "Loading the pushes…", rows: 3 }),
      model.sources !== null &&
        shown.length === 0 &&
        !model.adding &&
        h.p.class("empty text-13 text-muted").children("Nothing is pushed in yet."),
      ...shown.map(sourcePanel),
    )
  },
})
export type { Auth }
