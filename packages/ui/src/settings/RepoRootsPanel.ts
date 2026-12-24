import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { loadProjectRoots, setProjectRoots } from "../client.ts"
import { areaClass } from "../ui/Field.ts"
import { Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ErrorLine } from "./parts.ts"
import { count, OpenRow, Setting, unread } from "./Setting.ts"

export const RepoRootsPanelMessage = UiSchema.TaggedEnum({
  SucceededLoadRoots: { roots: Schema.Array(Schema.String) },
  EditedRoots: { value: Schema.String },
  BlurredRoots: {},
  SucceededSaveRoots: { roots: Schema.Array(Schema.String) },
  FailedRoots: { reason: Schema.String },
})
const M = RepoRootsPanelMessage

export const LoadRoots = Command.make("settings/LoadProjectRoots", {}, () =>
  Effect.promise(async () => {
    const answer = await loadProjectRoots()
    return answer.ok
      ? M.SucceededLoadRoots({ roots: answer.value })
      : M.FailedRoots({ reason: answer.reason })
  }),
)

export const SaveRoots = Command.make(
  "settings/SaveProjectRoots",
  { args: { roots: Schema.Array(Schema.String) } },
  ({ roots }) =>
    Effect.promise(async () => {
      const answer = await setProjectRoots(roots)
      return answer.ok
        ? M.SucceededSaveRoots({ roots: answer.value })
        : M.FailedRoots({ reason: answer.reason })
    }),
)

/** The folders as the textarea holds them: one a line. */
const linesOf = (text: string) =>
  text
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one !== "")

/**
 * Settings › Agents › Repo folders: where the new-agent dialog looks
 * for repositories, one folder a line, saved when the field is left.
 */
export const RepoRootsPanel = Html.component({
  name: "RepoRootsPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    /** As typed: one a line; null until read. */
    roots: Schema.NullOr(Schema.String),
    /** As last saved, to tell an edit from a blur. */
    savedRoots: Schema.Array(Schema.String),
    rootsError: Schema.NullOr(Schema.String),
  }),
  message: RepoRootsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ roots: null, savedRoots: [], rootsError: null }).run(LoadRoots.make()),
  update: {
    SucceededLoadRoots: ($, { roots }) =>
      $.evolve({ roots: roots.join("\n"), savedRoots: [...roots], rootsError: null }),
    EditedRoots: ($, { value }) => $.evolve({ roots: value }),
    // Saved when the field is left, as today's throne does, and only when it changed.
    BlurredRoots: ($) => {
      const lines = linesOf($.model.roots ?? "")
      return $.model.roots === null || lines.join("\n") === $.model.savedRoots.join("\n")
        ? $.model
        : $.run(SaveRoots.make({ roots: lines }))
    },
    SucceededSaveRoots: ($, { roots }) =>
      $.evolve({ roots: roots.join("\n"), savedRoots: [...roots], rootsError: null }).emit(
        SettingsSectionEvents.Changed({ what: "projects" }),
        SettingsSectionEvents.Noticed({ text: "Saved the folders to look in" }),
      ),
    FailedRoots: ($, { reason }) => $.evolve({ rootsError: reason }),
  },
  view: (h, model) =>
    Setting(
      h,
      {
        section: "agents",
        row: "repos",
        open: h.props.open,
        summary:
          model.roots === null
            ? unread(model.rootsError)
            : count(linesOf(model.roots).length, "folder"),
        title: "Git repos directories",
        hook: "repo-roots",
        description:
          "Where the new-agent dialog looks for repositories on this machine, each one or two levels down.",
      },
      model.rootsError !== null && ErrorLine(h, model.rootsError),
      model.roots === null && model.rootsError === null
        ? Loading(h, "Loading the folders…")
        : h.div.class("flex flex-col gap-1").children(
            h.textarea
              .id(h.id("roots"))
              .class(areaClass("roots font-mono"))
              .attr("aria-label", "Git repos directories")
              .attr("rows", "3")
              .attr("spellcheck", "false")
              .attr("placeholder", "~/projects")
              .value(model.roots ?? "")
              .on("input", ({ value }) => M.EditedRoots({ value }))
              .on("blur", M.BlurredRoots()),
            Hint(h, "One folder a line; ~ is your home folder. Saved when you leave the field."),
          ),
    ),
})
