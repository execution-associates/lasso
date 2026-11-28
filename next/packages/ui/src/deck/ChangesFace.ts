import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { Changes, type DiffLine, parseDiff, statusMark } from "../domain/diff.ts"

export const ChangesFaceMessage = UiSchema.TaggedEnum({
  /** The terminal is at a turn the changes were not read for yet. */
  ReachedTurn: {},
  ClickedRefresh: {},
  SucceededLoadChanges: { changes: Changes },
  FailedLoadChanges: { reason: Schema.String },
})

const decodeChanges = Schema.decodeUnknownSync(Changes)

export const LoadChanges = Command.make(
  "deck/LoadChanges",
  { args: { address: Schema.String } },
  ({ address }) =>
    Effect.promise(async () => {
      try {
        const response = await fetch(`/api/changes?${new URLSearchParams({ t: address })}`)
        const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
        if (!response.ok) {
          return ChangesFaceMessage.FailedLoadChanges({
            reason: typeof answer.error === "string" ? answer.error : `HTTP ${response.status}`,
          })
        }
        return ChangesFaceMessage.SucceededLoadChanges({ changes: decodeChanges(answer) })
      } catch {
        return ChangesFaceMessage.FailedLoadChanges({ reason: "lasso did not answer" })
      }
    }),
)

/** How many diff lines are drawn; a longer diff says it was cut. */
const drawn = 6000

const ChangesFaceProps = Schema.Struct({
  address: Schema.String,
  /** The terminal's turn: each one that ends may have changed the folder. */
  turn: Schema.Number,
})

const ChangesFaceModel = Schema.Struct({
  /** The last answer; it stays on screen while a newer one loads. */
  changes: Schema.NullOr(Changes),
  loading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

const lineClass: Record<DiffLine["kind"], string> = {
  hunk: "diff-line diff-hunk",
  added: "diff-line diff-added",
  removed: "diff-line diff-removed",
  context: "diff-line",
  note: "diff-line diff-note",
}

const lineSign: Record<DiffLine["kind"], string> = {
  hunk: "",
  added: "+",
  removed: "-",
  context: " ",
  note: "",
}

/**
 * What a terminal's folder has changed since its last commit: the branch,
 * the files, and the diff. It reads again each time the terminal ends a turn.
 */
export const ChangesFace = Html.component({
  name: "ChangesFace",
  props: ChangesFaceProps,
  model: ChangesFaceModel,
  message: ChangesFaceMessage,
  restore: false,
}).make({
  init: ($) => $.set({ changes: null, loading: true, error: null }),
  update: {
    ReachedTurn: ($) =>
      $.evolve({ loading: true }).run(LoadChanges.make({ address: $.props.address })),
    ClickedRefresh: ($) =>
      $.evolve({ loading: true }).run(LoadChanges.make({ address: $.props.address })),
    SucceededLoadChanges: ($, { changes }) => $.evolve({ changes, loading: false, error: null }),
    FailedLoadChanges: ($, { reason }) => $.evolve({ loading: false, error: reason }),
  },
  subscriptions: ({ props }) => [
    // Starts once per turn, so mounting reads and every later turn reads again.
    Subscription.make("turn", [props.address, props.turn], () =>
      Stream.make(ChangesFaceMessage.ReachedTurn()),
    ),
  ],
  view: (h, model) => {
    const changes = model.changes
    const files = changes ? parseDiff(changes.diff) : []
    let left = drawn
    const shown = files.map((file) => {
      const lines = file.lines.slice(0, Math.max(0, left))
      left -= lines.length
      return { path: file.path, lines, cut: lines.length < file.lines.length }
    })
    const untracked = changes?.files.filter((file) => file.status === "untracked").length ?? 0
    return h.section
      .class("changes")
      .attr("aria-label", "Changes")
      .attr("aria-busy", model.loading ? "true" : "false")
      .children(
        h.header.class("changes-head").children(
          h.span
            .class("changes-branch")
            .children(
              changes === null
                ? "Reading the folder…"
                : !changes.repository
                  ? "Not a repository"
                  : (changes.branch ?? "No branch"),
            ),
          changes?.repository === true &&
            h.span
              .class("changes-count")
              .children(
                changes.files.length === 0
                  ? "No changes"
                  : `${changes.files.length} changed file${changes.files.length === 1 ? "" : "s"}`,
              ),
          h.button
            .class("changes-refresh")
            .on("click", ChangesFaceMessage.ClickedRefresh())
            .children(model.loading ? "Reading…" : "Refresh"),
        ),
        model.error !== null &&
          h.p
            .class("changes-note changes-error")
            .attr("role", "alert")
            .children(`The changes could not be read: ${model.error}`),
        changes !== null &&
          !changes.repository &&
          h.p
            .class("changes-note")
            .children("This folder is not in a git repository, so there is nothing to compare."),
        changes?.repository === true &&
          changes.files.length === 0 &&
          h.p.class("changes-note").children("Nothing has changed since the last commit."),
        changes !== null &&
          changes.files.length > 0 &&
          h.div.class("changes-body").children(
            h.ul
              .class("changes-files")
              .attr("aria-label", "Changed files")
              .children(
                changes.files.map((file) =>
                  h.li
                    .key(file.path)
                    .class("changes-file")
                    .attr("data-status", file.status)
                    .children(
                      h.span
                        .class("changes-mark")
                        .attr("title", file.status)
                        .children(statusMark(file.status)),
                      // Cut from the left, where paths agree; the mark keeps the slashes in place.
                      h.span.class("changes-path").children(`‎${file.path}`),
                    ),
                ),
              ),
            h.div.class("diff").children(
              shown.map(
                (file) =>
                  file.lines.length > 0 &&
                  h.section
                    .key(file.path)
                    .class("diff-file")
                    .attr("aria-label", file.path)
                    .children(
                      h.h3.class("diff-name").children(file.path),
                      h.div
                        .class("diff-scroll")
                        .children(
                          h.div
                            .class("diff-lines")
                            .children(
                              file.lines.map((line) =>
                                h.div
                                  .class(lineClass[line.kind])
                                  .children(
                                    h.span.class("diff-sign").children(lineSign[line.kind]),
                                    line.text === "" ? "​" : line.text,
                                  ),
                              ),
                            ),
                        ),
                      file.cut && h.p.class("changes-note").children("The rest is not drawn."),
                    ),
              ),
              (changes.truncated || left <= 0) &&
                h.p.class("changes-note").children("The diff is long and was cut short."),
              untracked > 0 &&
                h.p
                  .class("changes-note")
                  .children(
                    `${untracked} untracked file${untracked === 1 ? " is" : "s are"} new to git, so the diff does not show ${untracked === 1 ? "it" : "them"}.`,
                  ),
            ),
          ),
      )
  },
})
