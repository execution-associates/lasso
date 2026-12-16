import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { type KindDef, notifyKinds } from "../domain/notify.ts"
import type { Kinds } from "@lasso/protocol"
import {
  allowNotifications,
  desktopKinds,
  isDesktop,
  notificationPermission,
  openNotificationSettings,
  raise,
  saveDesktopKinds,
} from "../desktop.ts"
import { remember, remembered } from "../storage.ts"
import { Button } from "../ui/Button.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import {
  addDevice,
  loadPush,
  type PushDevice,
  PushState,
  removeDevice,
  saveKinds,
  testDevice,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Empty, ErrorLine, State } from "./parts.ts"

export const NotificationsSectionMessage = UiSchema.TaggedEnum({
  SucceededLoadPush: { push: PushState, here: Schema.NullOr(Schema.String) },
  FailedLoadPush: { reason: Schema.String, absent: Schema.Boolean },
  ToggledKind: { device: Schema.String, kind: Schema.String },
  SavedKinds: { reason: Schema.NullOr(Schema.String) },
  ClickedRemoveDevice: { id: Schema.String },
  SucceededRemoveDevice: { id: Schema.String },
  ClickedSendTest: { id: Schema.String },
  CompletedTest: { name: Schema.String, reason: Schema.NullOr(Schema.String) },
  ClickedTurnOn: {},
  TurnedOn: { device: Schema.NullOr(Schema.Any), reason: Schema.NullOr(Schema.String) },
  CompletedDesktopTest: { allowed: Schema.Boolean },
  CheckedDesktop: { blocked: Schema.Boolean },
  ClickedOpenSettings: {},
  OpenedSettings: { opened: Schema.Boolean },
  Failed: { reason: Schema.String },
})
export type NotificationsSectionMessage = typeof NotificationsSectionMessage.Type
const M = NotificationsSectionMessage

/** Which device this browser is: the id the server gave its subscription, kept per browser. */
const hereKey = "lasso.push.device"

export const LoadPush = Command.make("settings/LoadPush", {}, () =>
  Effect.promise(async () => {
    const answer = await loadPush()
    return answer.ok
      ? M.SucceededLoadPush({ push: answer.value, here: remembered(hereKey) })
      : M.FailedLoadPush({ reason: answer.reason, absent: answer.absent })
  }),
)

/** The desktop app's column: kept on this computer, not on the server (desktop.ts). */
const desktopId = "desktop"

export const TestDesktop = Command.make("settings/TestDesktop", {}, () =>
  Effect.promise(async () => {
    const allowed = await allowNotifications()
    if (allowed) await raise({ title: "lasso", body: "Notifications reach this app." })
    return M.CompletedDesktopTest({ allowed })
  }),
)

/** Whether the system has notifications for the app turned off. */
export const CheckDesktop = Command.make("settings/CheckDesktop", {}, () =>
  Effect.promise(async () =>
    M.CheckedDesktop({ blocked: (await notificationPermission()) === "blocked" }),
  ),
)

export const OpenSettings = Command.make("settings/OpenNotificationSettings", {}, () =>
  Effect.promise(async () => M.OpenedSettings({ opened: await openNotificationSettings() })),
)

/** What the system's settings are called, for the words around "This app". */
const system = (): string =>
  /Mac OS X/.test(navigator.userAgent)
    ? "macOS"
    : /Windows/.test(navigator.userAgent)
      ? "Windows"
      : "the system"

const blockedText = (): string =>
  system() === "macOS"
    ? "macOS blocks Lasso's notifications. Turn on Allow Notifications in System Settings › Notifications › Lasso."
    : `${system()} blocks Lasso's notifications. Allow them in its notification settings.`

export const SaveKinds = Command.make(
  "settings/SaveKinds",
  { args: { id: Schema.String, kinds: Schema.Record(Schema.String, Schema.Boolean) } },
  ({ id, kinds }) =>
    Effect.promise(async () => {
      const answer = await saveKinds(id, kinds)
      return M.SavedKinds({ reason: answer.ok ? null : answer.reason })
    }),
)

export const RemoveDevice = Command.make(
  "settings/RemoveDevice",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await removeDevice(id)
      return answer.ok ? M.SucceededRemoveDevice({ id }) : M.Failed({ reason: answer.reason })
    }),
)

export const TestDevice = Command.make(
  "settings/TestDevice",
  { args: { id: Schema.String, name: Schema.String } },
  ({ id, name }) =>
    Effect.promise(async () => {
      const answer = await testDevice(id)
      return M.CompletedTest({
        name,
        reason: !answer.ok
          ? answer.reason
          : answer.value === 0
            ? "the push service did not take it; turn notifications off and on again on that device"
            : null,
      })
    }),
)

const base64url = (text: string): Uint8Array<ArrayBuffer> => {
  const padded = text
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(text.length / 4) * 4, "=")
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)) as Uint8Array<ArrayBuffer>
}

/** What this browser is, in a few words, for the device's name. */
const browserName = (): string => {
  const agent = navigator.userAgent
  const browser = /Firefox\//.test(agent)
    ? "Firefox"
    : /Edg\//.test(agent)
      ? "Edge"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "A browser"
  const system = /iPhone|iPad/.test(agent)
    ? "iPhone"
    : /Android/.test(agent)
      ? "Android"
      : /Mac OS X/.test(agent)
        ? "Mac"
        : /Windows/.test(agent)
          ? "Windows"
          : "Linux"
  return `${browser} on ${system}`
}

/**
 * Turns on Web Push here: asks the person, registers lasso's service worker,
 * subscribes with the server's key and gives the subscription to the server.
 */
export const TurnOnPush = Command.make(
  "settings/TurnOnPush",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.promise(async () => {
      try {
        const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
        const standalone =
          window.matchMedia?.("(display-mode: standalone)").matches === true ||
          (navigator as { standalone?: boolean }).standalone === true
        if (
          !("serviceWorker" in navigator) ||
          !("PushManager" in window) ||
          !("Notification" in window)
        ) {
          return M.TurnedOn({
            device: null,
            reason:
              ios && !standalone
                ? "On iPhone and iPad, notifications work only from lasso added to the Home Screen: Share, then Add to Home Screen, and turn them on there."
                : "This browser cannot take Web Push notifications.",
          })
        }
        const permission = await Notification.requestPermission()
        if (permission !== "granted") {
          return M.TurnedOn({
            device: null,
            reason:
              permission === "denied"
                ? "Notifications are blocked for this site. Allow them in the browser's site settings, then turn them on again."
                : "Notifications were not allowed.",
          })
        }
        // A registration is not yet an active worker, and subscribing needs one:
        // wait for the worker that controls this page to be ready.
        await navigator.serviceWorker.register("/sw.js")
        const registration = await navigator.serviceWorker.ready
        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64url(key),
        })
        const answer = await addDevice(subscription.toJSON(), browserName())
        if (!answer.ok) return M.TurnedOn({ device: null, reason: answer.reason })
        remember(hereKey, answer.value.id)
        return M.TurnedOn({ device: answer.value, reason: null })
      } catch (error) {
        return M.TurnedOn({
          device: null,
          reason: error instanceof Error ? error.message : "could not subscribe",
        })
      }
    }),
)

const NotificationsSectionProps = Schema.Struct({
  /** The clock "added …" reads. */
  now: Schema.Number,
})

const NotificationsSectionModel = Schema.Struct({
  /** Null until the server has answered. */
  push: Schema.NullOr(PushState),
  /** The device this browser is, when it is one. */
  here: Schema.NullOr(Schema.String),
  /** The server has no Web Push yet. */
  absent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  turningOn: Schema.Boolean,
  /** The device a test is on its way to. */
  testing: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** In the desktop app: the kinds this computer takes; null in a browser. */
  desktop: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Boolean))),
  /** In the desktop app: the system has its notifications turned off. */
  blocked: Schema.optionalKey(Schema.Boolean),
})

const addedOn = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })

const meta = (device: PushDevice, blocked: boolean) =>
  device.id !== desktopId
    ? `added ${addedOn(device.added_at)}`
    : blocked
      ? `Blocked by ${system()}`
      : "on this computer"

/**
 * Settings › Notifications: kinds by devices. Each browser registered for Web
 * Push picks which kinds interrupt it; a table at desktop widths (rows are
 * kinds, columns devices), one section per device on a phone. Now shows
 * everything either way.
 */
export const NotificationsSection = Html.component({
  name: "NotificationsSection",
  props: NotificationsSectionProps,
  model: NotificationsSectionModel,
  message: NotificationsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => {
    const loading = $.set({
      push: null,
      here: null,
      absent: false,
      error: null,
      turningOn: false,
      desktop: isDesktop() ? desktopKinds() : null,
      blocked: false,
    }).run(LoadPush.make())
    return isDesktop() ? loading.run(CheckDesktop.make()) : loading
  },
  update: {
    SucceededLoadPush: ($, { push, here }) =>
      $.evolve({
        push,
        here: here !== null && push.devices.some((one) => one.id === here) ? here : null,
        absent: false,
      }),
    FailedLoadPush: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    // Shown at once, sent whole; a refusal reads the devices again.
    ToggledKind: ($, { device, kind }) => {
      const here = $.model.desktop ?? null
      if (device === desktopId && here !== null) {
        const kinds = { ...here, [kind]: here[kind] !== true }
        saveDesktopKinds(kinds as Kinds)
        return $.evolve({ desktop: kinds })
      }
      const push = $.model.push
      const one = push?.devices.find((each) => each.id === device)
      if (!push || !one) return $.model
      const kinds = { ...one.kinds, [kind]: one.kinds[kind] !== true }
      return $.evolve({
        error: null,
        push: {
          ...push,
          devices: push.devices.map((each) => (each.id === device ? { ...each, kinds } : each)),
        },
      }).run(SaveKinds.make({ id: device, kinds }))
    },
    SavedKinds: ($, { reason }) =>
      reason === null ? $.model : $.evolve({ error: reason }).run(LoadPush.make()),
    ClickedRemoveDevice: ($, { id }) => $.evolve({ error: null }).run(RemoveDevice.make({ id })),
    SucceededRemoveDevice: ($, { id }) => {
      const push = $.model.push
      const gone = push?.devices.find((one) => one.id === id)
      return $.evolve({
        push: push && { ...push, devices: push.devices.filter((one) => one.id !== id) },
        here: $.model.here === id ? null : $.model.here,
      }).emit(
        SettingsSectionEvents.Noticed({
          text: `Removed ${gone?.name ?? "the device"}. It gets no more notifications.`,
        }),
      )
    },
    ClickedSendTest: ($, { id }) => {
      if (id === desktopId) {
        return ($.model.testing ?? null) === null
          ? $.evolve({ error: null, testing: id }).run(TestDesktop.make())
          : $.model
      }
      const device = $.model.push?.devices.find((one) => one.id === id)
      return device && ($.model.testing ?? null) === null
        ? $.evolve({ error: null, testing: id }).run(TestDevice.make({ id, name: device.name }))
        : $.model
    },
    CompletedTest: ($, { name, reason }) =>
      reason === null
        ? $.evolve({ testing: null }).emit(
            SettingsSectionEvents.Noticed({
              // Taken by the push service is not shown: the system can still hide it.
              text: `Sent a test notification to ${name}. If nothing appears, check your system's notification settings for that browser (and Focus or Do Not Disturb).`,
            }),
          )
        : $.evolve({ error: reason, testing: null }),
    ClickedTurnOn: ($) => {
      const key = $.model.push?.public_key
      return key
        ? $.evolve({ turningOn: true, error: null }).run(TurnOnPush.make({ key }))
        : $.evolve({ error: "this lasso has no push key yet" })
    },
    TurnedOn: ($, { device, reason }) => {
      if (reason !== null || device === null) return $.evolve({ turningOn: false, error: reason })
      const added = device as PushDevice
      const push = $.model.push
      return $.evolve({
        turningOn: false,
        here: added.id,
        push: push && {
          ...push,
          devices: [...push.devices.filter((one) => one.id !== added.id), added],
        },
      }).emit(SettingsSectionEvents.Noticed({ text: "Notifications are on for this browser." }))
    },
    CheckedDesktop: ($, { blocked }) => $.evolve({ blocked }),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    // Settings may change while the page is away: the next test checks again.
    OpenedSettings: ($, { opened }) =>
      opened ? $.model : $.evolve({ error: "Could not open the notification settings." }),
    CompletedDesktopTest: ($, { allowed }) =>
      allowed
        ? $.evolve({ testing: null, blocked: false }).emit(
            SettingsSectionEvents.Noticed({
              text: "Sent a test notification to this app. If nothing appears, check your system's notification settings for Lasso (and Focus or Do Not Disturb).",
            }),
          )
        : $.evolve({ testing: null, blocked: true, error: blockedText() }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    // In the desktop app "This app" stands without Web Push on the server.
    const push =
      model.push ??
      ((model.desktop ?? null) !== null && model.absent ? { key: false, devices: [] } : null)
    const panel = {
      title: "Devices",
      description: "What interrupts each device. Now shows everything either way.",
      actions:
        push !== null && model.here === null && (model.desktop ?? null) === null
          ? [
              Button(h, {
                kind: "primary",
                label: model.turningOn ? "Turning on…" : "Turn on for this browser",
                pending: model.turningOn,
              }).on("click", M.ClickedTurnOn()),
            ]
          : [],
    }
    const error = model.error !== null && ErrorLine(h, model.error)
    if (push === null) {
      return PanelStack(
        h,
        Panel(
          h,
          panel,
          error,
          model.absent
            ? Empty(h, "Not available yet: this lasso does not send Web Push.", true)
            : model.error === null && Skeleton(h, { label: "Loading the devices…", rows: 2 }),
        ),
      )
    }
    const desktop = model.desktop ?? null
    const blocked = desktop !== null && model.blocked === true
    const metaClass = (device: PushDevice) =>
      device.id === desktopId && blocked ? "text-bad" : "text-muted"
    // The desktop app comes first: a device of this computer's, raised by the page.
    const devices: ReadonlyArray<PushDevice> = [
      ...(desktop === null
        ? []
        : [{ id: desktopId, name: "This app", added_at: 0, kinds: desktop }]),
      ...push.devices,
    ]
    const name = (device: PushDevice) =>
      device.id === model.here ? `This browser · ${device.name}` : device.name
    const muted = (text: string) => h.span.class("text-12 text-muted").children(text)
    const preview = (kind: KindDef) =>
      h.div
        .class(
          "notif-preview flex max-w-field items-start gap-2 rounded-surface border border-faint bg-surface-deep px-3 py-2",
        )
        .attr("aria-label", `Looks like: ${kind.preview.title}. ${kind.preview.body}`)
        .children(
          h.span
            .class(
              "notif-app grid size-6 flex-none place-items-center bg-accent font-display text-12 font-bold text-surface",
            )
            .attr("aria-hidden", "true")
            .children("L"),
          h.span
            .class("notif-text flex min-w-0 flex-col")
            .attr("aria-hidden", "true")
            .children(
              h.span
                .class("notif-title truncate-1 text-12 font-semibold text-strong")
                .children(kind.preview.title),
              h.span.class("notif-body text-12 text-ink").children(kind.preview.body),
            ),
        )
    const kindText = (kind: KindDef) =>
      h.span
        .class("flex min-w-0 flex-col")
        .children(
          h.span.class("notif-kind-label text-14 font-medium text-strong").children(kind.label),
          muted(kind.blurb),
        )
    const kindSwitch = (device: PushDevice, kind: KindDef) =>
      h.label.class("switch switch-bare relative inline-flex flex-none cursor-pointer").children(
        h.input
          .attr("type", "checkbox")
          .attr("role", "switch")
          .class("check-box switch-input peer absolute size-control opacity-0")
          .attr("aria-label", `${kind.label} on ${name(device)}`)
          .checked(device.kinds[kind.id] === true)
          .on("change", M.ToggledKind({ device: device.id, kind: kind.id })),
        h.span.class("switch-track").attr("aria-hidden", "true"),
      )
    const actions = (device: PushDevice, center: boolean) =>
      h.span.class("device-actions flex gap-3", center && "justify-center").children(
        Button(h, {
          kind: "link",
          label: model.testing === device.id ? "Sending…" : "Send a test",
          ariaLabel: `Send a test to ${name(device)}`,
          pending: model.testing === device.id,
        }).on("click", M.ClickedSendTest({ id: device.id })),
        device.id === desktopId &&
          blocked &&
          Button(h, {
            kind: "link",
            label: "Open settings",
            ariaLabel: `Open ${system()}'s notification settings for Lasso`,
          }).on("click", M.ClickedOpenSettings()),
        device.id !== desktopId &&
          Button(h, { kind: "link", label: "Remove", ariaLabel: `Remove ${name(device)}` }).on(
            "click",
            M.ClickedRemoveDevice({ id: device.id }),
          ),
      )
    const head = "font-mono text-11 font-normal tracking-label text-muted"
    return PanelStack(
      h,
      Panel(
        h,
        panel,
        error,
        devices.length === 0
          ? Empty(
              h,
              "No devices yet. Turn it on here, or open lasso on a phone and allow notifications.",
            )
          : h.div
              .class(
                "notif-grid-wrap table-wrap max-w-full overflow-x-auto @max-dialog/panel:hidden",
              )
              .children(
                h.table
                  .class("table notif-grid w-full table-fixed border-collapse text-13")
                  .children(
                    h.thead.children(
                      h.tr.class("border-b border-line").children(
                        h.th
                          .attr("scope", "col")
                          .class(head, "pb-2 pr-3 text-left align-bottom")
                          .children("Kind"),
                        devices.map((device) =>
                          h.th
                            .key(device.id)
                            .attr("scope", "col")
                            .class(
                              "notif-device w-device px-3 pb-2 align-bottom font-normal last:pr-0",
                            )
                            .attr("title", name(device))
                            .children(
                              h.div
                                .class("flex min-w-0 flex-col items-center gap-1")
                                .children(
                                  h.span
                                    .class(
                                      "notif-device-name w-full truncate-1 text-13 font-medium text-strong",
                                    )
                                    .children(name(device)),
                                  h.span
                                    .class(
                                      "notif-device-meta w-full truncate-1 text-12",
                                      metaClass(device),
                                    )
                                    .children(meta(device, blocked)),
                                  actions(device, true),
                                ),
                            ),
                        ),
                      ),
                    ),
                    h.tbody.class("divide-y divide-line").children(
                      notifyKinds.map((kind) =>
                        h.tr.key(kind.id).children(
                          h.th
                            .attr("scope", "row")
                            .class("notif-kind py-3 pr-3 text-left align-top font-normal")
                            .children(
                              h.div
                                .class("flex flex-col gap-2")
                                .children(kindText(kind), preview(kind)),
                            ),
                          devices.map((device) =>
                            h.td
                              .key(device.id)
                              .class("notif-cell px-3 py-3 text-center align-top last:pr-0")
                              .children(kindSwitch(device, kind)),
                          ),
                        ),
                      ),
                    ),
                  ),
              ),
        // In a narrow panel: a section per device.
        h.div.class("notif-phone hidden flex-col gap-6 @max-dialog/panel:flex").children(
          devices.map((device) =>
            h.section
              .key(device.id)
              .class("notif-phone-device flex min-w-0 flex-col gap-2")
              .attr("aria-label", name(device))
              .children(
                h.div
                  .class("notif-phone-head flex min-w-0 flex-col gap-1")
                  .children(
                    h.h3
                      .class("notif-device-name truncate-1 text-14 font-medium text-strong")
                      .children(name(device)),
                    h.span
                      .class("notif-device-meta truncate-1 text-12", metaClass(device))
                      .children(meta(device, blocked)),
                    actions(device, false),
                  ),
                h.ul
                  .class("plain-list flex flex-col divide-y divide-line border-t border-line")
                  .children(
                    notifyKinds.map((kind) =>
                      h.li
                        .key(kind.id)
                        .class("notif-phone-kind flex flex-col gap-2 py-3")
                        .children(
                          h.div
                            .class("notif-phone-label flex items-center gap-3")
                            .children(
                              h.span.class("min-w-0 flex-1").children(kindText(kind)),
                              kindSwitch(device, kind),
                            ),
                          preview(kind),
                        ),
                    ),
                  ),
              ),
          ),
        ),
        h.div
          .class("border-t border-line pt-3")
          .children(
            Form(
              h,
              FormRow(
                h,
                { label: "Push key" },
                State(
                  h,
                  push.key ? "running" : "error",
                  push.key ? "this lasso's key is set; it never changes" : "missing",
                ),
              ),
            ),
          ),
        Intro(h, "A client's device gets push only for their bot, and is not listed here."),
      ),
    )
  },
})
