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
import { Tag } from "../ui/Badge.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { codeClass, codeTextClass } from "../ui/Card.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Intro, Panel } from "../ui/Panel.ts"
import { Loading } from "../ui/Loading.ts"
import { List } from "../ui/Row.ts"
import { Switch } from "../ui/Switch.ts"
import { Trunc } from "../ui/Table.ts"
import { emptyClass, errorClass, Mark, NotYet, Sep } from "./parts.ts"

/** A row of a setup list: 8px top and bottom inside the panel's padding, its end at the right. */
const plainRow = "plain-row flex min-h-row-2 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-13"
const plainEnd = "plain-end ml-auto flex flex-wrap items-center justify-end gap-3"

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
 * only this bot's chat, behind its own Access app, which throne keeps in step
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
    return Panel(
      h,
      {
        title: "People",
        actions:
          data === null
            ? []
            : [
                data.access.drifted
                  ? h.span
                      .class("state flex items-center gap-2 text-12 text-bad")
                      .children(
                        "Access app drifted",
                        Button(h, { kind: "link", label: "Fix" })
                          .disabled(model.busy)
                          .on("click", BotPeopleMessage.ClickedFix()),
                      )
                  : h.span
                      .class("state flex items-center gap-2 text-12 text-muted")
                      .children(Mark(h, "running"), "Access app in step"),
              ],
      },
      model.reading === "reading" && Loading(h, "Loading its people…"),
      model.reading === "absent" && NotYet(h, "Inviting people to a bot"),
      model.reading === "failed" &&
        h.p
          .class(errorClass)
          .attr("role", "alert")
          .children(model.error ?? ""),
      ...(data === null
        ? []
        : [
            List(
              h,
              { divided: true, hook: "plain-list" },
              h.li
                .key("you")
                .class(plainRow)
                .children(
                  h.span.class("text-strong").children("you"),
                  Tag(h, "admin"),
                  h.span.class(plainEnd, "text-12 text-muted").children("everything"),
                ),
              ...data.people.map((person) =>
                h.li
                  .key(person.email)
                  .class(plainRow)
                  .children(
                    h.span.class("min-w-0 font-mono text-strong break-all").children(person.email),
                    Tag(h, "client"),
                    model.removing === person.email
                      ? h.span
                          .class("inline-confirm", plainEnd)
                          .children(
                            h.span
                              .class("text-13 text-ink")
                              .children(`Remove ${person.email}? They lose ${bot} at once.`),
                            Button(h, { kind: "primary", label: "Remove" }).on(
                              "click",
                              BotPeopleMessage.ClickedConfirmRemove({ email: person.email }),
                            ),
                            Button(h, { kind: "quiet", label: "Cancel" }).on(
                              "click",
                              BotPeopleMessage.ClickedCancelRemove(),
                            ),
                          )
                      : h.span.class(plainEnd).children(
                          h.span
                            .class("text-12 text-muted")
                            .children(`invited ${agoLong(now, Date.parse(person.invited_at))}`),
                          Button(h, {
                            kind: "link",
                            label: "Remove",
                            ariaLabel: `Remove ${person.email}`,
                          }).on("click", BotPeopleMessage.ClickedRemove({ email: person.email })),
                        ),
                  ),
              ),
            ),
            data.people.length === 0 &&
              h.p
                .class("hint text-12 text-muted")
                .children(
                  `Only you use ${bot}. Invite someone to give them its chat, and nothing else.`,
                ),
            model.error !== null &&
              h.p.class(errorClass).attr("role", "alert").children(model.error),
            h.form
              // `inline-form` is also Tailwind's inline-size utility (480px): max-w-full keeps it inside the panel.
              .class("inline-form max-w-full border-t border-line pt-3")
              .on("submit", BotPeopleMessage.SubmittedInvite(), { preventDefault: true })
              .children(
                Form(
                  h,
                  FormRow(
                    h,
                    { label: "Invite by email", for: h.id("invite") },
                    h.div.class("inline-form-row flex min-w-0 max-w-field flex-1 gap-2").children(
                      h.input
                        .id(h.id("invite"))
                        .class(fieldClass("flex-1"))
                        .attr("type", "email")
                        .attr("autocomplete", "off")
                        .attr("placeholder", "name@example.com")
                        .value(model.invite)
                        .on("input", ({ value }) => BotPeopleMessage.UpdatedInvite({ value })),
                      Button(h, { type: "submit", label: "Invite" }).disabled(
                        model.busy || !emailShape.test(model.invite.trim()),
                      ),
                    ),
                  ),
                ),
              ),
            model.invited !== null &&
              h.div
                .class(
                  "invite-link flex flex-col gap-2 rounded-surface border border-line bg-plate-deep p-3",
                )
                .attr("role", "status")
                .children(
                  h.p
                    .class("text-13 text-ink")
                    .children(
                      `Send ${model.invited} this link. They sign in with this email, and see only ${bot}.`,
                    ),
                  h.div
                    .class("invite-link-row flex min-w-0 items-center gap-2")
                    .children(
                      h.div
                        .class(codeClass, "flex-1")
                        .children(h.code.class(codeTextClass).children(data.url)),
                      Button(h, { label: "Copy" }).on(
                        "click",
                        BotPeopleMessage.ClickedCopy({ url: data.url }),
                      ),
                    ),
                ),
          ]),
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
 * file itself; the servers throne wrote when it connected the bot are marked.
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
    return Panel(
      h,
      {
        title: "MCP servers",
        actions: [
          h.a
            .class("link-button", buttonClass("link"))
            .attr("href", href(botRoute(bot)))
            .children("Ask the bot to change it"),
        ],
      },
      Intro(h, `${bot} adds and changes these itself, in its folder's .mcp.json.`),
      model.reading === "reading" && Loading(h, "Loading its MCP servers…"),
      model.reading === "absent" && NotYet(h, "The bot's MCP servers"),
      model.reading === "failed" &&
        h.p
          .class(errorClass)
          .attr("role", "alert")
          .children(model.error ?? ""),
      model.reading === "ready" &&
        (model.servers.length === 0
          ? h.p.class(emptyClass).children("No servers in its .mcp.json.")
          : List(
              h,
              { divided: true, hook: "plain-list" },
              ...model.servers.map((server) =>
                h.li
                  .key(server.name)
                  .class(plainRow, "mcp-row")
                  .children(
                    h.span.class("mcp-name font-mono text-strong").children(server.name),
                    Tag(h, server.kind),
                    Trunc(h, targetOf(server), "mcp-target font-mono text-12 text-muted"),
                    h.span
                      .class(plainEnd)
                      .children(
                        namesOf(server) !== "" &&
                          h.span
                            .class("font-mono text-12 text-muted")
                            .attr("title", "What it takes from the environment")
                            .children(namesOf(server)),
                        h.span
                          .class("text-12 text-muted")
                          .children(server.managed ? "written by throne" : "the bot's own"),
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
    Panel(
      h,
      { title: "Skills" },
      model.reading === "reading" && Loading(h, "Loading its skills…"),
      model.reading === "absent" && NotYet(h, "The bot's skills"),
      model.reading === "failed" &&
        h.p
          .class(errorClass)
          .attr("role", "alert")
          .children(model.error ?? ""),
      model.reading === "ready" &&
        (model.skills.length === 0
          ? h.p.class(emptyClass).children("No skills in its folder.")
          : List(
              h,
              { divided: true, hook: "plain-list" },
              ...model.skills.map((skill) =>
                h.li
                  .key(skill.name)
                  .class(
                    "plain-row skill-row grid grid-form gap-x-4 gap-y-1 py-2 text-13 @max-narrow/panel:grid-cols-1",
                  )
                  .children(
                    h.span
                      .class("skill-name truncate-1 font-mono text-strong")
                      .attr("title", skill.name)
                      .children(skill.name),
                    h.span.class("skill-desc text-muted").children(skill.description),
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
          // A secret is never listed, so an edit types it again; a plain value starts as it is.
          value: known.value ?? "",
          secret: known.secret,
          show: !known.secret,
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
    const fieldLabel = "field-label text-12 text-muted"
    const EnvFormView = (f: EnvForm) =>
      h.form
        .key(`form-${f.original}`)
        .class("env-form flex flex-col gap-3 rounded-surface border border-faint bg-plate-deep p-3")
        .attr("aria-label", f.original === "" ? "Add a variable" : `Edit ${f.original}`)
        .on("submit", BotEnvMessage.SubmittedForm(), { preventDefault: true })
        .on("keydown", ({ key }) => (key === "Escape" ? BotEnvMessage.ClickedCancel() : undefined))
        .children(
          h.div.class("env-form-row grid grid-cols-2 gap-3 @max-narrow/panel:grid-cols-1").children(
            h.div.class("env-form-field flex min-w-0 flex-col gap-1").children(
              h.label.class(fieldLabel).attr("for", h.id("env-name")).children("Name"),
              h.input
                .id(h.id("env-name"))
                .class(fieldClass("font-mono"))
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .attr("placeholder", "GITHUB_TOKEN")
                .attr("aria-invalid", f.problem !== null ? "true" : undefined)
                .value(f.name)
                .on("input", ({ value }) => BotEnvMessage.UpdatedFormName({ value })),
            ),
            h.div.class("env-form-field env-form-value flex min-w-0 flex-col gap-1").children(
              h.label.class(fieldLabel).attr("for", h.id("env-value")).children("Value"),
              h.div.class("env-secret-box flex gap-2").children(
                h.input
                  .id(h.id("env-value"))
                  .class(fieldClass("flex-1 font-mono"))
                  .attr("type", f.show ? "text" : "password")
                  .attr("autocomplete", "off")
                  .attr("spellcheck", "false")
                  .attr("placeholder", f.original !== "" ? "Type the new value" : undefined)
                  .value(f.value)
                  .on("input", ({ value }) => BotEnvMessage.UpdatedFormValue({ value })),
                Button(h, { kind: "quiet", label: f.show ? "Hide" : "Show", pressed: f.show }).on(
                  "click",
                  BotEnvMessage.ClickedShowValue(),
                ),
              ),
            ),
          ),
          h.div.class("env-form-row env-form-foot flex flex-wrap items-center gap-2").children(
            h.div.class("mr-auto").children(
              Switch(h, {
                on: f.secret,
                label: "Secret",
                message: BotEnvMessage.ToggledFormSecret({ on: !f.secret }),
              }),
            ),
            f.problem !== null &&
              h.p.class("env-problem text-12 text-bad").attr("role", "alert").children(f.problem),
            Button(h, { kind: "quiet", label: "Cancel" }).on(
              "click",
              BotEnvMessage.ClickedCancel(),
            ),
            Button(h, {
              kind: "primary",
              type: "submit",
              label: f.original === "" ? "Add" : "Save",
            }).disabled(f.name.trim() === "" || model.busy),
          ),
        )
    return Panel(
      h,
      {
        title: "Environment",
        actions:
          env !== null && (form === null || form.original !== "")
            ? [Button(h, { label: "Add variable" }).on("click", BotEnvMessage.ClickedAdd())]
            : [],
      },
      env !== null &&
        Intro(
          h,
          "Stored with fnox in the bot's folder",
          ...(providers.length > 0 ? [Sep(h), `provider: ${providers.join(", ")}`] : []),
        ),
      model.reading === "reading" && Loading(h, "Loading its environment…"),
      model.reading === "absent" && NotYet(h, "The bot's environment"),
      model.error !== null && h.p.class(errorClass).attr("role", "alert").children(model.error),
      form !== null && form.original === "" && EnvFormView(form),
      env !== null &&
        (env.length === 0
          ? h.p.class(emptyClass).children("No variables yet.")
          : List(
              h,
              { divided: true, hook: "env-list" },
              ...env.map((one) => {
                if (form !== null && form.original === one.name) {
                  return h.li.key(one.name).class("py-2").children(EnvFormView(form))
                }
                const shown = model.revealed[one.name]
                const left = shown === undefined ? 0 : shown.at + revealMs - now
                const visible = shown !== undefined && left > 0
                // A value that is not secret is listed, and shows as it is.
                const plain = !one.secret && one.value !== undefined
                return h.li
                  .key(one.name)
                  .class(
                    "env-row flex min-h-row-2 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-13",
                  )
                  .children(
                    h.span
                      .class(
                        "env-name w-label truncate-1 font-mono text-strong @max-narrow/panel:w-auto",
                      )
                      .attr("title", one.name)
                      .children(one.name),
                    h.span
                      .class(
                        "env-value flex-1 font-mono",
                        plain || visible
                          ? "env-shown min-w-0 text-strong break-all"
                          : "whitespace-nowrap text-muted",
                      )
                      .children(plain ? one.value : visible ? shown.value : "••••••"),
                    // The tag and the actions wrap as one, at the right.
                    h.span.class("ml-auto flex flex-none items-center gap-3").children(
                      Tag(
                        h,
                        one.secret ? "secret" : "plain",
                        one.secret ? { hook: "tag tag-secret", tone: "accent" } : {},
                      ),
                      h.span.class("env-actions flex items-center gap-3").children(
                        !plain &&
                          Button(h, {
                            kind: "link",
                            label: visible ? `Hide (${Math.ceil(left / 1000)}s)` : "Reveal",
                            ariaLabel: `${visible ? "Hide" : "Reveal"} ${one.name}`,
                          })
                            .attr("title", visible ? undefined : "Shows the value for ten seconds")
                            .on(
                              "click",
                              visible
                                ? BotEnvMessage.ClickedHide({ name: one.name })
                                : BotEnvMessage.ClickedReveal({ name: one.name }),
                            ),
                        Button(h, {
                          kind: "link",
                          label: "Edit",
                          ariaLabel: `Edit ${one.name}`,
                        }).on("click", BotEnvMessage.ClickedEdit({ name: one.name })),
                        Button(h, {
                          kind: "link",
                          label: "Remove",
                          ariaLabel: `Remove ${one.name}`,
                        })
                          .disabled(model.busy)
                          .on("click", BotEnvMessage.ClickedRemove({ name: one.name })),
                      ),
                    ),
                  )
              }),
            )),
      env !== null &&
        h.p
          .class("env-note flex flex-wrap items-center gap-2 text-12 text-muted")
          .children(
            "Changes apply when the bot restarts.",
            running &&
              Button(h, { kind: "link", label: "Restart now" })
                .disabled(model.busy)
                .on("click", BotEnvMessage.ClickedRestart()),
          ),
    )
  },
})
