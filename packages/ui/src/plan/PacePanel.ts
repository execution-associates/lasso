// A project's pace, open (§4d's [Open], §5): the burnup week by week, scope
// as a line over done as bars, the weeks ahead at this pace drawn hollow;
// beside it the numbers the projection rests on. Then its written updates.
// Drawn for any message type, so the project page and the review share it.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { ProjectUpdate, ProjectView } from "@lasso/protocol"
import { addDays, daysBetween, longDate, shortDate } from "./days.ts"
import { againstTarget, byWords, ifGrowsWords, markWords, sparkline, trendWord } from "./lens.ts"

const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

/** The columns: each past week's scope and done, then the weeks ahead at this pace, to its end. */
export const burnupColumns = (project: ProjectView, today: string) => {
  const pace = project.pace
  const past = pace.burnup.map((point) => ({ ...point, ahead: false }))
  const last = past.at(-1)
  const ahead: Array<{ week: string; scope: number; done: number; ahead: boolean }> = []
  if (pace.projected && pace.perWeek > 0 && last !== undefined) {
    const left = pace.scope - pace.done
    const weeks = Math.min(8, Math.ceil(left / pace.perWeek))
    for (let n = 1; n <= weeks; n++)
      ahead.push({
        week: addDays(last.week, n * 7),
        scope: pace.scope,
        done: Math.min(pace.scope, Math.round(pace.done + pace.perWeek * n)),
        ahead: true,
      })
  }
  const columns = [...past, ...ahead]
  const top = Math.max(1, ...columns.map((one) => Math.max(one.scope, one.done)))
  const targetAt =
    project.target === null
      ? -1
      : columns.findIndex((one) => {
          const gap = daysBetween(one.week, project.target!)
          return gap >= 0 && gap < 7
        })
  const todayAt = columns.findIndex((one) => {
    const gap = daysBetween(one.week, today)
    return gap >= 0 && gap < 7
  })
  return { columns, top, targetAt, todayAt }
}

/** The burnup as columns: a bar for done, a tick for scope, hollow where it is projected. */
export const Burnup = <M>(h: Html.H<M>, project: ProjectView, today: string) => {
  const { columns, top, targetAt, todayAt } = burnupColumns(project, today)
  if (columns.length === 0)
    return h.p
      .class("plan-burnup-empty text-12 text-muted")
      .children("No weeks of history yet: the burnup starts with the project's first week.")
  const pct = (n: number) => `${Math.round((n / top) * 100)}%`
  const axis = [top, Math.round(top / 2), 0]
  return h.figure
    .class("plan-burnup flex min-w-0 flex-col gap-1")
    .attr(
      "aria-label",
      `Burnup: ${project.pace.done} of ${project.pace.scope} done, week by week since ${shortDate(columns[0]!.week)}`,
    )
    .children(
      h.div.class("flex min-w-0 gap-2").children(
        h.div
          .class(
            "plan-burnup-axis flex flex-col justify-between text-right font-mono text-11 text-muted",
          )
          .attr("aria-hidden", "true")
          .children(...axis.map((n) => h.span.key(String(n)).children(String(n)))),
        h.div
          .class(
            "plan-burnup-plot flex min-w-0 flex-1 items-stretch gap-1 border-b border-l border-line",
          )
          .children(
            ...columns.map((one, index) =>
              h.div
                .key(one.week)
                .class("plan-burnup-col relative min-w-0 flex-1")
                .attr(
                  "title",
                  `${shortDate(one.week)}: ${one.done} of ${one.scope}${one.ahead ? " at this pace" : ""}`,
                )
                .children(
                  h.span
                    .class(
                      "plan-burnup-done absolute inset-x-0 bottom-0",
                      one.ahead ? "plan-burnup-ahead" : "bg-ink",
                    )
                    .style({ height: pct(one.done) }),
                  h.span
                    .class(
                      "plan-burnup-scope absolute inset-x-0",
                      one.ahead ? "plan-burnup-scope-ahead" : "",
                    )
                    .style({ bottom: pct(one.scope) }),
                  index === targetAt &&
                    h.span
                      .class("plan-burnup-target absolute inset-y-0")
                      .attr("aria-hidden", "true"),
                ),
            ),
          ),
      ),
      h.div
        .class("flex min-w-0 gap-2")
        .attr("aria-hidden", "true")
        .children(
          h.span.class("plan-burnup-axis"),
          h.div.class("flex min-w-0 flex-1 gap-1").children(
            ...columns.map((one, index) => {
              const month = Number(one.week.slice(5, 7)) - 1
              const first =
                index === 0 || columns[index - 1]!.week.slice(5, 7) !== one.week.slice(5, 7)
              return h.span
                .key(one.week)
                .class("flex min-w-0 flex-1 flex-col items-center font-mono text-11 text-muted")
                .children(
                  h.span.children(String(Number(one.week.slice(8, 10)))),
                  h.span.class("text-faint").children(first ? (monthNames[month] ?? "") : " "),
                  index === todayAt && h.span.class("text-accent").children("today"),
                  index === targetAt && h.span.class("text-warn").children("target"),
                )
            }),
          ),
        ),
      h.figcaption
        .class("flex flex-wrap items-center gap-x-4 gap-y-1 text-11 text-muted")
        .children(
          h.span.class("flex items-center gap-2").children(h.span.class("plan-key-scope"), "scope"),
          h.span
            .class("flex items-center gap-2")
            .children(h.span.class("plan-key-done bg-ink"), "done"),
          h.span
            .class("flex items-center gap-2")
            .children(h.span.class("plan-key-done plan-burnup-ahead"), "at this pace"),
        ),
    )
}

const Stat = <M>(
  h: Html.H<M>,
  label: string,
  value: string,
  aside: View.Input<M, never> = false,
  tone = "text-strong",
) =>
  h.div
    .class("plan-stat flex min-h-row items-baseline gap-3 text-13")
    .children(
      h.span.class("plan-stat-label flex-none text-12 text-muted").children(label),
      h.span.class("min-w-0 truncate-1 font-medium", tone).children(value),
      aside !== false &&
        h.span.class("ml-auto min-w-0 truncate-1 text-12 text-muted").children(aside),
    )

/** The numbers the projection rests on, each with what it comes from. */
export const PaceStats = <M>(h: Html.H<M>, project: ProjectView) => {
  const pace = project.pace
  const recent = (values: ReadonlyArray<number>) => `last 4: ${values.slice(-4).join(" ")}`
  return h.div
    .class("plan-pace-stats flex min-w-0 flex-col")
    .children(
      Stat(h, "scope", String(pace.scope), `${pace.done} done`),
      pace.projected
        ? [
            Stat(h, "pace", `${fmt(pace.perWeek)} / wk`, recent(pace.closedWeeks)),
            Stat(h, "scope grows", `+${fmt(pace.growthPerWeek)} / wk`),
            pace.onPaceFor !== null &&
              Stat(
                h,
                "on pace for",
                shortDate(pace.onPaceFor),
                againstTarget(project) ?? false,
                (againstTarget(project) ?? "").includes("after") ? "text-warn" : "text-strong",
              ),
            ifGrowsWords(project) !== null &&
              Stat(h, "if it keeps growing", ifGrowsWords(project)!),
          ]
        : Stat(
            h,
            "projection",
            "too early to project",
            "needs 3 weeks of history and 6 done in the last 4",
            "text-muted",
          ),
      pace.heldUpBy !== null &&
        Stat(h, "held up by", pace.heldUpBy.title, pace.heldUpBy.why, "text-warn"),
      Stat(
        h,
        "closed / wk",
        sparkline(pace.closedWeeks),
        trendWord(pace.closedWeeks, "rising", "falling"),
        "plan-spark font-mono text-ink",
      ),
      Stat(
        h,
        "overdue",
        sparkline(pace.overdueWeeks),
        (pace.overdueWeeks.at(-1) ?? 0) === 0 ? "none now" : `${pace.overdueWeeks.at(-1)} now`,
        "plan-spark font-mono text-ink",
      ),
    )
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

/** One written update: when, its mark, who; then Moved, Next, In the way. */
export const UpdateEntry = <M>(
  h: Html.H<M>,
  update: ProjectUpdate,
  today: string,
  full: boolean,
) => {
  const day = new Date(update.at).toISOString().slice(0, 10)
  const head = h.p
    .class("flex min-w-0 flex-wrap items-center gap-x-2 text-12 text-muted")
    .children(
      h.span
        .class("text-ink")
        .children(daysBetween(day, today) < 7 ? longDate(day) : shortDate(day)),
      h.span.children("·"),
      h.span.class("mark").attr("data-kind", `plan-${update.mark}`).attr("aria-hidden", "true"),
      h.span.children(markWords[update.mark]),
      h.span.children("·"),
      h.span.children(byWords(update.by)),
    )
  if (!full) return h.div.key(update.id).class("plan-update py-1").children(head)
  const line = (label: string, text: string) =>
    text.trim() !== "" &&
    h.div
      .class("plan-update-line text-13")
      .children(
        h.span.class("text-12 text-muted").children(label),
        h.span.class("min-w-0 text-ink wrap-anywhere").children(text),
      )
  return h.div
    .key(update.id)
    .class("plan-update flex flex-col gap-1 py-2")
    .children(
      head,
      line("Moved", update.moved),
      line("Next", update.next),
      line("In the way", update.inTheWay),
    )
}
