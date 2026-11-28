import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { botRoute, href } from "../routes.ts"
import { Mark } from "../ui.ts"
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
    const errorLine =
      model.error !== null &&
      h.p.class("hint text-error").attr("role", "alert").children(model.error)
    if (access === null) {
      return h.div
        .class("settings-body")
        .children(
          h.section
            .class("setup-section")
            .children(
              h.div
                .class("section-head")
                .children(h.h2.class("section-label").children("Cloudflare")),
              errorLine,
              model.absent
                ? h.p
                    .class("empty")
                    .attr("role", "status")
                    .children(
                      "Not available yet: this lasso does not manage its Cloudflare Access front door.",
                    )
                : model.error === null && h.p.class("empty").children("Reading the front door…"),
            ),
        )
    }
    const row = (
      term: string,
      value: Html.Element<AccessSectionMessage, never, any, any, any> | string,
    ) => h.div.class("dl-row").children(h.dt.children(term), h.dd.children(value))
    const draft = model.admin.trim()
    const choices = sessionChoices.some(([hours]) => hours === access.sessionHours)
      ? sessionChoices
      : [...sessionChoices, [access.sessionHours, `${access.sessionHours} hours`] as const]
    return h.div.class("settings-body").children(
      errorLine,
      h.section
        .class("setup-section")
        .children(
          h.div.class("section-head").children(h.h2.class("section-label").children("Cloudflare")),
          h.dl
            .class("dl")
            .children(
              row("Team domain", h.span.class("mono").children(access.team)),
              row("Account", access.account),
              row(
                "API token",
                h.span
                  .class("inline-status")
                  .children(
                    h.span
                      .class("state")
                      .children(
                        Mark(h, access.connected ? "running" : "error"),
                        access.connected ? "connected · can manage Access apps" : "not connected",
                      ),
                    h.button
                      .class("button button-small button-quiet")
                      .attr("type", "button")
                      .on("click", M.ClickedReconnect())
                      .children("Reconnect"),
                  ),
              ),
              row("Public hostname", h.span.class("mono").children(access.hostname)),
              row(
                "Bot path",
                h.span.children(
                  h.span.class("mono").children("/b/<bot>/"),
                  h.span.class("muted").children(" · each bot behind its own Access app"),
                ),
              ),
            ),
        ),
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Admins"),
            h.span
              .class("muted small")
              .children(
                "Admins reach everything. Everyone else is a bot's client, set in that bot's Setup.",
              ),
          ),
        h.ul
          .class("plain-list")
          .attr("aria-label", "Admins")
          .children(
            access.admins.map((one) =>
              h.li
                .key(one)
                .class("plain-row")
                .children(
                  h.span.class("mono").children(one),
                  h.span.class("tag").children("admin"),
                  model.confirming === one
                    ? h.span.class("inline-confirm").children(
                        `Remove ${one} as an admin?`,
                        h.button
                          .class("button button-small button-primary")
                          .attr("type", "button")
                          .on("click", M.ClickedConfirmRemoveAdmin({ email: one }))
                          .children("Remove"),
                        h.button
                          .class("button button-small button-quiet")
                          .attr("type", "button")
                          .on("click", M.ClickedKeepAdmin())
                          .children("Keep"),
                      )
                    : access.admins.length <= 1
                      ? h.span.class("muted small").children("The last admin cannot be removed")
                      : h.button
                          .class("link-button")
                          .attr("type", "button")
                          .attr("aria-label", `Remove ${one}`)
                          .on("click", M.ClickedRemoveAdmin({ email: one }))
                          .children("Remove"),
                ),
            ),
          ),
        h.form
          .class("inline-form")
          .attr("novalidate", "")
          .on("submit", M.SubmittedAdmin(), { preventDefault: true })
          .children(
            h.label.class("field-label").attr("for", h.id("admin")).children("Add an admin"),
            h.div.class("inline-form-row").children(
              h.input
                .id(h.id("admin"))
                .class("field")
                .attr("type", "email")
                .attr("autocomplete", "off")
                .attr("placeholder", "name@example.com")
                .value(model.admin)
                .on("input", ({ value }) => M.UpdatedAdmin({ value })),
              h.button
                .class("button")
                .attr("type", "submit")
                .disabled(!emailShape.test(draft))
                .children("Add admin"),
            ),
          ),
      ),
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(h.h2.class("section-label").children("Client sessions")),
        h.dl.class("dl").children(
          h.div.class("dl-row").children(
            h.dt.children(h.label.attr("for", h.id("hours")).children("Stay signed in for")),
            h.dd.children(
              h.select
                .id(h.id("hours"))
                .class("field field-inline")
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
      ),
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Access applications"),
            h.span.class("muted small").children("Lasso creates one per bot and keeps it in step."),
          ),
        access.bots.length === 0
          ? h.p.class("empty").children("No bots, so no applications.")
          : h.div.class("table-wrap").children(
              h.table
                .class("table")
                .attr("aria-label", "Access applications")
                .children(
                  h.thead.children(
                    h.tr.children(
                      h.th.attr("scope", "col").children("Bot"),
                      h.th.attr("scope", "col").children("Application"),
                      h.th.attr("scope", "col").children("Path"),
                      h.th.attr("scope", "col").class("num").children("Clients"),
                      h.th.attr("scope", "col").children("Status"),
                    ),
                  ),
                  h.tbody.children(
                    access.bots.map((bot) =>
                      h.tr.key(bot.name).children(
                        h.th
                          .attr("scope", "row")
                          .children(
                            h.a.attr("href", href(botRoute(bot.name, "setup"))).children(bot.name),
                          ),
                        h.td.class("mono small").children(bot.app),
                        h.td.class("mono small").children(`${access.hostname}/b/${bot.name}/`),
                        h.td
                          .class("num")
                          .children(bot.clients === undefined ? "" : String(bot.clients)),
                        h.td.children(
                          bot.drifted
                            ? h.span.class("state text-error").children(
                                "drifted ",
                                h.button
                                  .class("link-button")
                                  .attr("type", "button")
                                  .attr("aria-label", `Fix ${bot.name}'s application`)
                                  .on("click", M.ClickedFixApp({ name: bot.name }))
                                  .children("Fix"),
                              )
                            : h.span.class("state").children(Mark(h, "running"), "in step"),
                        ),
                      ),
                    ),
                  ),
                ),
            ),
      ),
    )
  },
})
