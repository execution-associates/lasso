import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { Intro } from "../ui/Panel.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ErrorLine, State } from "./parts.ts"
import { OpenRow, Setting } from "./Setting.ts"

const Counts = Schema.Struct({
  areas: Schema.Number,
  projects: Schema.Number,
  milestones: Schema.Number,
  tasks: Schema.Number,
  taskEvents: Schema.Number,
  updates: Schema.Number,
  rhythms: Schema.Number,
  rhythmHits: Schema.Number,
  docs: Schema.Number,
  docVersions: Schema.Number,
})
type Counts = typeof Counts.Type

const Exported = Schema.Struct({
  dir: Schema.String,
  exportedAt: Schema.String,
  counts: Counts,
  files: Schema.Number,
})
type Exported = typeof Exported.Type

export const MoveToDuetMessage = UiSchema.TaggedEnum({
  ClickedExport: {},
  SucceededExport: { exported: Exported },
  ClickedSend: {},
  SucceededSend: {},
  Failed: { reason: Schema.String },
})
type MoveToDuetMessage = typeof MoveToDuetMessage.Type
const M = MoveToDuetMessage

export const ExportPlanDocs = Command.make("settings/ExportPlanDocs", {}, () =>
  Effect.promise(async () => {
    const answer = await request("POST", "/api/export/plan-docs")
    if (!answer.ok) return M.Failed({ reason: answer.reason })
    try {
      return M.SucceededExport({ exported: Schema.decodeUnknownSync(Exported)(answer.body) })
    } catch {
      return M.Failed({ reason: "throne's answer made no sense" })
    }
  }),
)

/** What the counts say, as one line: "412 tasks · 31 projects · …". */
export const countsLine = (counts: Counts): string =>
  [
    `${counts.tasks} tasks (${counts.taskEvents} history entries)`,
    `${counts.areas} areas`,
    `${counts.projects} projects`,
    `${counts.milestones} milestones`,
    `${counts.updates} updates`,
    `${counts.rhythms} rhythms (${counts.rhythmHits} hits)`,
    `${counts.docs} docs (${counts.docVersions} saved versions)`,
  ].join(" · ")

/** What Duet's coordinator is told: where the export is, and how to import it. */
export const duetMessage = (exported: Exported): string =>
  [
    `Throne's Plan and Library export is ready on throne's machine at ${exported.dir} (manifest.json lists every file with its sha256).`,
    `It holds ${countsLine(exported.counts)}.`,
    "Every task, area, project, rhythm and doc carries its throne id (throneId): import only the ids Duet does not already hold, plus the docs, then reply with how many of each kind Duet holds, so Stephan can confirm before throne removes anything. Nothing in throne has been changed or marked.",
  ].join(" ")

export const SendExportToDuet = Command.make(
  "settings/SendExportToDuet",
  { args: { message: Schema.String } },
  ({ message }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/duet/send", {
        message,
        from: "Stephan, from throne's Settings",
      })
      return answer.ok ? M.SucceededSend() : M.Failed({ reason: answer.reason })
    }),
)

const Model = Schema.Struct({
  exporting: Schema.Boolean,
  exported: Schema.NullOr(Exported),
  sending: Schema.Boolean,
  sentAt: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})

/**
 * Settings › Server › Export Plan and the Library: writes everything both hold
 * to a folder on this machine (export_plan_docs) and hands Duet's coordinator
 * its path. Only reads: nothing in throne is changed.
 */
export const MoveToDuetPanel = Html.component({
  name: "MoveToDuetPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Model,
  message: MoveToDuetMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ exporting: false, exported: null, sending: false, sentAt: null, error: null }),
  update: {
    ClickedExport: ($) =>
      $.model.exporting
        ? $.model
        : $.evolve({ exporting: true, error: null }).run(ExportPlanDocs.make()),
    SucceededExport: ($, { exported }) =>
      $.evolve({ exporting: false, exported, sentAt: null }).emit(
        SettingsSectionEvents.Noticed({ text: `Exported to ${exported.dir}` }),
      ),
    ClickedSend: ($) =>
      $.model.exported === null || $.model.sending
        ? $.model
        : $.evolve({ sending: true, error: null }).run(
            SendExportToDuet.make({ message: duetMessage($.model.exported) }),
          ),
    SucceededSend: ($) =>
      $.evolve({ sending: false, sentAt: new Date().toISOString() }).emit(
        SettingsSectionEvents.Noticed({ text: "Duet's coordinator has the export's path." }),
      ),
    Failed: ($, { reason }) => $.evolve({ exporting: false, sending: false, error: reason }),
  },
  view: (h, model) =>
    Setting(
      h,
      {
        section: "server",
        row: "export",
        open: h.props.open,
        summary: model.exported === null ? "Plan and the Library" : "Exported",
        title: "Export Plan and the Library",
        hook: "move-to-duet",
      },
      Intro(
        h,
        "Writes everything Plan and the Library hold to a folder on this machine: every task with its throne id and history, areas, projects, milestones, updates, rhythms, and each doc as Markdown with its saved versions. Send to Duet gives Duet's coordinator the folder, to import what it does not already hold. It only reads: nothing in throne is changed.",
      ),
      model.error !== null && ErrorLine(h, model.error),
      model.exported !== null &&
        h.div
          .class("flex flex-col gap-1 text-13")
          .attr("role", "status")
          .children(
            h.span.class("text-strong").children(countsLine(model.exported.counts)),
            h.span
              .class("font-mono text-12 text-muted wrap-anywhere")
              .children(`${model.exported.dir} · ${model.exported.files} files`),
            model.sentAt !== null &&
              State(h, "running", "Sent to Duet; it replies with the counts it holds"),
          ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        Button(h, {
          kind: model.exported === null ? "primary" : "secondary",
          label: model.exporting
            ? "Exporting…"
            : model.exported === null
              ? "Export"
              : "Export again",
          pending: model.exporting,
        })
          .disabled(model.exporting)
          .on("click", M.ClickedExport()),
        model.exported !== null &&
          Button(h, {
            kind: "primary",
            label: model.sending
              ? "Sending…"
              : model.sentAt === null
                ? "Send to Duet"
                : "Send again",
            pending: model.sending,
          })
            .disabled(model.sending)
            .on("click", M.ClickedSend()),
      ),
    ),
})
