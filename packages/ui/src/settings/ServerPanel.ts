import { Command, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Switch } from "../ui/Switch.ts"
import {
  type AccessListenerStatus,
  connectAccess,
  loadServerSettings,
  saveServerSettings,
  type ServerSetting,
  ServerSettings,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import type { SettingsSection } from "../routes.ts"
import { ErrorLine } from "./parts.ts"
import { settingsRowOf } from "./rows.ts"
import { count, OpenRow, Setting, SettingRows, unread } from "./Setting.ts"

/** The parts throne's own settings are drawn in, each with its fields and its Save. */
const Part = Schema.Literals([
  "remote",
  "admins",
  "process",
  "access",
  "cloudflare",
  "typing",
  "plan",
  "notifications",
  "agents",
  "naming",
])
type Part = typeof Part.Type

export const ServerPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: ServerSettings },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { name: Schema.String, value: Schema.String },
  Toggled: { name: Schema.String, part: Part },
  Saved: { part: Part },
  /** `saved`: the names sent. */
  SucceededSave: { loaded: ServerSettings, saved: Schema.Array(Schema.String) },
  FailedSave: { reason: Schema.String, part: Part },
  Connected: {},
  SucceededConnect: { loaded: ServerSettings },
})
const M = ServerPanelMessage

export const LoadServerSettings = Command.make("settings/LoadServerSettings", {}, () =>
  Effect.promise(async () => {
    const answer = await loadServerSettings()
    return answer.ok
      ? M.Loaded({ loaded: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

export const SaveServerSettings = Command.make(
  "settings/SaveServerSettings",
  {
    args: {
      part: Part,
      access: Schema.Boolean,
      settings: Schema.Record(Schema.String, Schema.String),
    },
    mode: "queue",
  },
  ({ part, access, settings }) =>
    Effect.promise(async () => {
      const answer = await saveServerSettings(access, settings)
      return answer.ok
        ? M.SucceededSave({ loaded: answer.value, saved: Object.keys(settings) })
        : M.FailedSave({ reason: answer.reason, part })
    }),
)

export const ConnectAccess = Command.make("settings/ConnectAccess", {}, () =>
  Effect.promise(async () => {
    const answer = await connectAccess()
    return answer.ok
      ? M.SucceededConnect({ loaded: answer.value })
      : M.FailedSave({ reason: answer.reason, part: "remote" })
  }),
)

interface PartOf {
  /** Where its row is; none for the fields another setting draws among its own. */
  readonly at?: { readonly section: SettingsSection; readonly row: string }
  readonly names: ReadonlyArray<string>
  /** Who reaches throne: saved through the door only this machine's own throne has. */
  readonly access?: true
  readonly description?: string
}

const parts: Readonly<Record<Part, PartOf>> = {
  remote: {
    at: { section: "server", row: "remote" },
    names: ["THRONE_PUBLIC_HOSTNAME"],
    access: true,
    description: "How throne is reached from outside, through Cloudflare Access.",
  },
  admins: {
    at: { section: "server", row: "admins" },
    names: ["THRONE_ACCESS_EMAILS"],
    access: true,
  },
  process: {
    at: { section: "server", row: "process" },
    names: [],
    description:
      "Where this throne listens: set in /etc/throne.env, read when throne starts, never changed here.",
  },
  access: {
    at: { section: "server", row: "advanced" },
    names: [
      "THRONE_ACCESS_TEAM",
      "THRONE_ACCESS_AUD",
      "THRONE_ACCESS_PORT",
      "THRONE_ACCESS_SERVICE_TOKENS",
      "THRONE_HOSTNAMES",
    ],
    access: true,
    description:
      "Cloudflare Access by hand. Set up with Cloudflare, in Remote access, fills in most of it.",
  },
  cloudflare: {
    names: ["THRONE_CLOUDFLARE_API_TOKEN", "THRONE_CLOUDFLARE_ACCOUNT_ID"],
    access: true,
  },
  typing: {
    at: { section: "notifications", row: "typing" },
    names: ["THRONE_ASK_PUSH", "THRONE_PAGE_PUSH", "THRONE_PAGE_QUIET_SECONDS"],
  },
  plan: {
    at: { section: "notifications", row: "plan" },
    names: [
      "THRONE_PLAN_BRIEFS",
      "THRONE_PLAN_BRIEF_TIME",
      "THRONE_PLAN_UPDATE_TIME",
      "THRONE_PLAN_TIME_ZONE",
    ],
  },
  notifications: {
    at: { section: "notifications", row: "advanced" },
    names: [
      "THRONE_VAPID_SUBJECT",
      "THRONE_APNS_KEY_P8",
      "THRONE_APNS_KEY_ID",
      "THRONE_APNS_TEAM_ID",
      "THRONE_APNS_TOPIC",
      "THRONE_ASK_EVENT_LOG",
    ],
  },
  agents: {
    at: { section: "agents", row: "advanced" },
    names: ["THRONE_LAUNCH_SHELL", "THRONE_MOD_DIR", "THRONE_ADMIN_PERSON"],
  },
  naming: { names: ["THRONE_NAMING_CLAUDE_MODEL"] },
}

/** What a part is set to now, for its row. */
const summaryOf = (loaded: ServerSettings, part: Part): string => {
  const value = (name: string) => loaded.settings.find((one) => one.name === name)?.value ?? ""
  const on = (name: string) => (isOn(value(name)) ? "on" : "off")
  switch (part) {
    case "remote": {
      const status = loaded.accessListener
      if (status?.problem) return status.problem
      const host = value("THRONE_PUBLIC_HOSTNAME")
      return status?.listening ? `On${host === "" ? "" : `, ${host}`}` : "Off"
    }
    case "admins":
      return count(
        value("THRONE_ACCESS_EMAILS")
          .split(",")
          .filter((one) => one.trim() !== "").length,
        "person",
        "people",
      )
    case "process": {
      const port = loaded.process.find((one) => one.name === "THRONE_PORT")?.value ?? ""
      return port === "" ? "Read only" : `Port ${port}, read only`
    }
    case "typing":
      return `Answers ${on("THRONE_ASK_PUSH")}, page events ${on("THRONE_PAGE_PUSH")}`
    case "plan":
      return isOn(value("THRONE_PLAN_BRIEFS"))
        ? `Weekdays ${value("THRONE_PLAN_BRIEF_TIME") || "08:00"}, Fridays ${value("THRONE_PLAN_UPDATE_TIME") || "15:00"}`
        : "Off"
    default:
      return loaded.settings
        .filter((one) => parts[part].names.includes(one.name))
        .map((one) => one.label)
        .join(", ")
  }
}

/** What a field starts as: a value, a switch's "1"/"0", or "" for a secret (typed anew to replace). */
const draftsOf = (loaded: ServerSettings): Record<string, string> =>
  Object.fromEntries(
    loaded.settings.map((one) => [one.name, one.kind === "secret" ? "" : (one.value ?? "")]),
  )

/** The drafts after a save: what was sent as throne has it now, the rest as typed. */
const mergeDrafts = (
  drafts: Readonly<Record<string, string>>,
  loaded: ServerSettings,
  sent: ReadonlyArray<string>,
): Record<string, string> => {
  const fresh = draftsOf(loaded)
  return Object.fromEntries(
    Object.entries(fresh).map(([name, value]) => [
      name,
      sent.includes(name) ? value : (drafts[name] ?? value),
    ]),
  )
}

const without = (
  refused: Readonly<Record<string, string>>,
  part: Part,
): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(refused).filter(([key]) => key !== part))

/** One line on where the Access listener stands, for the Access panel. */
const listenerLine = (
  status: AccessListenerStatus,
): { readonly tone: "good" | "bad" | "muted"; readonly text: string } => {
  const fromEnv =
    status.from === "environment"
      ? " Set by THRONE_LISTEN_ACCESS in /etc/throne.env, which wins over the port here."
      : ""
  if (status.listening && status.address !== null)
    return {
      tone: "good",
      text: `Listening for Cloudflare Access on ${status.address}: point your tunnel's public hostname at http://${status.address}.${fromEnv}`,
    }
  if (status.problem !== null) return { tone: "bad", text: `${status.problem}${fromEnv}` }
  return {
    tone: "muted",
    text: "No Access listener: set its port to reach throne through a Cloudflare Tunnel.",
  }
}

/** A switch is on unless it is "0". */
const isOn = (value: string) => value !== "0"

/** The settings of a part that changed: a secret only when a new one was typed. */
const changesOf = (
  loaded: ServerSettings,
  drafts: Readonly<Record<string, string>>,
  part: Part,
): Record<string, string> =>
  Object.fromEntries(
    loaded.settings
      .filter((one) => parts[part].names.includes(one.name))
      .flatMap((one): ReadonlyArray<[string, string]> => {
        const draft = drafts[one.name] ?? ""
        if (one.kind === "secret") return draft === "" ? [] : [[one.name, draft]]
        return draft === (one.value ?? "") ? [] : [[one.name, draft]]
      }),
  )

/**
 * Throne's own settings, kept in throne's database, in the parts Settings shows
 * them in: the rows of `open`'s section, or bare fields inside another
 * setting's row. A switch is saved as it is flipped, typed fields with their
 * part's Save. A secret is typed into a masked field and never shown again. A
 * setting that is not read live says it applies when throne restarts. Who
 * reaches throne changes only from this machine: elsewhere those fields are
 * locked and say so.
 */
export const ServerPanel = Html.component({
  name: "ServerPanel",
  props: Schema.Struct({ open: OpenRow, parts: Schema.Array(Part) }),
  model: Schema.Struct({
    loaded: Schema.NullOr(ServerSettings),
    drafts: Schema.Record(Schema.String, Schema.String),
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** Why a part's save was refused, by part. */
    refused: Schema.Record(Schema.String, Schema.String),
    saving: Schema.NullOr(Part),
    /** Setting up throne's own Access application (connect_access). */
    connecting: Schema.Boolean,
  }),
  message: ServerPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loaded: null,
      drafts: {},
      absent: false,
      error: null,
      refused: {},
      saving: null,
      connecting: false,
    }).run(LoadServerSettings.make()),
  update: {
    Loaded: ($, { loaded }) => $.evolve({ loaded, drafts: draftsOf(loaded), error: null }),
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { name, value }) =>
      $.evolve({ drafts: (drafts) => ({ ...drafts, [name]: value }) }),
    // Saved as it is flipped; a refusal puts it back.
    Toggled: ($, { name, part }) => {
      const value = isOn($.model.drafts[name] ?? "") ? "0" : "1"
      return $.evolve({
        drafts: (drafts) => ({ ...drafts, [name]: value }),
        refused: (refused) => without(refused, part),
      }).run(
        SaveServerSettings.make({
          part,
          access: parts[part].access === true,
          settings: { [name]: value },
        }),
      )
    },
    Saved: ($, { part }) => {
      const loaded = $.model.loaded
      if (loaded === null || $.model.saving !== null) return $.model
      const settings = changesOf(loaded, $.model.drafts, part)
      if (Object.keys(settings).length === 0) return $.model
      return $.evolve({ saving: part, refused: (refused) => without(refused, part) }).run(
        SaveServerSettings.make({ part, access: parts[part].access === true, settings }),
      )
    },
    SucceededSave: ($, { loaded, saved }) =>
      // What was typed elsewhere and not saved yet stays.
      $.evolve({ loaded, drafts: mergeDrafts($.model.drafts, loaded, saved), saving: null }).emit(
        SettingsSectionEvents.Noticed({ text: "Saved the settings." }),
      ),
    FailedSave: ($, { reason, part }) =>
      $.evolve({
        saving: null,
        connecting: false,
        // A switch never stays where it was refused; what was typed does.
        drafts: (drafts) =>
          Object.fromEntries(
            Object.entries(drafts).map(([name, value]) => {
              const one = $.model.loaded?.settings.find((each) => each.name === name)
              return [name, one?.kind === "switch" ? (one.value ?? "") : value]
            }),
          ),
        refused: (refused) => ({ ...refused, [part]: reason }),
      }),
    Connected: ($) => {
      if ($.model.loaded === null || $.model.connecting || $.model.saving !== null) return $.model
      return $.evolve({
        connecting: true,
        refused: (refused) => without(refused, "remote"),
      }).run(ConnectAccess.make())
    },
    SucceededConnect: ($, { loaded }) =>
      $.evolve({
        loaded,
        drafts: mergeDrafts(
          $.model.drafts,
          loaded,
          loaded.settings.filter((one) => one.localOnly).map((one) => one.name),
        ),
        connecting: false,
      }).emit(SettingsSectionEvents.Noticed({ text: "Connected throne's Access application." })),
  },
  view: (h, model) => {
    const loaded = model.loaded
    const wrap = (
      part: Part,
      summary: string | null,
      warn: boolean,
      ...body: View.Children<typeof M.Type, never>
    ) => {
      const { at, description } = parts[part]
      return at === undefined
        ? h.div.key(part).class("flex flex-col gap-3").children(body)
        : Setting(
            h,
            {
              ...at,
              open: h.props.open,
              summary,
              warn,
              hook: `server-${part}`,
              title: settingsRowOf(at.section, at.row)?.title ?? "",
              ...(description === undefined ? {} : { description }),
            },
            ...body,
          )
    }
    if (loaded === null)
      return SettingRows(
        h,
        ...h.props.parts.map((part) =>
          wrap(
            part,
            model.absent ? "Not available" : unread(model.error),
            false,
            model.absent
              ? h.p.class("empty text-13 text-muted").children("Not available on this throne.")
              : model.error !== null
                ? ErrorLine(h, model.error)
                : Loading(h, "Loading throne's settings…"),
          ),
        ),
      )
    const field = (one: ServerSetting, part: Part) => {
      const locked = one.localOnly && loaded.local === false
      const id = h.id(`server-${one.name}`)
      const hint = one.live ? one.hint : `${one.hint} Applies when throne restarts.`
      if (one.kind === "switch")
        return Switch(h, {
          on: isOn(model.drafts[one.name] ?? ""),
          label: one.label,
          hint,
          message: M.Toggled({ name: one.name, part }),
          disabled: locked,
        })
      return FormRow(
        h,
        { label: one.label, for: id },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(id)
            .class(fieldClass("max-w-field min-w-0 font-mono"))
            .attr("type", one.kind === "secret" ? "password" : "text")
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            .attr("autocomplete", one.kind === "secret" ? "new-password" : "off")
            .attr(
              "placeholder",
              one.kind === "secret" && one.set ? "Saved · type a new one to replace it" : "",
            )
            .value(model.drafts[one.name] ?? "")
            .disabled(locked)
            .on("input", ({ value }) => M.Edited({ name: one.name, value })),
          h.p.class("hint text-12 text-muted").children(hint),
        ),
      )
    }
    const status = loaded.accessListener
    const line = status === undefined ? null : listenerLine(status)
    const listener =
      line === null
        ? null
        : h.p
            .class(
              `hint text-12 ${line.tone === "good" ? "text-good" : line.tone === "bad" ? "text-bad" : "text-muted"}`,
            )
            .attr("role", "status")
            .children(line.text)
    const accessChanged = h.props.parts.some(
      (part) =>
        parts[part].access === true &&
        Object.keys(changesOf(loaded, model.drafts, part)).length > 0,
    )
    return SettingRows(
      h,
      ...h.props.parts.map((part) => {
        const own = parts[part].names.flatMap(
          (name) => loaded.settings.find((one) => one.name === name) ?? [],
        )
        const typed = own.filter((one) => one.kind !== "switch")
        const locked = parts[part].access === true && loaded.local === false
        const changed = Object.keys(changesOf(loaded, model.drafts, part)).length > 0
        const saving = model.saving === part
        const refused = model.refused[part]
        return wrap(
          part,
          summaryOf(loaded, part),
          part === "remote" && !!status?.problem,
          refused !== undefined && ErrorLine(h, refused),
          locked &&
            h.p
              .class("setting-locked text-13 text-warn")
              .children(
                "Locked here: who reaches throne changes only from throne on its own machine, never through Cloudflare.",
              ),
          (part === "remote" || part === "access") && listener !== null && listener,
          ...own.filter((one) => one.kind === "switch").map((one) => field(one, part)),
          typed.length > 0 && Form(h, ...typed.map((one) => field(one, part))),
          part === "process" &&
            h.dl
              .class("grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-12 max-md:grid-cols-1")
              .children(
                loaded.process.flatMap((one) => [
                  h.dt.class("text-muted").children(one.name),
                  h.dd.class("text-ink").children(one.value === "" ? "not set" : one.value),
                ]),
              ),
          !locked &&
            typed.length > 0 &&
            h.div.class("flex gap-2").children(
              Button(h, {
                kind: "primary",
                label: saving ? "Saving…" : "Save",
                pending: saving,
              })
                .attr("disabled", changed && !saving ? undefined : "")
                .on("click", M.Saved({ part })),
              part === "remote" &&
                Button(h, {
                  kind: "secondary",
                  label: model.connecting ? "Connecting…" : "Set up with Cloudflare",
                  pending: model.connecting,
                })
                  .attr("disabled", !accessChanged && !model.connecting && !saving ? undefined : "")
                  .on("click", M.Connected()),
            ),
          part === "remote" &&
            !locked &&
            h.p
              .class("hint text-12 text-muted")
              .children(
                "Set up with Cloudflare finds the Access application at the public host name, or makes one admitting the admins, with the Cloudflare token (Connections › Cloudflare), then fills in the team, its audience and the listener's port. Save your changes first.",
              ),
        )
      }),
    )
  },
})
