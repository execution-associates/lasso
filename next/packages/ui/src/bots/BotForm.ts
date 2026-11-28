import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import {
  type BotDraft,
  BotSpec,
  checkDraft,
  draftOf,
  emptyDraft,
  machineChoices,
  profileChoices,
} from "../domain/bots.ts"

const TextField = Schema.Literals([
  "name",
  "folder",
  "model",
  "channel",
  "args",
  "forwards",
  "shellHosts",
])

export const BotFormMessage = UiSchema.TaggedEnum({
  UpdatedText: { field: TextField, value: Schema.String },
  PickedMachine: { value: Schema.String },
  PickedProfile: { value: Schema.String },
  SucceededListProfiles: {
    names: Schema.Array(Schema.String),
    active: Schema.NullOr(Schema.String),
  },
  FailedListProfiles: {},
  SucceededListMachines: { machines: Schema.Array(Machine) },
  FailedListMachines: {},
  ToggledSandbox: { checked: Schema.Boolean },
  ToggledOwnMcpOnly: { checked: Schema.Boolean },
  ToggledShellSandbox: { checked: Schema.Boolean },
  ToggledAutostart: { checked: Schema.Boolean },
  ClickedAddEnv: {},
  ClickedRemoveEnv: { index: Schema.Number },
  UpdatedEnvName: { index: Schema.Number, value: Schema.String },
  UpdatedEnvReference: { index: Schema.Number, value: Schema.String },
  SubmittedForm: {},
  ClickedCancel: {},
  SucceededSaveBot: { name: Schema.String },
  FailedSaveBot: { reason: Schema.String },
})

export const BotFormEvents = UiSchema.TaggedEnum({
  /** The bot's settings are on the server. */
  Saved: { name: Schema.String },
  /** The person is done with the form and saved nothing. */
  RequestedClose: {},
})

export const SaveBot = Command.make("bots/SaveBot", { args: { spec: BotSpec } }, ({ spec }) =>
  Effect.promise(async () => {
    const answer = await request("POST", "/api/bots", spec)
    return answer.ok
      ? BotFormMessage.SucceededSaveBot({ name: spec.name })
      : BotFormMessage.FailedSaveBot({ reason: answer.reason })
  }),
)

const decodeMachines = Schema.decodeUnknownSync(Schema.Struct({ machines: Schema.Array(Machine) }))

/** Reads the machines a bot could run on, for the picker. */
export const ListMachines = Command.make("bots/ListMachines", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/machines")
    if (!answer.ok) return BotFormMessage.FailedListMachines()
    try {
      return BotFormMessage.SucceededListMachines(decodeMachines(answer.body))
    } catch {
      return BotFormMessage.FailedListMachines()
    }
  }),
)

const decodeProfiles = Schema.decodeUnknownSync(
  Schema.Struct({
    profiles: Schema.Record(Schema.String, Schema.Unknown),
    active: Schema.NullOr(Schema.String),
  }),
)

/** Reads the model profiles a bot's fallbacks can come from, for the picker. */
export const ListProfiles = Command.make("bots/ListProfiles", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/models")
    if (!answer.ok) return BotFormMessage.FailedListProfiles()
    try {
      const settings = decodeProfiles(answer.body)
      return BotFormMessage.SucceededListProfiles({
        names: Object.keys(settings.profiles),
        active: settings.active,
      })
    } catch {
      return BotFormMessage.FailedListProfiles()
    }
  }),
)

const BotFormProps = Schema.Struct({
  /** The bot whose settings are changed, or null for a new one. Read once. */
  initial: Schema.NullOr(BotSpec),
})

const BotFormModel = Schema.Struct({
  name: Schema.String,
  folder: Schema.String,
  machine: Schema.String,
  /** The machines herdr-core reaches; empty until the list answers. */
  machines: Schema.Array(Machine),
  model: Schema.String,
  profile: Schema.String,
  /** The model profiles the settings hold, and the one in force; empty until they answer. */
  profiles: Schema.Array(Schema.String),
  activeProfile: Schema.NullOr(Schema.String),
  channel: Schema.String,
  sandbox: Schema.Boolean,
  ownMcpOnly: Schema.Boolean,
  shellSandbox: Schema.Boolean,
  shellHosts: Schema.String,
  autostart: Schema.Boolean,
  args: Schema.String,
  env: Schema.Array(Schema.Struct({ name: Schema.String, reference: Schema.String })),
  forwards: Schema.String,
  saving: Schema.Boolean,
  /** The field that stopped a save, and why. */
  wrong: Schema.NullOr(Schema.Struct({ field: Schema.String, reason: Schema.String })),
})

/**
 * A bot's settings: for a new bot, or for one that exists, whose name stays.
 * Nothing is sent until the draft passes the server's own rules.
 */
export const BotForm = Html.component({
  name: "BotForm",
  props: BotFormProps,
  model: BotFormModel,
  message: BotFormMessage,
  events: BotFormEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      ...($.props.initial ? draftOf($.props.initial) : emptyDraft),
      machines: [],
      profiles: [],
      activeProfile: null,
      saving: false,
      wrong: null,
    })
      .run(ListMachines.make())
      .run(ListProfiles.make()),
  update: {
    UpdatedText: ($, { field, value }) =>
      $.set({
        ...$.model,
        [field]: value,
        wrong: $.model.wrong?.field === field ? null : $.model.wrong,
      }),
    PickedMachine: ($, { value }) => ($.model.sandbox ? $.model : $.evolve({ machine: value })),
    PickedProfile: ($, { value }) => $.evolve({ profile: value }),
    SucceededListProfiles: ($, { names, active }) =>
      $.evolve({ profiles: names, activeProfile: active }),
    // The picker keeps what it has: the active profile, none, and the bot's own.
    FailedListProfiles: ($) => $.model,
    SucceededListMachines: ($, { machines }) => $.evolve({ machines }),
    // The picker keeps what it has: this machine, and the bot's own.
    FailedListMachines: ($) => $.model,
    ToggledSandbox: ($, { checked }) => $.evolve({ sandbox: checked }),
    ToggledOwnMcpOnly: ($, { checked }) => $.evolve({ ownMcpOnly: checked }),
    ToggledShellSandbox: ($, { checked }) => $.evolve({ shellSandbox: checked }),
    ToggledAutostart: ($, { checked }) => $.evolve({ autostart: checked }),
    ClickedAddEnv: ($) => $.evolve({ env: (rows) => [...rows, { name: "", reference: "" }] }),
    ClickedRemoveEnv: ($, { index }) =>
      $.evolve({ env: (rows) => rows.filter((_, at) => at !== index) }),
    UpdatedEnvName: ($, { index, value }) =>
      $.evolve({
        env: (rows) => rows.map((row, at) => (at === index ? { ...row, name: value } : row)),
      }),
    UpdatedEnvReference: ($, { index, value }) =>
      $.evolve({
        env: (rows) => rows.map((row, at) => (at === index ? { ...row, reference: value } : row)),
      }),
    SubmittedForm: ($) => {
      if ($.model.saving) return $.model
      const checked = checkDraft($.model satisfies BotDraft)
      return checked.ok
        ? $.evolve({ saving: true, wrong: null }).run(SaveBot.make({ spec: checked.spec }))
        : $.evolve({ wrong: { field: checked.field, reason: checked.reason } })
    },
    ClickedCancel: ($) => $.emit(BotFormEvents.RequestedClose()),
    SucceededSaveBot: ($, { name }) =>
      $.evolve({ saving: false }).emit(BotFormEvents.Saved({ name })),
    FailedSaveBot: ($, { reason }) => $.evolve({ saving: false, wrong: { field: "", reason } }),
  },
  view: (h, model) => {
    const editing = h.props.initial !== null
    const text = (
      field: typeof TextField.Type,
      label: string,
      options: { readonly placeholder?: string; readonly hint?: string; readonly mono?: boolean },
    ) =>
      h.div.class("field").children(
        h.label.class("field-label").attr("for", h.id(field)).children(label),
        h.input
          .class(options.mono ? "field-input field-mono" : "field-input")
          .id(h.id(field))
          .attr("name", field)
          .attr("autocomplete", "off")
          .attr("autocapitalize", "none")
          .attr("spellcheck", "false")
          .attr("placeholder", options.placeholder)
          .attr("readonly", field === "name" && editing ? "" : undefined)
          .attr("aria-invalid", model.wrong?.field === field ? "true" : undefined)
          .attr("aria-describedby", options.hint === undefined ? undefined : h.id(`${field}-hint`))
          .value(model[field])
          .on("input", ({ value }) => BotFormMessage.UpdatedText({ field, value })),
        options.hint !== undefined &&
          h.span
            .class("field-hint")
            .id(h.id(`${field}-hint`))
            .children(options.hint),
      )
    const check = (
      name: string,
      label: string,
      hint: string,
      checked: boolean,
      onChange: (checked: boolean) => typeof BotFormMessage.Type,
    ) =>
      h.div.class("field").children(
        h.label.class("field-check").children(
          h.input
            .attr("type", "checkbox")
            .attr("name", name)
            .attr("aria-describedby", h.id(`${name}-hint`))
            .checked(checked)
            .on("change", (payload) => onChange(payload.checked)),
          label,
        ),
        h.span
          .class("field-hint")
          .id(h.id(`${name}-hint`))
          .children(hint),
      )
    return h.form
      .class("form")
      .attr("novalidate", "")
      .attr("aria-label", editing ? "Bot settings" : "New bot")
      .on("submit", BotFormMessage.SubmittedForm(), { preventDefault: true })
      .children(
        text("name", "Name", {
          placeholder: "stub",
          mono: true,
          ...(editing ? { hint: "A bot keeps its name." } : {}),
        }),
        text("folder", "Folder", { placeholder: "/home/you/bots/stub", mono: true }),
        h.div.class("field").children(
          h.label.class("field-label").attr("for", h.id("machine")).children("Machine"),
          h.select
            .class("field-input")
            .id(h.id("machine"))
            .attr("name", "machine")
            .attr("aria-describedby", h.id("machine-hint"))
            .disabled(model.sandbox)
            .value(model.sandbox ? "" : model.machine)
            .on("change", ({ value }) => BotFormMessage.PickedMachine({ value }))
            .children(
              machineChoices(model.machines, model.sandbox ? "" : model.machine).map((choice) =>
                h.option.key(choice.value).attr("value", choice.value).children(choice.label),
              ),
            ),
          h.span
            .class("field-hint")
            .id(h.id("machine-hint"))
            .children(
              model.sandbox
                ? "A sandboxed bot runs in a container of its own, on this machine."
                : "Where its session runs: here, or on a machine from the Machines screen.",
            ),
        ),
        text("model", "Model", { placeholder: "Claude Code's own choice" }),
        h.div.class("field").children(
          h.label.class("field-label").attr("for", h.id("profile")).children("Model profile"),
          h.select
            .class("field-input")
            .id(h.id("profile"))
            .attr("name", "profile")
            .attr("aria-describedby", h.id("profile-hint"))
            .value(model.profile)
            .on("change", ({ value }) => BotFormMessage.PickedProfile({ value }))
            .children(
              profileChoices(model.profiles, model.activeProfile, model.profile).map((choice) =>
                h.option.key(choice.value).attr("value", choice.value).children(choice.label),
              ),
            ),
          h.span
            .class("field-hint")
            .id(h.id("profile-hint"))
            .children(
              "Its own model is always asked first. The profile is what it falls back to when that model cannot serve.",
            ),
        ),
        text("channel", "Channel", {
          placeholder: "none",
          hint: "The server in the bot's .mcp.json that is its channel, such as parley.",
        }),
        check(
          "sandbox",
          "Run in a sandbox",
          "A container that holds only the bot's folder.",
          model.sandbox,
          (checked) => BotFormMessage.ToggledSandbox({ checked }),
        ),
        model.sandbox &&
          text("forwards", "Forwards", {
            placeholder: "8390, 8391",
            mono: true,
            hint: "Loopback ports of this machine the sandbox may reach: its channel, its gateway.",
          }),
        check(
          "shellSandbox",
          "Sandbox its shell commands",
          "Runs the bot's shell commands in Claude Code's own sandbox: no credential folders, no network beyond the hosts you name. It wraps shell commands only; file tools and MCP servers are outside it.",
          model.shellSandbox,
          (checked) => BotFormMessage.ToggledShellSandbox({ checked }),
        ),
        model.shellSandbox &&
          text("shellHosts", "Hosts its shell may reach", {
            placeholder: "github.com, *.npmjs.org",
            mono: true,
            hint: "Separated by commas or spaces. With none, its shell commands reach no host.",
          }),
        check(
          "ownMcpOnly",
          "Only its own MCP servers",
          "The bot sees the MCP servers named in its folder's .mcp.json and nothing else. Turn this off and it also gets every connector you are signed in to.",
          model.ownMcpOnly,
          (checked) => BotFormMessage.ToggledOwnMcpOnly({ checked }),
        ),
        check(
          "autostart",
          "Keep it running",
          "Lasso starts it and brings it back when it is gone.",
          model.autostart,
          (checked) => BotFormMessage.ToggledAutostart({ checked }),
        ),
        h.div.class("field field-wide").children(
          h.label.class("field-label").attr("for", h.id("args")).children("Extra arguments"),
          h.textarea
            .class("field-input field-mono")
            .id(h.id("args"))
            .attr("name", "args")
            .attr("rows", "2")
            .attr("spellcheck", "false")
            .attr("placeholder", "One per line")
            .value(model.args)
            .on("input", ({ value }) => BotFormMessage.UpdatedText({ field: "args", value })),
        ),
        h.fieldset.class("field field-env").children(
          h.legend.class("field-label").children("Environment"),
          h.p
            .class("field-hint")
            .children(
              "A value is a reference, never the secret itself: op://vault/item/field is read from 1Password at each launch, fnox:NAME from the fnox store in the bot's folder, and env:NAME from lasso's own environment.",
            ),
          model.env.map((row, index) =>
            h.div.class("env-row").children(
              h.input
                .class("field-input field-mono env-name")
                .attr("aria-label", `Variable ${index + 1}`)
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "NAME")
                .value(row.name)
                .on("input", ({ value }) => BotFormMessage.UpdatedEnvName({ index, value })),
              h.input
                .class("field-input field-mono env-reference")
                .attr("aria-label", `Reference ${index + 1}`)
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "op://vault/item/field")
                .value(row.reference)
                .on("input", ({ value }) => BotFormMessage.UpdatedEnvReference({ index, value })),
              h.button
                .class("action action-quiet env-remove")
                .attr("type", "button")
                .attr("aria-label", `Remove variable ${index + 1}`)
                .on("click", BotFormMessage.ClickedRemoveEnv({ index }))
                .children("Remove"),
            ),
          ),
          h.button
            .class("action env-add")
            .attr("type", "button")
            .on("click", BotFormMessage.ClickedAddEnv())
            .children("Add a variable"),
        ),
        model.wrong !== null &&
          h.p.class("form-error").attr("role", "alert").children(model.wrong.reason),
        h.div.class("form-actions").children(
          h.button
            .class("action action-primary")
            .attr("type", "submit")
            .children(model.saving ? "Saving…" : editing ? "Save" : "Create bot"),
          h.button
            .class("action")
            .attr("type", "button")
            .on("click", BotFormMessage.ClickedCancel())
            .children("Cancel"),
        ),
      )
  },
})
