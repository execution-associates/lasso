import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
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

const Section = Schema.Literals(["access", "notifications", "browsers", "machines", "agents"])
type Section = typeof Section.Type

export const ServerPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: ServerSettings },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { name: Schema.String, value: Schema.String },
  Toggled: { name: Schema.String },
  Saved: { section: Section },
  SucceededSave: { loaded: ServerSettings, section: Section },
  FailedSave: { reason: Schema.String, section: Section },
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
    args: { section: Section, settings: Schema.Record(Schema.String, Schema.String) },
    mode: "queue",
  },
  ({ section, settings }) =>
    Effect.promise(async () => {
      const answer = await saveServerSettings(section === "access", settings)
      return answer.ok
        ? M.SucceededSave({ loaded: answer.value, section })
        : M.FailedSave({ reason: answer.reason, section })
    }),
)

export const ConnectAccess = Command.make("settings/ConnectAccess", {}, () =>
  Effect.promise(async () => {
    const answer = await connectAccess()
    return answer.ok
      ? M.SucceededConnect({ loaded: answer.value })
      : M.FailedSave({ reason: answer.reason, section: "access" })
  }),
)

const sections: ReadonlyArray<{
  readonly id: Section
  readonly title: string
  readonly description: string
}> = [
  {
    id: "access",
    title: "Access",
    description:
      "Who reaches lasso through Cloudflare Access, and its apps for bots. These change only from this machine's own lasso, never through Access.",
  },
  {
    id: "notifications",
    title: "Notifications",
    description: "How lasso's notifications and answers reach you and your agents.",
  },
  { id: "browsers", title: "Browsers", description: "The browsers lasso launches." },
  { id: "machines", title: "Machines", description: "How programs start on your machines." },
  { id: "agents", title: "Agents", description: "Naming agents, and who administers chat." },
]

/** What a field starts as: a value, a switch's "1"/"0", or "" for a secret (typed anew to replace). */
const draftsOf = (loaded: ServerSettings): Record<string, string> =>
  Object.fromEntries(
    loaded.settings.map((one) => [one.name, one.kind === "secret" ? "" : (one.value ?? "")]),
  )

/** One line on where the Access listener stands, for the Access panel. */
const listenerLine = (
  status: AccessListenerStatus,
): { readonly tone: "good" | "bad" | "muted"; readonly text: string } => {
  const fromEnv =
    status.from === "environment"
      ? " Set by LASSO_LISTEN_ACCESS in /etc/lasso.env, which wins over the port here."
      : ""
  if (status.listening && status.address !== null)
    return {
      tone: "good",
      text: `Listening for Cloudflare Access on ${status.address}: point your tunnel's public hostname at http://${status.address}.${fromEnv}`,
    }
  if (status.problem !== null) return { tone: "bad", text: `${status.problem}${fromEnv}` }
  return {
    tone: "muted",
    text: "No Access listener: set its port to reach lasso through a Cloudflare Tunnel.",
  }
}

/** A switch is on unless it is "0". */
const isOn = (value: string) => value !== "0"

/** The settings of a section that changed: a secret only when a new one was typed. */
const changesOf = (
  loaded: ServerSettings,
  drafts: Readonly<Record<string, string>>,
  section: Section,
): Record<string, string> =>
  Object.fromEntries(
    loaded.settings
      .filter((one) => one.section === section)
      .flatMap((one): ReadonlyArray<[string, string]> => {
        const draft = drafts[one.name] ?? ""
        if (one.kind === "secret") return draft === "" ? [] : [[one.name, draft]]
        return draft === (one.value ?? "") ? [] : [[one.name, draft]]
      }),
  )

/**
 * Settings › Server: lasso's own settings, kept in lasso's database, a panel a part:
 * Access (who reaches lasso: changed only from this machine), Notifications,
 * Browsers, Machines and Agents, each with its Save. A secret is typed into a
 * masked field and never shown again. A setting that is not read live says it
 * applies when lasso restarts. Last, the process's own, read-only: the port and
 * the listeners, set in /etc/lasso.env.
 */
export const ServerPanel = Html.component({
  name: "ServerPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    loaded: Schema.NullOr(ServerSettings),
    drafts: Schema.Record(Schema.String, Schema.String),
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** Why a section's save was refused, by section. */
    refused: Schema.Record(Schema.String, Schema.String),
    saving: Schema.NullOr(Section),
    /** Setting up lasso's own Access application (connect_access). */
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
    Toggled: ($, { name }) =>
      $.evolve({
        drafts: (drafts) => ({ ...drafts, [name]: isOn(drafts[name] ?? "") ? "0" : "1" }),
      }),
    Saved: ($, { section }) => {
      const loaded = $.model.loaded
      if (loaded === null || $.model.saving !== null) return $.model
      const settings = changesOf(loaded, $.model.drafts, section)
      if (Object.keys(settings).length === 0) return $.model
      return $.evolve({
        saving: section,
        refused: (refused) =>
          Object.fromEntries(Object.entries(refused).filter(([key]) => key !== section)),
      }).run(SaveServerSettings.make({ section, settings }))
    },
    SucceededSave: ($, { loaded, section }) => {
      // The other sections keep what was typed in them and not saved yet.
      const fresh = draftsOf(loaded)
      const drafts = Object.fromEntries(
        loaded.settings.map((one) => [
          one.name,
          one.section === section ? (fresh[one.name] ?? "") : ($.model.drafts[one.name] ?? ""),
        ]),
      )
      return $.evolve({ loaded, drafts, saving: null }).emit(
        SettingsSectionEvents.Noticed({ text: "Saved the settings." }),
      )
    },
    FailedSave: ($, { reason, section }) =>
      $.evolve({
        saving: null,
        connecting: false,
        refused: (refused) => ({ ...refused, [section]: reason }),
      }),
    Connected: ($) => {
      if ($.model.loaded === null || $.model.connecting || $.model.saving !== null) return $.model
      return $.evolve({
        connecting: true,
        refused: (refused) =>
          Object.fromEntries(Object.entries(refused).filter(([key]) => key !== "access")),
      }).run(ConnectAccess.make())
    },
    SucceededConnect: ($, { loaded }) => {
      const fresh = draftsOf(loaded)
      const drafts = Object.fromEntries(
        loaded.settings.map((one) => [
          one.name,
          one.section === "access" ? (fresh[one.name] ?? "") : ($.model.drafts[one.name] ?? ""),
        ]),
      )
      return $.evolve({ loaded, drafts, connecting: false }).emit(
        SettingsSectionEvents.Noticed({ text: "Connected lasso's Access application." }),
      )
    },
  },
  view: (h, model) => {
    const loaded = model.loaded
    if (model.absent)
      return Panel(
        h,
        { title: "Server", hook: "server" },
        h.p.class("empty text-13 text-muted").children("Not available on this lasso."),
      )
    if (loaded === null)
      return Panel(
        h,
        { title: "Server", hook: "server" },
        model.error !== null &&
          h.p.class("hint text-12 text-bad").attr("role", "alert").children(model.error),
        model.error === null && Loading(h, "Loading lasso's settings…"),
      )
    const field = (one: ServerSetting) => {
      const id = h.id(`server-${one.name}`)
      const hint = one.live ? one.hint : `${one.hint} Applies when lasso restarts.`
      if (one.kind === "switch")
        return Switch(h, {
          on: isOn(model.drafts[one.name] ?? ""),
          label: one.label,
          hint,
          message: M.Toggled({ name: one.name }),
        })
      return FormRow(
        h,
        { label: one.label, for: id },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(id)
            .class(fieldClass("max-w-field min-w-0 flex-1 font-mono"))
            .attr("type", one.kind === "secret" ? "password" : "text")
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            .attr("autocomplete", one.kind === "secret" ? "new-password" : "off")
            .attr(
              "placeholder",
              one.kind === "secret" && one.set ? "Saved · type a new one to replace it" : "",
            )
            .value(model.drafts[one.name] ?? "")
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
    const panels = sections.map((section) => {
      const own = loaded.settings.filter((one) => one.section === section.id)
      const changed = Object.keys(changesOf(loaded, model.drafts, section.id)).length > 0
      const saving = model.saving === section.id
      const refused = model.refused[section.id]
      return Panel(
        h,
        { title: section.title, hook: `server-${section.id}`, description: section.description },
        refused !== undefined &&
          h.p.class("hint text-12 text-bad").attr("role", "alert").children(refused),
        section.id === "access" && listener !== null && listener,
        Form(h, ...own.filter((one) => one.kind !== "switch").map(field)),
        ...own.filter((one) => one.kind === "switch").map(field),
        h.div.class("flex gap-2").children(
          Button(h, {
            kind: "primary",
            label: saving ? "Saving…" : `Save ${section.title.toLowerCase()}`,
            pending: saving,
          })
            .attr("disabled", changed && !saving ? undefined : "")
            .on("click", M.Saved({ section: section.id })),
          section.id === "access" &&
            Button(h, {
              kind: "secondary",
              label: model.connecting ? "Connecting…" : "Set up with Cloudflare",
              pending: model.connecting,
            })
              .attr("disabled", !changed && !model.connecting && !saving ? undefined : "")
              .on("click", M.Connected()),
        ),
        section.id === "access" &&
          h.p
            .class("hint text-12 text-muted")
            .children(
              "Set up with Cloudflare finds the Access application at the public host name, or makes one admitting the admins, with the Cloudflare token, then fills in the team, its audience and the listener's port. Save your changes first.",
            ),
      )
    })
    return PanelStack(
      h,
      ...panels,
      Panel(
        h,
        {
          title: "This process",
          hook: "server-process",
          description:
            "Where this lasso listens: set in /etc/lasso.env, read when lasso starts, never changed here.",
        },
        h.dl
          .class("grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-12 max-md:grid-cols-1")
          .children(
            loaded.process.flatMap((one) => [
              h.dt.class("text-muted").children(one.name),
              h.dd.class("text-ink").children(one.value === "" ? "not set" : one.value),
            ]),
          ),
      ),
    )
  },
})
