// The parts of a bot's Setup that live in its folder and its Access app:
// people, MCP servers, skills and environment. Each reads its own endpoint,
// and says "not available yet" while the server answers 404.
import { Command, Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { agoLong } from "../domain/time.ts"
import { botRoute, href } from "../routes.ts"
import {
  BotEnvEntry,
  BotMcpServer,
  fixAccess,
  invitePerson,
  loadEnv,
  loadMcp,
  loadPeople,
  loadSkills,
  People,
  putEnv,
  removeEnv,
  removePerson,
  restartBot,
  revealEnv,
  Skill,
} from "./client.ts"
import { Mark, NotYet } from "./parts.ts"

/** How a section's read went: still reading, no such endpoint yet, refused, or here. */
const Reading = Schema.Literals(["reading", "absent", "failed", "ready"])

const emailShape = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const CopyText = Command.make("bot/CopyText", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(async () => {
    await globalThis.navigator?.clipboard?.writeText(text).catch(() => undefined)
    return Component.noop
  }),
)

// ===================================================================== People

export const BotPeopleMessage = UiSchema.TaggedEnum({
  SucceededLoadPeople: { people: People },
  FailedLoadPeople: { absent: Schema.Boolean, reason: Schema.String },
  UpdatedInvite: { value: Schema.String },
  SubmittedInvite: {},
  SucceededInvitePerson: { email: Schema.String },
  ClickedRemove: { email: Schema.String },
  ClickedCancelRemove: {},
  ClickedConfirmRemove: { email: Schema.String },
  SucceededRemovePerson: {},
  ClickedFix: {},
  SucceededFixAccess: {},
  FailedChange: { reason: Schema.String },
  ClickedCopy: { url: Schema.String },
})

export const LoadPeople = Command.make(
  "bot/LoadPeople",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const read = await loadPeople(bot)
      return read.ok
        ? BotPeopleMessage.SucceededLoadPeople({ people: read.value })
        : BotPeopleMessage.FailedLoadPeople({ absent: read.absent, reason: read.reason })
    }),
)

export const InvitePerson = Command.make(
  "bot/InvitePerson",
  { args: { bot: Schema.String, email: Schema.String } },
  ({ bot, email }) =>
    Effect.promise(async () => {
      const done = await invitePerson(bot, email)
      return done.ok
        ? BotPeopleMessage.SucceededInvitePerson({ email })
        : BotPeopleMessage.FailedChange({ reason: done.reason })
    }),
)

export const RemovePerson = Command.make(
  "bot/RemovePerson",
  { args: { bot: Schema.String, email: Schema.String } },
  ({ bot, email }) =>
    Effect.promise(async () => {
      const done = await removePerson(bot, email)
      return done.ok
        ? BotPeopleMessage.SucceededRemovePerson()
        : BotPeopleMessage.FailedChange({ reason: done.reason })
    }),
)

export const FixAccess = Command.make(
  "bot/FixAccess",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const done = await fixAccess(bot)
      return done.ok
        ? BotPeopleMessage.SucceededFixAccess()
        : BotPeopleMessage.FailedChange({ reason: done.reason })
    }),
)

/**
 * Who may use the bot. The admin is implicit; an invited person reaches
 * only this bot's chat, behind its own Access app, which lasso keeps in step
 * with this list.
 */
export const BotPeople = Html.component({
  name: "BotPeople",
  props: Schema.Struct({ bot: Schema.String, now: Schema.Number }),
  model: Schema.Struct({
    reading: Reading,
    people: Schema.NullOr(People),
    error: Schema.NullOr(Schema.String),
    invite: Schema.String,
    /** Who was just invited, to hand them the link. */
    invited: Schema.NullOr(Schema.String),
    removing: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
  }),
  message: BotPeopleMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      reading: "reading",
      people: null,
      error: null,
      invite: "",
      invited: null,
      removing: null,
      busy: false,
    }).run(LoadPeople.make({ bot: $.props.bot })),
  update: {
    SucceededLoadPeople: ($, { people }) => $.evolve({ reading: "ready", people }),
    FailedLoadPeople: ($, { absent, reason }) =>
      $.evolve({ reading: absent ? "absent" : "failed", error: reason }),
    UpdatedInvite: ($, { value }) => $.evolve({ invite: value }),
    SubmittedInvite: ($) => {
      const address = $.model.invite.trim().toLowerCase()
      return $.model.busy || !emailShape.test(address)
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            InvitePerson.make({ bot: $.props.bot, email: address }),
          )
    },
    SucceededInvitePerson: ($, { email: invited }) =>
      $.evolve({ busy: false, invite: "", invited }).run(LoadPeople.make({ bot: $.props.bot })),
    ClickedRemove: ($, { email: one }) => $.evolve({ removing: one }),
    ClickedCancelRemove: ($) => $.evolve({ removing: null }),
    ClickedConfirmRemove: ($, { email: one }) =>
      $.evolve({ busy: true, removing: null, error: null }).run(
        RemovePerson.make({ bot: $.props.bot, email: one }),
      ),
    SucceededRemovePerson: ($) =>
      $.evolve({ busy: false }).run(LoadPeople.make({ bot: $.props.bot })),
    ClickedFix: ($) =>
      $.evolve({ busy: true, error: null }).run(FixAccess.make({ bot: $.props.bot })),
    SucceededFixAccess: ($) => $.evolve({ busy: false }).run(LoadPeople.make({ bot: $.props.bot })),
    FailedChange: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedCopy: ($, { url }) => $.run(CopyText.make({ text: url })),
  },
  view: (h, model) => {
    const { bot, now } = h.props
    const data = model.people
    return h.section
      .class("setup-section")
      .attr("aria-label", "People")
      .children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("People"),
            data !== null &&
              (data.access.drifted
                ? h.span
                    .class("state small text-error")
                    .children(
                      "Access app drifted ",
                      h.button
                        .class("link-button")
                        .attr("type", "button")
                        .disabled(model.busy)
                        .on("click", BotPeopleMessage.ClickedFix())
                        .children("Fix"),
                    )
                : h.span.class("state small").children(Mark(h, "running"), "Access app in step")),
          ),
        model.reading === "reading" && h.p.class("empty").children("Reading…"),
        model.reading === "absent" && NotYet(h, "Inviting people to a bot"),
        model.reading === "failed" &&
          h.p
            .class("text-error")
            .attr("role", "alert")
            .children(model.error ?? ""),
        data !== null && [
          h.ul.class("plain-list").children(
            h.li
              .key("you")
              .class("plain-row")
              .children(
                h.span.children("you"),
                h.span.class("tag").children("admin"),
                h.span.class("muted small").children("everything"),
              ),
            data.people.map((person) =>
              h.li
                .key(person.email)
                .class("plain-row")
                .children(
                  h.span.class("mono").children(person.email),
                  h.span.class("tag").children("client"),
                  model.removing === person.email
                    ? h.span.class("inline-confirm").children(
                        `Remove ${person.email}? They lose ${bot} at once.`,
                        h.button
                          .class("button button-small button-primary")
                          .attr("type", "button")
                          .on(
                            "click",
                            BotPeopleMessage.ClickedConfirmRemove({ email: person.email }),
                          )
                          .children("Remove"),
                        h.button
                          .class("button button-small button-quiet")
                          .attr("type", "button")
                          .on("click", BotPeopleMessage.ClickedCancelRemove())
                          .children("Cancel"),
                      )
                    : h.span.class("plain-end").children(
                        h.span
                          .class("muted small")
                          .children(`invited ${agoLong(now, Date.parse(person.invited_at))}`),
                        h.button
                          .class("link-button")
                          .attr("type", "button")
                          .attr("aria-label", `Remove ${person.email}`)
                          .on("click", BotPeopleMessage.ClickedRemove({ email: person.email }))
                          .children("Remove"),
                      ),
                ),
            ),
          ),
          data.people.length === 0 &&
            h.p
              .class("hint")
              .children(
                `Only you use ${bot}. Invite someone to give them its chat, and nothing else.`,
              ),
          model.error !== null &&
            h.p.class("text-error").attr("role", "alert").children(model.error),
          h.form
            .class("inline-form")
            .on("submit", BotPeopleMessage.SubmittedInvite(), { preventDefault: true })
            .children(
              h.label.class("field-label").attr("for", h.id("invite")).children("Invite by email"),
              h.div.class("inline-form-row").children(
                h.input
                  .id(h.id("invite"))
                  .class("field")
                  .attr("type", "email")
                  .attr("autocomplete", "off")
                  .attr("placeholder", "name@example.com")
                  .value(model.invite)
                  .on("input", ({ value }) => BotPeopleMessage.UpdatedInvite({ value })),
                h.button
                  .class("button")
                  .attr("type", "submit")
                  .disabled(model.busy || !emailShape.test(model.invite.trim()))
                  .children("Invite"),
              ),
            ),
          model.invited !== null &&
            h.div
              .class("invite-link")
              .attr("role", "status")
              .children(
                h.p.children(
                  `Send ${model.invited} this link. They sign in with this email, and see only ${bot}.`,
                ),
                h.div.class("invite-link-row").children(
                  h.code.class("code-text").children(data.url),
                  h.button
                    .class("button button-small")
                    .attr("type", "button")
                    .on("click", BotPeopleMessage.ClickedCopy({ url: data.url }))
                    .children("Copy"),
                ),
              ),
        ],
      )
  },
})

// ================================================================ MCP servers

export const BotMcpMessage = UiSchema.TaggedEnum({
  SucceededLoadMcp: { servers: Schema.Array(BotMcpServer) },
  FailedLoadMcp: { absent: Schema.Boolean, reason: Schema.String },
})

export const LoadMcp = Command.make("bot/LoadMcp", { args: { bot: Schema.String } }, ({ bot }) =>
  Effect.promise(async () => {
    const read = await loadMcp(bot)
    return read.ok
      ? BotMcpMessage.SucceededLoadMcp({ servers: read.value })
      : BotMcpMessage.FailedLoadMcp({ absent: read.absent, reason: read.reason })
  }),
)

/** What a server runs, or where it is. */
const targetOf = (server: BotMcpServer): string =>
  server.url ?? [server.command ?? "", ...server.args].join(" ").trim()

/** The names a server takes from its environment and headers; their values may be credentials. */
const namesOf = (server: BotMcpServer): string =>
  [...Object.keys(server.env), ...Object.keys(server.headers)].join(", ")

/**
 * The bot's own MCP servers, as its `.mcp.json` has them. The bot edits that
 * file itself; the servers lasso wrote when it connected the bot are marked.
 */
export const BotMcp = Html.component({
  name: "BotMcp",
  props: Schema.Struct({ bot: Schema.String }),
  model: Schema.Struct({
    reading: Reading,
    servers: Schema.Array(BotMcpServer),
    error: Schema.NullOr(Schema.String),
  }),
  message: BotMcpMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ reading: "reading", servers: [], error: null }).run(LoadMcp.make({ bot: $.props.bot })),
  update: {
    SucceededLoadMcp: ($, { servers }) => $.evolve({ reading: "ready", servers }),
    FailedLoadMcp: ($, { absent, reason }) =>
      $.evolve({ reading: absent ? "absent" : "failed", error: reason }),
  },
  view: (h, model) => {
    const { bot } = h.props
    return h.section
      .class("setup-section")
      .attr("aria-label", "MCP servers")
      .children(
        h.div.class("section-head").children(
          h.h2.class("section-label").children("MCP servers"),
          h.span.class("section-actions").children(
            h.a
              .class("link-button")
              .attr("href", href(botRoute(bot)))
              .children("Ask the bot to change it"),
          ),
        ),
        h.p
          .class("section-intro")
          .children(`${bot} adds and changes these itself, in its folder's .mcp.json.`),
        model.reading === "reading" && h.p.class("empty").children("Reading…"),
        model.reading === "absent" && NotYet(h, "The bot's MCP servers"),
        model.reading === "failed" &&
          h.p
            .class("text-error")
            .attr("role", "alert")
            .children(model.error ?? ""),
        model.reading === "ready" &&
          (model.servers.length === 0
            ? h.p.class("empty").children("No servers in its .mcp.json.")
            : h.ul.class("plain-list").children(
                model.servers.map((server) =>
                  h.li
                    .key(server.name)
                    .class("plain-row mcp-row")
                    .children(
                      h.span.class("mono mcp-name").children(server.name),
                      h.span.class("tag").children(server.kind),
                      h.span
                        .class("mono small muted mcp-target")
                        .attr("title", targetOf(server))
                        .children(targetOf(server)),
                      h.span
                        .class("plain-end")
                        .children(
                          namesOf(server) !== "" &&
                            h.span
                              .class("small muted mono")
                              .attr("title", "What it takes from the environment")
                              .children(namesOf(server)),
                          h.span
                            .class("small muted")
                            .children(server.managed ? "written by lasso" : "the bot's own"),
                        ),
                    ),
                ),
              )),
      )
  },
})

// ===================================================================== Skills

export const BotSkillsMessage = UiSchema.TaggedEnum({
  SucceededLoadSkills: { skills: Schema.Array(Skill) },
  FailedLoadSkills: { absent: Schema.Boolean, reason: Schema.String },
})

export const LoadSkills = Command.make(
  "bot/LoadSkills",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const read = await loadSkills(bot)
      return read.ok
        ? BotSkillsMessage.SucceededLoadSkills({ skills: read.value })
        : BotSkillsMessage.FailedLoadSkills({ absent: read.absent, reason: read.reason })
    }),
)

/** The bot's skills: folders in the bot, read-only here. */
export const BotSkills = Html.component({
  name: "BotSkills",
  props: Schema.Struct({ bot: Schema.String }),
  model: Schema.Struct({
    reading: Reading,
    skills: Schema.Array(Skill),
    error: Schema.NullOr(Schema.String),
  }),
  message: BotSkillsMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ reading: "reading", skills: [], error: null }).run(
      LoadSkills.make({ bot: $.props.bot }),
    ),
  update: {
    SucceededLoadSkills: ($, { skills }) => $.evolve({ reading: "ready", skills }),
    FailedLoadSkills: ($, { absent, reason }) =>
      $.evolve({ reading: absent ? "absent" : "failed", error: reason }),
  },
  view: (h, model) =>
    h.section
      .class("setup-section")
      .attr("aria-label", "Skills")
      .children(
        h.div.class("section-head").children(h.h2.class("section-label").children("Skills")),
        model.reading === "reading" && h.p.class("empty").children("Reading…"),
        model.reading === "absent" && NotYet(h, "The bot's skills"),
        model.reading === "failed" &&
          h.p
            .class("text-error")
            .attr("role", "alert")
            .children(model.error ?? ""),
        model.reading === "ready" &&
          (model.skills.length === 0
            ? h.p.class("empty").children("No skills in its folder.")
            : h.ul
                .class("plain-list")
                .children(
                  model.skills.map((skill) =>
                    h.li
                      .key(skill.name)
                      .class("plain-row skill-row")
                      .children(
                        h.span.class("mono skill-name").children(skill.name),
                        h.span.class("skill-desc").children(skill.description),
                      ),
                  ),
                )),
      ),
})

// ================================================================ Environment

const EnvForm = Schema.Struct({
  /** The variable being edited, or "" for a new one. */
  original: Schema.String,
  name: Schema.String,
  value: Schema.String,
  secret: Schema.Boolean,
  show: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
})
type EnvForm = typeof EnvForm.Type

export const BotEnvMessage = UiSchema.TaggedEnum({
  SucceededLoadEnv: { env: Schema.Array(BotEnvEntry) },
  FailedLoadEnv: { absent: Schema.Boolean, reason: Schema.String },
  ClickedAdd: {},
  ClickedEdit: { name: Schema.String },
  UpdatedFormName: { value: Schema.String },
  UpdatedFormValue: { value: Schema.String },
  ToggledFormSecret: { on: Schema.Boolean },
  ClickedShowValue: {},
  ClickedCancel: {},
  SubmittedForm: {},
  SucceededPutEnv: { name: Schema.String },
  ClickedRemove: { name: Schema.String },
  SucceededRemoveEnv: { name: Schema.String },
  ClickedReveal: { name: Schema.String },
  ClickedHide: { name: Schema.String },
  SucceededRevealEnv: { name: Schema.String, value: Schema.String, at: Schema.Number },
  ClickedRestart: {},
  CompletedRestartBot: { reason: Schema.NullOr(Schema.String) },
  FailedChange: { reason: Schema.String },
})

export const BotEnvEvents = UiSchema.TaggedEnum({
  /** A line for the shell's notice. */
  Noticed: { text: Schema.String },
  /** The bot was restarted from here. */
  ChangedBot: {},
})

export const LoadEnv = Command.make("bot/LoadEnv", { args: { bot: Schema.String } }, ({ bot }) =>
  Effect.promise(async () => {
    const read = await loadEnv(bot)
    return read.ok
      ? BotEnvMessage.SucceededLoadEnv({ env: read.value })
      : BotEnvMessage.FailedLoadEnv({ absent: read.absent, reason: read.reason })
  }),
)

/** Writes one variable; a rename writes the new name and removes the old. */
export const PutEnv = Command.make(
  "bot/PutEnv",
  {
    args: {
      bot: Schema.String,
      original: Schema.String,
      name: Schema.String,
      value: Schema.String,
      secret: Schema.Boolean,
    },
  },
  ({ bot, original, name, value, secret }) =>
    Effect.promise(async () => {
      const done = await putEnv(bot, name, value, secret)
      if (!done.ok) return BotEnvMessage.FailedChange({ reason: done.reason })
      if (original !== "" && original !== name) {
        const gone = await removeEnv(bot, original)
        if (!gone.ok) return BotEnvMessage.FailedChange({ reason: gone.reason })
      }
      return BotEnvMessage.SucceededPutEnv({ name })
    }),
)

export const RemoveEnv = Command.make(
  "bot/RemoveEnv",
  { args: { bot: Schema.String, name: Schema.String } },
  ({ bot, name }) =>
    Effect.promise(async () => {
      const done = await removeEnv(bot, name)
      return done.ok
        ? BotEnvMessage.SucceededRemoveEnv({ name })
        : BotEnvMessage.FailedChange({ reason: done.reason })
    }),
)

export const RevealEnv = Command.make(
  "bot/RevealEnv",
  { args: { bot: Schema.String, name: Schema.String } },
  ({ bot, name }) =>
    Effect.promise(async () => {
      const done = await revealEnv(bot, name)
      return done.ok
        ? BotEnvMessage.SucceededRevealEnv({ name, value: done.value, at: Date.now() })
        : BotEnvMessage.FailedChange({ reason: done.reason })
    }),
)

export const RestartBot = Command.make(
  "bot/RestartBot",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const done = await restartBot(bot)
      return BotEnvMessage.CompletedRestartBot({ reason: done.ok ? null : done.reason })
    }),
)

/** How long a revealed value shows. */
export const revealMs = 10_000

const varName = /^[A-Za-z_][A-Za-z0-9_]*$/

const problemOf = (form: EnvForm, taken: ReadonlyArray<string>): string | null => {
  const name = form.name.trim()
  if (!varName.test(name)) return `${name === "" ? "An empty name" : name} is not a variable name.`
  if (name !== form.original && taken.includes(name)) return `${name} is there already.`
  return null
}

/**
 * The bot's env, as its fnox store holds it, whatever provider that is.
 * Secrets show masked; Reveal shows one for ten seconds. Add, Edit and
 * Remove write straight into the store, and apply at the next restart.
 */
export const BotEnv = Html.component({
  name: "BotEnv",
  props: Schema.Struct({
    bot: Schema.String,
    running: Schema.Boolean,
    now: Schema.Number,
  }),
  model: Schema.Struct({
    reading: Reading,
    env: Schema.NullOr(Schema.Array(BotEnvEntry)),
    error: Schema.NullOr(Schema.String),
    form: Schema.NullOr(EnvForm),
    /** Revealed secrets: the value and when it was shown. */
    revealed: Schema.Record(
      Schema.String,
      Schema.Struct({ value: Schema.String, at: Schema.Number }),
    ),
    busy: Schema.Boolean,
  }),
  message: BotEnvMessage,
  events: BotEnvEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      reading: "reading",
      env: null,
      error: null,
      form: null,
      revealed: {},
      busy: false,
    }).run(LoadEnv.make({ bot: $.props.bot })),
  update: {
    SucceededLoadEnv: ($, { env }) => $.evolve({ reading: "ready", env }),
    FailedLoadEnv: ($, { absent, reason }) =>
      $.evolve({ reading: absent ? "absent" : "failed", error: reason }),
    ClickedAdd: ($) =>
      $.evolve({
        form: { original: "", name: "", value: "", secret: true, show: false, problem: null },
        error: null,
      }),
    ClickedEdit: ($, { name }) => {
      const known = $.model.env?.find((one) => one.name === name)
      if (!known) return $.model
      return $.evolve({
        form: {
          original: name,
          name,
          // A value is never listed, so an edit types it again.
          value: "",
          secret: known.secret,
          show: false,
          problem: null,
        },
        error: null,
      })
    },
    UpdatedFormName: ($, { value }) =>
      $.evolve({
        form: (form) => (form === null ? null : { ...form, name: value, problem: null }),
      }),
    UpdatedFormValue: ($, { value }) =>
      $.evolve({ form: (form) => (form === null ? null : { ...form, value }) }),
    ToggledFormSecret: ($, { on }) =>
      $.evolve({ form: (form) => (form === null ? null : { ...form, secret: on }) }),
    ClickedShowValue: ($) =>
      $.evolve({ form: (form) => (form === null ? null : { ...form, show: !form.show }) }),
    ClickedCancel: ($) => $.evolve({ form: null }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.busy) return $.model
      const problem = problemOf(form, $.model.env?.map((one) => one.name) ?? [])
      if (problem !== null) return $.evolve({ form: { ...form, problem } })
      return $.evolve({ busy: true, error: null }).run(
        PutEnv.make({
          bot: $.props.bot,
          original: form.original,
          name: form.name.trim(),
          value: form.value,
          secret: form.secret,
        }),
      )
    },
    SucceededPutEnv: ($, { name }) =>
      $.evolve({ busy: false, form: null })
        .run(LoadEnv.make({ bot: $.props.bot }))
        .emit(
          BotEnvEvents.Noticed({ text: `Saved ${name}. It applies when ${$.props.bot} restarts.` }),
        ),
    ClickedRemove: ($, { name }) =>
      $.evolve({ busy: true, error: null }).run(RemoveEnv.make({ bot: $.props.bot, name })),
    SucceededRemoveEnv: ($, { name }) =>
      $.evolve({ busy: false })
        .run(LoadEnv.make({ bot: $.props.bot }))
        .emit(BotEnvEvents.Noticed({ text: `Removed ${name}.` })),
    ClickedReveal: ($, { name }) =>
      $.evolve({ error: null }).run(RevealEnv.make({ bot: $.props.bot, name })),
    ClickedHide: ($, { name }) =>
      $.evolve({
        revealed: (revealed) =>
          Object.fromEntries(Object.entries(revealed).filter(([key]) => key !== name)),
      }),
    SucceededRevealEnv: ($, { name, value, at }) =>
      $.evolve({ revealed: (revealed) => ({ ...revealed, [name]: { value, at } }) }),
    ClickedRestart: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(RestartBot.make({ bot: $.props.bot })),
    CompletedRestartBot: ($, { reason }) =>
      reason === null
        ? $.evolve({ busy: false })
            .emit(BotEnvEvents.Noticed({ text: `Restarting ${$.props.bot}.` }))
            .emit(BotEnvEvents.ChangedBot())
        : $.evolve({ busy: false, error: reason }),
    FailedChange: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  view: (h, model) => {
    const { running, now } = h.props
    const env = model.env
    const form = model.form
    const providers = [
      ...new Set((env ?? []).flatMap((one) => (one.provider === null ? [] : [one.provider]))),
    ]
    const Form = (f: EnvForm) =>
      h.form
        .key(`form-${f.original}`)
        .class("env-form")
        .attr("aria-label", f.original === "" ? "Add a variable" : `Edit ${f.original}`)
        .on("submit", BotEnvMessage.SubmittedForm(), { preventDefault: true })
        .on("keydown", ({ key }) => (key === "Escape" ? BotEnvMessage.ClickedCancel() : undefined))
        .children(
          h.div.class("env-form-row").children(
            h.div.class("env-form-field").children(
              h.label.class("field-label").attr("for", h.id("env-name")).children("Name"),
              h.input
                .id(h.id("env-name"))
                .class("field mono")
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .attr("placeholder", "GITHUB_TOKEN")
                .attr("aria-invalid", f.problem !== null ? "true" : undefined)
                .value(f.name)
                .on("input", ({ value }) => BotEnvMessage.UpdatedFormName({ value })),
            ),
            h.div.class("env-form-field env-form-value").children(
              h.label.class("field-label").attr("for", h.id("env-value")).children("Value"),
              h.div.class("env-secret-box").children(
                h.input
                  .id(h.id("env-value"))
                  .class("field mono")
                  .attr("type", f.show ? "text" : "password")
                  .attr("autocomplete", "off")
                  .attr("spellcheck", "false")
                  .attr("placeholder", f.original !== "" ? "Type the new value" : undefined)
                  .value(f.value)
                  .on("input", ({ value }) => BotEnvMessage.UpdatedFormValue({ value })),
                h.button
                  .class("button button-small button-quiet")
                  .attr("type", "button")
                  .attr("aria-pressed", f.show ? "true" : "false")
                  .on("click", BotEnvMessage.ClickedShowValue())
                  .children(f.show ? "Hide" : "Show"),
              ),
            ),
          ),
          h.div.class("env-form-row env-form-foot").children(
            h.label.class("check").children(
              h.input
                .attr("type", "checkbox")
                .class("check-box")
                .checked(f.secret)
                .on("change", ({ checked }) => BotEnvMessage.ToggledFormSecret({ on: checked })),
              h.span.children("Secret"),
            ),
            f.problem !== null
              ? h.p.class("env-problem").attr("role", "alert").children(f.problem)
              : h.span.class("bar-spacer"),
            h.button
              .class("button button-small button-quiet")
              .attr("type", "button")
              .on("click", BotEnvMessage.ClickedCancel())
              .children("Cancel"),
            h.button
              .class("button button-small button-primary")
              .attr("type", "submit")
              .disabled(f.name.trim() === "" || model.busy)
              .children(f.original === "" ? "Add" : "Save"),
          ),
        )
    return h.section
      .class("setup-section")
      .attr("aria-label", "Environment")
      .children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Environment"),
            env !== null &&
              (form === null || form.original !== "") &&
              h.button
                .class("button button-small")
                .attr("type", "button")
                .on("click", BotEnvMessage.ClickedAdd())
                .children("Add variable"),
          ),
        env !== null &&
          h.p
            .class("section-intro")
            .children(
              "Stored with fnox in the bot's folder",
              providers.length > 0 && [
                h.span.class("sep").attr("aria-hidden", "true").children("·"),
                `provider: ${providers.join(", ")}`,
              ],
            ),
        model.reading === "reading" && h.p.class("empty").children("Reading…"),
        model.reading === "absent" && NotYet(h, "The bot's environment"),
        model.error !== null && h.p.class("text-error").attr("role", "alert").children(model.error),
        form !== null && form.original === "" && Form(form),
        env !== null &&
          (env.length === 0
            ? h.p.class("empty").children("No variables yet.")
            : h.ul.class("env-list").children(
                env.map((one) => {
                  if (form !== null && form.original === one.name) {
                    return h.li.key(one.name).children(Form(form))
                  }
                  const shown = model.revealed[one.name]
                  const left = shown === undefined ? 0 : shown.at + revealMs - now
                  const visible = shown !== undefined && left > 0
                  return h.li
                    .key(one.name)
                    .class("env-row")
                    .children(
                      h.span.class("env-name mono").children(one.name),
                      h.span
                        .class("env-value mono", visible && "env-shown")
                        .children(visible ? shown.value : "••••••"),
                      h.span
                        .class("tag", one.secret && "tag-secret")
                        .children(one.secret ? "secret" : "plain"),
                      h.span.class("env-actions").children(
                        h.button
                          .class("link-button")
                          .attr("type", "button")
                          .attr("aria-label", `${visible ? "Hide" : "Reveal"} ${one.name}`)
                          .attr("title", visible ? undefined : "Shows the value for ten seconds")
                          .on(
                            "click",
                            visible
                              ? BotEnvMessage.ClickedHide({ name: one.name })
                              : BotEnvMessage.ClickedReveal({ name: one.name }),
                          )
                          .children(visible ? `Hide (${Math.ceil(left / 1000)}s)` : "Reveal"),
                        h.button
                          .class("link-button")
                          .attr("type", "button")
                          .attr("aria-label", `Edit ${one.name}`)
                          .on("click", BotEnvMessage.ClickedEdit({ name: one.name }))
                          .children("Edit"),
                        h.button
                          .class("link-button")
                          .attr("type", "button")
                          .attr("aria-label", `Remove ${one.name}`)
                          .disabled(model.busy)
                          .on("click", BotEnvMessage.ClickedRemove({ name: one.name }))
                          .children("Remove"),
                      ),
                    )
                }),
              )),
        env !== null &&
          h.p
            .class("env-note")
            .children(
              "Changes apply when the bot restarts. ",
              running &&
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .disabled(model.busy)
                  .on("click", BotEnvMessage.ClickedRestart())
                  .children("Restart now"),
            ),
      )
  },
})
