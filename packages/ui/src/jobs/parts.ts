// What every Jobs page draws the same way: a run's mark and state, a run's
// row, the page's frame.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { ago } from "../domain/time.ts"
import { href, jobRoute, runRoute } from "../routes.ts"
import { Mark } from "../ui.ts"
import { cx } from "../ui/cx.ts"
import type { RunSummary } from "./client.ts"
import { markOfStatus, statusWords, tookOf, triggerWord } from "./spec.ts"

/** The page under its header: panels on the ground, as the lists lay them. */
export const pageClass = "view view-list ground flex min-h-full flex-col"
export const bodyClass =
  "jobs-body flex min-w-0 flex-col gap-4 px-page pb-6 pt-4 max-md:px-3 max-md:pt-3"

/** A run's state: its mark and its word, in its colour where it wants a look. */
export const RunState = <M>(h: Html.H<M>, status: RunSummary["status"]) =>
  h.span
    .class(
      "run-state inline-flex flex-none items-center gap-2 text-12 font-medium",
      status === "failed" ? "text-bad" : status === "waiting" ? "text-warn" : "text-ink",
    )
    .attr("data-status", status)
    .children(Mark(h, markOfStatus(status), false), statusWords[status])

/** A run as a line: its job and number, how it started, where it is, how long. */
export const RunLine = <M>(
  h: Html.H<M>,
  run: RunSummary,
  now: number,
  options: {
    readonly showJob?: boolean
    readonly actions?: View.Children<M, never>
    /** Inside a row that has its own padding and divider (a selectable one). */
    readonly bare?: boolean
  } = {},
) =>
  h.div
    .key(run.id)
    .class(
      "run-line flex min-w-0 items-center gap-3",
      !options.bare && "min-h-row border-b border-line px-panel py-2 last:border-b-0",
    )
    .children(
      RunState(h, run.status),
      h.a
        .class("run-open flex min-w-0 flex-1 items-baseline gap-2 no-underline")
        .attr("href", href(runRoute(run.id)))
        .children(
          options.showJob !== false &&
            h.span.class("truncate-1 text-13 font-medium text-strong").children(run.job),
          h.span.class("font-mono text-12 tabular text-muted").children(`#${run.n}`),
          h.span
            .class("truncate-1 text-12", run.status === "failed" ? "text-bad" : "text-muted")
            .children(
              run.status === "failed"
                ? `at ${run.step ?? "start"}${run.error ? `: ${run.error}` : ""}`
                : run.status === "running" || run.status === "waiting"
                  ? (run.step ?? "starting")
                  : "",
            ),
        ),
      h.span
        .class("flex-none text-12 text-muted max-md:hidden")
        .children(triggerWord(run.trigger_kind)),
      h.span
        .class("flex-none text-right font-mono text-12 tabular text-muted")
        .children(tookOf(run.started_at, run.ended_at, now)),
      h.span
        .class("min-w-8 flex-none text-right text-12 text-muted")
        .attr("title", new Date(run.started_at).toLocaleString())
        .children(ago(now, run.started_at)),
      options.actions && options.actions.length > 0
        ? h.span.class("flex flex-none items-center gap-2").children(options.actions)
        : false,
    )

/**
 * The last five runs as bars, oldest first: green, red, amber, or muted; a
 * slot no run has filled yet is a low tick, so one run reads as history.
 */
export const Health = <M>(
  h: Html.H<M>,
  runs: ReadonlyArray<RunSummary>,
  /** Each bar opens its run; not inside a link of its own (a card). */
  links = true,
) => {
  const shown = [...runs].slice(0, 5).reverse()
  const bar = (run: RunSummary) =>
    cx(
      "block w-1 rounded-none",
      run.status === "succeeded"
        ? "h-4 bg-good"
        : run.status === "failed"
          ? "h-4 bg-bad"
          : run.status === "waiting"
            ? "h-3 bg-warn"
            : run.status === "cancelled"
              ? "h-2 bg-faint"
              : "h-3 bg-working",
    )
  return h.span
    .class("job-health inline-flex h-4 flex-none items-end gap-px")
    .attr("aria-label", `Last runs: ${runs.map((one) => one.status).join(", ") || "none"}`)
    .children(
      ...Array.from({ length: 5 - shown.length }, (_, index) =>
        h.span
          .key(`empty-${index}`)
          .class("block h-1 w-1 rounded-none bg-line")
          .attr("aria-hidden", "true"),
      ),
      ...shown.map((run) =>
        links
          ? h.a
              .key(run.id)
              .class(bar(run))
              .attr("href", href(runRoute(run.id)))
              .attr("title", `#${run.n} ${statusWords[run.status]}`)
          : h.span
              .key(run.id)
              .class(bar(run))
              .attr("title", `#${run.n} ${statusWords[run.status]}`),
      ),
    )
}

/** A job's name as a link to its page. */
export const JobLink = <M>(h: Html.H<M>, name: string, extra?: string) =>
  h.a
    .class(cx("job-link truncate-1 font-medium text-strong no-underline hover:text-accent", extra))
    .attr("href", href(jobRoute(name)))
    .children(name)

/** An error from throne, where the page shows it. */
export const Problem = <M>(h: Html.H<M>, text: string | null) =>
  text !== null && h.p.class("jobs-problem text-13 text-bad").attr("role", "alert").children(text)

/** A JSON value as text to read: pretty, or as it is when it is a string. */
export const pretty = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : typeof value === "string"
      ? value
      : JSON.stringify(value, null, 2)
