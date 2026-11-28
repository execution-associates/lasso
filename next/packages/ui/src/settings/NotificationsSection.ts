import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { agoLong } from "../domain/time.ts"
import { Mark } from "../ui.ts"
import { loadPush, PushState, removeDevice, testPush } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"

export const NotificationsSectionMessage = UiSchema.TaggedEnum({
  SucceededLoadPush: { push: PushState },
  FailedLoadPush: { reason: Schema.String, absent: Schema.Boolean },
  ClickedRemoveDevice: { id: Schema.String },
  SucceededRemoveDevice: { id: Schema.String },
  FailedRemoveDevice: { reason: Schema.String },
  ClickedSendTest: {},
  SucceededTestPush: { sent: Schema.NullOr(Schema.Number) },
  FailedTestPush: { reason: Schema.String },
})
export type NotificationsSectionMessage = typeof NotificationsSectionMessage.Type

export const LoadPush = Command.make("settings/LoadPush", {}, () =>
  Effect.promise(async () => {
    const answer = await loadPush()
    return answer.ok
      ? NotificationsSectionMessage.SucceededLoadPush({ push: answer.value })
      : NotificationsSectionMessage.FailedLoadPush({ reason: answer.reason, absent: answer.absent })
  }),
)

export const RemoveDevice = Command.make(
  "settings/RemoveDevice",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await removeDevice(id)
      return answer.ok
        ? NotificationsSectionMessage.SucceededRemoveDevice({ id })
        : NotificationsSectionMessage.FailedRemoveDevice({ reason: answer.reason })
    }),
)

export const TestPush = Command.make("settings/TestPush", {}, () =>
  Effect.promise(async () => {
    const answer = await testPush()
    return answer.ok
      ? NotificationsSectionMessage.SucceededTestPush({ sent: answer.value })
      : NotificationsSectionMessage.FailedTestPush({ reason: answer.reason })
  }),
)

const NotificationsSectionProps = Schema.Struct({
  /** The clock "added … ago" reads. */
  now: Schema.Number,
})

const NotificationsSectionModel = Schema.Struct({
  /** Null until the server has answered. */
  push: Schema.NullOr(PushState),
  /** The server has no Web Push yet. */
  absent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  testing: Schema.Boolean,
})

/** Settings › Notifications: this lasso's Web Push key, the admin's devices, and a test. */
export const NotificationsSection = Html.component({
  name: "NotificationsSection",
  props: NotificationsSectionProps,
  model: NotificationsSectionModel,
  message: NotificationsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ push: null, absent: false, error: null, testing: false }).run(LoadPush.make()),
  update: {
    SucceededLoadPush: ($, { push }) => $.evolve({ push, absent: false }),
    FailedLoadPush: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    ClickedRemoveDevice: ($, { id }) => $.evolve({ error: null }).run(RemoveDevice.make({ id })),
    SucceededRemoveDevice: ($, { id }) => {
      const name = $.model.push?.devices.find((device) => device.id === id)?.name ?? "the device"
      return $.run(LoadPush.make()).emit(SettingsSectionEvents.Noticed({ text: `Removed ${name}` }))
    },
    FailedRemoveDevice: ($, { reason }) => $.evolve({ error: reason }),
    ClickedSendTest: ($) =>
      $.model.testing ? $.model : $.evolve({ testing: true, error: null }).run(TestPush.make()),
    SucceededTestPush: ($, { sent }) =>
      $.evolve({ testing: false }).emit(
        SettingsSectionEvents.Noticed({
          text:
            sent === null
              ? "Sent a test notification"
              : sent === 1
                ? "Sent a test to one device"
                : `Sent a test to ${sent} devices`,
        }),
      ),
    FailedTestPush: ($, { reason }) => $.evolve({ testing: false, error: reason }),
  },
  view: (h, model) => {
    const push = model.push
    return h.div.class("settings-body").children(
      h.section.class("setup-section").children(
        h.div.class("section-head").children(
          h.h2.class("section-label").children("Web Push"),
          push !== null &&
            h.button
              .class("button button-small")
              .attr("type", "button")
              .disabled(push.devices.length === 0 || model.testing)
              .on("click", NotificationsSectionMessage.ClickedSendTest())
              .children(model.testing ? "Sending…" : "Send a test"),
        ),
        model.error !== null &&
          h.p.class("hint text-error").attr("role", "alert").children(model.error),
        model.absent
          ? h.p
              .class("empty")
              .attr("role", "status")
              .children("Not available yet: this lasso does not send Web Push.")
          : push === null
            ? model.error === null && h.p.class("empty").children("Reading the devices…")
            : [
                h.dl
                  .class("dl")
                  .children(
                    h.div
                      .class("dl-row")
                      .children(
                        h.dt.children("Push key"),
                        h.dd.children(
                          h.span
                            .class("state")
                            .children(
                              Mark(h, push.key ? "running" : "error"),
                              push.key ? "this lasso's key is set; it never changes" : "missing",
                            ),
                        ),
                      ),
                  ),
                h.p
                  .class("section-intro")
                  .children(
                    "Your devices. A client's device gets push only for their bot, and is not listed here.",
                  ),
                push.devices.length === 0
                  ? h.p
                      .class("empty")
                      .children("No devices yet. Open lasso on a phone and allow notifications.")
                  : h.ul
                      .class("plain-list")
                      .attr("aria-label", "Devices")
                      .children(
                        push.devices.map((device) =>
                          h.li
                            .key(device.id)
                            .class("plain-row")
                            .children(
                              h.span.children(device.name),
                              h.span
                                .class("muted small")
                                .children(`added ${agoLong(h.props.now, device.added_at)}`),
                              h.button
                                .class("link-button")
                                .attr("type", "button")
                                .attr("aria-label", `Remove ${device.name}`)
                                .on(
                                  "click",
                                  NotificationsSectionMessage.ClickedRemoveDevice({
                                    id: device.id,
                                  }),
                                )
                                .children("Remove"),
                            ),
                        ),
                      ),
              ],
      ),
    )
  },
})
