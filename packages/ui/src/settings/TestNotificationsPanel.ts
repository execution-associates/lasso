import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Intro, Panel } from "../ui/Panel.ts"
import { Table } from "../ui/Table.ts"
import { loadPush, testDevice } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Empty, ErrorLine, State } from "./parts.ts"

/**
 * One place a test can go: a push device (`device:<id>`) or an enabled alert
 * channel (`channel:<id>`). Heartbeats are left out: their test is a ping to a
 * monitor, not a notification anyone sees.
 */
const Target = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  kind: Schema.String,
})
type Target = typeof Target.Type

const Result = Schema.Struct({
  state: Schema.Literals(["sending", "sent", "failed"]),
  reason: Schema.String,
})
type Result = typeof Result.Type

export const TestNotificationsMessage = UiSchema.TaggedEnum({
  Loaded: { targets: Schema.Array(Target) },
  FailedLoad: { reason: Schema.String },
  ClickedTest: { key: Schema.String },
  ClickedTestAll: {},
  Tested: { key: Schema.String, error: Schema.NullOr(Schema.String) },
})
export type TestNotificationsMessage = typeof TestNotificationsMessage.Type
const M = TestNotificationsMessage

const ChannelsAnswer = Schema.Struct({
  channels: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      kind: Schema.String,
      enabled: Schema.Boolean,
    }),
  ),
  kinds: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
})

/** Every device and every enabled, non-heartbeat alert channel. A lasso without Web Push still lists its channels. */
export const LoadTargets = Command.make("settings/LoadTestTargets", {}, () =>
  Effect.promise(async () => {
    const [push, channels] = await Promise.all([loadPush(), request("GET", "/api/alerts/channels")])
    if (!channels.ok) return M.FailedLoad({ reason: channels.reason })
    if (!push.ok && !push.absent) return M.FailedLoad({ reason: push.reason })
    try {
      const read = Schema.decodeUnknownSync(ChannelsAnswer)(channels.body)
      const label = (id: string) => read.kinds.find((one) => one.id === id)?.label ?? id
      return M.Loaded({
        targets: [
          ...(push.ok ? push.value.devices : []).map((d) => ({
            key: `device:${d.id}`,
            name: d.name,
            kind: "Push device",
          })),
          ...read.channels
            .filter((c) => c.enabled && c.kind !== "heartbeat")
            .map((c) => ({ key: `channel:${c.id}`, name: c.name, kind: label(c.kind) })),
        ],
      })
    } catch {
      return M.FailedLoad({ reason: "lasso's answer made no sense" })
    }
  }),
)

/** Sends one test through the target's own test route and says whether it went. */
export const TestTarget = Command.make(
  "settings/TestTarget",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.promise(async () => {
      const [kind, id = ""] = key.split(/:(.*)/s)
      if (kind === "device") {
        const answer = await testDevice(id)
        return M.Tested({
          key,
          error: !answer.ok
            ? answer.reason
            : answer.value === 0
              ? "the push service did not take it; turn notifications off and on again on that device"
              : null,
        })
      }
      const answer = await request("POST", `/api/alerts/channels/${encodeURIComponent(id)}/test`)
      if (!answer.ok) return M.Tested({ key, error: answer.reason })
      const out = answer.body as { ok?: boolean; error?: string }
      return M.Tested({ key, error: out.ok ? null : (out.error ?? "it did not go") })
    }),
)

const Model = Schema.Struct({
  targets: Schema.NullOr(Schema.Array(Target)),
  error: Schema.NullOr(Schema.String),
  results: Schema.Record(Schema.String, Result),
})

const resultView = <M>(h: Html.H<M>, result: Result | undefined) => {
  switch (result?.state) {
    case "sending":
      return State(h, "starting", "Sending…")
    case "sent":
      return State(h, "running", "Sent")
    case "failed":
      return h.span
        .class("state inline-flex items-start gap-2 text-13 wrap-anywhere")
        .children(State(h, "error", "Failed:"), result.reason)
    default:
      return h.span.class("text-13 text-muted").children("Not tested")
  }
}

/**
 * Settings › Notifications › Send a test notification: every push device and
 * every enabled alert channel, each with its own test and the answer on its
 * row, and one button that tests them all at once. A test goes through the
 * same route as the per-device and per-channel tests further down.
 */
export const TestNotificationsPanel = Html.component({
  name: "TestNotificationsPanel",
  props: Schema.Struct({}),
  model: Model,
  message: TestNotificationsMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ targets: null, error: null, results: {} }).run(LoadTargets.make()),
  update: {
    Loaded: ($, { targets }) => $.evolve({ targets, error: null }),
    FailedLoad: ($, { reason }) => $.evolve({ error: reason }),
    ClickedTest: ($, { key }) =>
      $.model.results[key]?.state === "sending"
        ? $.model
        : $.evolve({
            results: { ...$.model.results, [key]: { state: "sending", reason: "" } },
          }).run(TestTarget.make({ key })),
    ClickedTestAll: ($) => {
      const targets = ($.model.targets ?? []).filter(
        (t) => $.model.results[t.key]?.state !== "sending",
      )
      if (targets.length === 0) return $.model
      const results = { ...$.model.results }
      for (const t of targets) results[t.key] = { state: "sending", reason: "" }
      return targets.reduce(
        (next, t) => next.run(TestTarget.make({ key: t.key })),
        $.evolve({ results }),
      )
    },
    Tested: ($, { key, error }) => {
      const results = {
        ...$.model.results,
        [key]:
          error === null
            ? { state: "sent" as const, reason: "" }
            : { state: "failed" as const, reason: error },
      }
      const done = Object.values(results).every((r) => r.state !== "sending")
      const failed = Object.values(results).filter((r) => r.state === "failed").length
      const next = $.evolve({ results })
      return done && Object.keys(results).length > 1
        ? next.emit(
            SettingsSectionEvents.Noticed({
              text:
                failed === 0
                  ? "Every test went."
                  : `${failed} of ${Object.keys(results).length} tests failed.`,
            }),
          )
        : next
    },
  },
  view: (h, model) => {
    const targets = model.targets
    const busy = Object.values(model.results).some((r) => r.state === "sending")
    return Panel(
      h,
      { title: "Send a test notification", hook: "notify-test" },
      Intro(
        h,
        "Sends a test through each of your devices and enabled alert channels now, and says on each row whether it went. Sent means the push service or the channel took it; your system can still hide it (Focus, Do Not Disturb).",
      ),
      model.error !== null && ErrorLine(h, model.error),
      targets === null
        ? model.error === null && Skeleton(h, { label: "Loading where tests can go…", rows: 2 })
        : targets.length === 0
          ? Empty(
              h,
              "Nowhere to send a test yet: turn on notifications for a browser below, or add an alert channel.",
            )
          : h.div.class("flex flex-col gap-3").children(
              Table(h, {
                hook: "notify-test-targets",
                label: "Test targets",
                rowHeader: true,
                stack: true,
                columns: [
                  { label: "Name" },
                  { label: "Kind" },
                  { label: "Result", wrap: true },
                  { label: "Actions", hidden: true },
                ],
                rows: targets.map((t) => ({
                  key: t.key,
                  cells: [
                    h.span.class("text-13 text-strong").children(t.name),
                    t.kind,
                    h.div.attr("role", "status").children(resultView(h, model.results[t.key])),
                    Button(h, {
                      kind: "link",
                      label: "Test",
                      ariaLabel: `Send a test to ${t.name}`,
                    })
                      .disabled(model.results[t.key]?.state === "sending")
                      .on("click", M.ClickedTest({ key: t.key })),
                  ],
                })),
              }),
              h.div.class("flex items-center gap-2").children(
                Button(h, {
                  kind: "primary",
                  label: busy ? "Sending…" : `Test all ${targets.length}`,
                  pending: busy,
                })
                  .disabled(busy)
                  .on("click", M.ClickedTestAll()),
              ),
            ),
    )
  },
})
