import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { botRoute, href } from "../routes.ts"
import { Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { List } from "../ui/Row.ts"
import { Table, Trunc } from "../ui/Table.ts"
import {
  AccessState,
  addAdmin,
  fixAccessApp,
  loadAccess,
  reconnectAccess,
  removeAdmin,
  saveSessionHours,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { AddForm, Confirm, Empty, ErrorLine, State } from "./parts.ts"

export const AccessSectionMessage = UiSchema.TaggedEnum({
  SucceededLoadAccess: { access: AccessState },
  FailedLoadAccess: { reason: Schema.String, absent: Schema.Boolean },
  ClickedReconnect: {},
  SucceededReconnectAccess: {},
  FailedReconnectAccess: { reason: Schema.String },
  UpdatedAdmin: { value: Schema.String },
  SubmittedAdmin: {},
  SucceededAddAdmin: { email: Schema.String },
  FailedAddAdmin: { reason: Schema.String },
  ClickedRemoveAdmin: { email: Schema.String },
  ClickedKeepAdmin: {},
  ClickedConfirmRemoveAdmin: { email: Schema.String },
  SucceededRemoveAdmin: { email: Schema.String },
  FailedRemoveAdmin: { reason: Schema.String },
  PickedSessionHours: { hours: Schema.Number },
  SucceededSaveSessionHours: { hours: Schema.Number },
  FailedSaveSessionHours: { reason: Schema.String },
  ClickedFixApp: { name: Schema.String },
  SucceededFixAccessApp: { name: Schema.String },
  FailedFixAccessApp: { reason: Schema.String },
})
export type AccessSectionMessage = typeof AccessSectionMessage.Type

const M = AccessSectionMessage

export const LoadAccess = Command.make("settings/LoadAccess", {}, () =>
  Effect.promise(async () => {
    const answer = await loadAccess()
    return answer.ok
      ? M.SucceededLoadAccess({ access: answer.value })
      : M.FailedLoadAccess({ reason: answer.reason, absent: answer.absent })
  }),
)

export const ReconnectAccess = Command.make("settings/ReconnectAccess", {}, () =>
  Effect.promise(async () => {
    const answer = await reconnectAccess()
    return answer.ok
      ? M.SucceededReconnectAccess()
      : M.FailedReconnectAccess({ reason: answer.reason })
  }),
)

export const AddAdmin = Command.make(
  "settings/AddAdmin",
  { args: { email: Schema.String } },
  ({ email }) =>
    Effect.promise(async () => {
      const answer = await addAdmin(email)
      return answer.ok
        ? M.SucceededAddAdmin({ email })
        : M.FailedAddAdmin({ reason: answer.reason })
    }),
)

export const RemoveAdmin = Command.make(
  "settings/RemoveAdmin",
  { args: { email: Schema.String } },
  ({ email }) =>
    Effect.promise(async () => {
      const answer = await removeAdmin(email)
      return answer.ok
        ? M.SucceededRemoveAdmin({ email })
        : M.FailedRemoveAdmin({ reason: answer.reason })
    }),
)

export const SaveSessionHours = Command.make(
  "settings/SaveSessionHours",
  { args: { hours: Schema.Number } },
  ({ hours }) =>
    Effect.promise(async () => {
      const answer = await saveSessionHours(hours)
      return answer.ok
        ? M.SucceededSaveSessionHours({ hours })
        : M.FailedSaveSessionHours({ reason: answer.reason })
    }),
)

export const FixAccessApp = Command.make(
  "settings/FixAccessApp",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await fixAccessApp(name)
      return answer.ok
        ? M.SucceededFixAccessApp({ name })
        : M.FailedFixAccessApp({ reason: answer.reason })
    }),
)

const AccessSectionModel = Schema.Struct({
  /** Null until the server has answered. */
  access: Schema.NullOr(AccessState),
  /** The server has no front door to report yet. */
  absent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  admin: Schema.String,
  /** The admin whose removal waits for a second press. */
  confirming: Schema.NullOr(Schema.String),
})

const emailShape = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const sessionChoices: ReadonlyArray<readonly [number, string]> = [
  [24, "1 day"],
  [168, "7 days"],
  [720, "30 days"],
]

/**
 * Settings › Access: lasso's own front door, Cloudflare Access. The
 * connection and its API token, the public hostname and the bot path, the
 * admins, how long a bot's client stays signed in, and the Access
 * application lasso keeps for each bot, with a fix for one that drifted.
 */
export const AccessSection = Html.component({
  name: "AccessSection",
  model: AccessSectionModel,
  message: AccessSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ access: null, absent: false, error: null, admin: "", confirming: null }).run(
      LoadAccess.make(),
    ),
  update: {
    SucceededLoadAccess: ($, { access }) => $.evolve({ access, absent: false }),
    FailedLoadAccess: ($, { reason, absent }) =>
      $.evolve({ absent, error: absent ? null : reason }),
    ClickedReconnect: ($) => $.evolve({ error: null }).run(ReconnectAccess.make()),
    SucceededReconnectAccess: ($) =>
      $.run(LoadAccess.make()).emit(
        SettingsSectionEvents.Noticed({ text: "Checked the Cloudflare connection again" }),
      ),
    FailedReconnectAccess: ($, { reason }) => $.evolve({ error: reason }),
    UpdatedAdmin: ($, { value }) => $.evolve({ admin: value }),
    SubmittedAdmin: ($) => {
      const value = $.model.admin.trim()
      return emailShape.test(value)
        ? $.evolve({ error: null }).run(AddAdmin.make({ email: value }))
        : $.model
    },
    SucceededAddAdmin: ($, { email }) =>
      $.evolve({ admin: "" })
        .run(LoadAccess.make())
        .emit(SettingsSectionEvents.Noticed({ text: `Added ${email} as an admin` })),
    FailedAddAdmin: ($, { reason }) => $.evolve({ error: reason }),
    ClickedRemoveAdmin: ($, { email }) => $.evolve({ confirming: email }),
    ClickedKeepAdmin: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemoveAdmin: ($, { email }) =>
      $.evolve({ confirming: null, error: null }).run(RemoveAdmin.make({ email })),
    SucceededRemoveAdmin: ($, { email }) =>
      $.run(LoadAccess.make()).emit(
        SettingsSectionEvents.Noticed({ text: `${email} is no longer an admin` }),
      ),
    FailedRemoveAdmin: ($, { reason }) => $.evolve({ error: reason }),
    PickedSessionHours: ($, { hours }) =>
      $.evolve({ error: null }).run(SaveSessionHours.make({ hours })),
    SucceededSaveSessionHours: ($, { hours }) =>
      $.run(LoadAccess.make()).emit(
        SettingsSectionEvents.Noticed({
          text: `Clients stay signed in for ${sessionChoices.find(([h]) => h === hours)?.[1] ?? `${hours} hours`}`,
        }),
      ),
    // The picker goes back to what the server holds.
    FailedSaveSessionHours: ($, { reason }) => $.evolve({ error: reason }).run(LoadAccess.make()),
    ClickedFixApp: ($, { name }) => $.evolve({ error: null }).run(FixAccessApp.make({ name })),
    SucceededFixAccessApp: ($, { name }) =>
      $.run(LoadAccess.make()).emit(
        SettingsSectionEvents.Noticed({ text: `Set ${name}'s Access application back in step` }),
      ),
    FailedFixAccessApp: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const access = model.access
    const errorLine = model.error !== null && ErrorLine(h, model.error)
    if (access === null) {
      return PanelStack(
        h,
        Panel(
          h,
          { title: "Cloudflare" },
          errorLine,
          model.absent
            ? Empty(
                h,
                "Not available yet: this lasso does not manage its Cloudflare Access front door.",
                true,
              )
            : model.error === null && Empty(h, "Reading the front door…"),
        ),
      )
    }
    const mono = (text: string) => h.span.class("font-mono text-12 text-strong").children(text)
    const draft = model.admin.trim()
    const choices = sessionChoices.some(([hours]) => hours === access.sessionHours)
      ? sessionChoices
      : [...sessionChoices, [access.sessionHours, `${access.sessionHours} hours`] as const]
    return PanelStack(
      h,
      errorLine,
      Panel(
        h,
        { title: "Cloudflare" },
        Form(
          h,
          FormRow(h, { label: "Team domain" }, mono(access.team)),
          FormRow(h, { label: "Account" }, access.account),
          FormRow(
            h,
            { label: "API token" },
            h.span
              .class("inline-status flex flex-wrap items-center gap-x-3 gap-y-1")
              .children(
                State(
                  h,
                  access.connected ? "running" : "error",
                  access.connected ? "connected · can manage Access apps" : "not connected",
                ),
                Button(h, { label: "Reconnect" }).on("click", M.ClickedReconnect()),
              ),
          ),
          FormRow(h, { label: "Public hostname" }, mono(access.hostname)),
          FormRow(
            h,
            { label: "Bot path" },
            h.span.children(
              mono("/b/<bot>/"),
              h.span.class("text-muted").children(" · each bot behind its own Access app"),
            ),
          ),
        ),
      ),
      Panel(
        h,
        {
          title: "Admins",
          description:
            "Admins reach everything. Everyone else is a bot's client, set in that bot's Setup.",
        },
        List(
          h,
          { hook: "plain-list", divided: true, label: "Admins" },
          ...access.admins.map((one) =>
            h.li
              .key(one)
              .class(
                "plain-row flex min-h-row flex-wrap items-center gap-x-3 gap-y-1 py-1 first:pt-0",
              )
              .children(
                mono(one),
                Tag(h, "admin"),
                model.confirming === one
                  ? h.span.class("ml-auto").children(
                      Confirm(h, {
                        question: `Remove ${one} as an admin?`,
                        yes: "Remove",
                        confirm: M.ClickedConfirmRemoveAdmin({ email: one }),
                        no: "Keep",
                        cancel: M.ClickedKeepAdmin(),
                      }),
                    )
                  : access.admins.length <= 1
                    ? h.span
                        .class("ml-auto text-12 text-muted")
                        .children("The last admin cannot be removed")
                    : h.span.class("ml-auto").children(
                        Button(h, {
                          kind: "link",
                          label: "Remove",
                          ariaLabel: `Remove ${one}`,
                        }).on("click", M.ClickedRemoveAdmin({ email: one })),
                      ),
              ),
          ),
        ),
        AddForm(
          h,
          { label: "Add an admin", for: h.id("admin"), submit: M.SubmittedAdmin() },
          h.input
            .id(h.id("admin"))
            .class(fieldClass("flex-1"))
            .attr("type", "email")
            .attr("autocomplete", "off")
            .attr("placeholder", "name@example.com")
            .value(model.admin)
            .on("input", ({ value }) => M.UpdatedAdmin({ value })),
          Button(h, { label: "Add admin", type: "submit" }).disabled(!emailShape.test(draft)),
        ),
      ),
      Panel(
        h,
        { title: "Client sessions" },
        Form(
          h,
          FormRow(
            h,
            { label: "Stay signed in for", for: h.id("hours") },
            h.select
              .id(h.id("hours"))
              .class(fieldClass("field-inline max-w-field"))
              .value(String(access.sessionHours))
              .on("change", ({ value }) => M.PickedSessionHours({ hours: Number(value) }))
              .children(
                choices.map(([hours, label]) =>
                  h.option.key(String(hours)).attr("value", String(hours)).children(label),
                ),
              ),
          ),
        ),
      ),
      Panel(
        h,
        {
          title: "Access applications",
          description: "Lasso creates one per bot and keeps it in step.",
        },
        access.bots.length === 0
          ? Empty(h, "No bots, so no applications.")
          : Table(h, {
              label: "Access applications",
              rowHeader: true,
              columns: [
                { label: "Bot" },
                { label: "Application" },
                { label: "Path" },
                { label: "Clients", num: true },
                { label: "Status" },
              ],
              rows: access.bots.map((bot) => ({
                key: bot.name,
                cells: [
                  h.a
                    .class("text-strong hover:text-accent")
                    .attr("href", href(botRoute(bot.name, "setup")))
                    .children(bot.name),
                  Trunc(h, bot.app, "font-mono text-12"),
                  Trunc(h, `${access.hostname}/b/${bot.name}/`, "font-mono text-12"),
                  bot.clients === undefined ? "" : String(bot.clients),
                  bot.drifted
                    ? h.span
                        .class("state inline-flex items-center gap-2 whitespace-nowrap text-bad")
                        .children(
                          "drifted",
                          Button(h, {
                            kind: "link",
                            label: "Fix",
                            ariaLabel: `Fix ${bot.name}'s application`,
                          }).on("click", M.ClickedFixApp({ name: bot.name })),
                        )
                    : State(h, "running", "in step"),
                ],
              })),
            }),
      ),
    )
  },
})
