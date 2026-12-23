// One webhook's log: what came by it, newest first and live, each with what
// became of it, opening in place to all of it.
import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { ago } from "../domain/time.ts"
import { Problem } from "../jobs/parts.ts"
import { LogWhole, readEntry } from "../log/client.ts"
import { EntryDetail, less, snippet, whoWord } from "../log/LogPage.ts"
import { href, runRoute } from "../routes.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Loading, Skeleton } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Arrival, type Became, listArrivals, retryDelivery } from "./client.ts"

export const WebhookLogMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Searched: { text: Schema.String },
  Loaded: {
    of: Schema.String,
    entries: Schema.Array(Arrival),
    next: Schema.NullOr(Schema.Number),
    older: Schema.Boolean,
  },
  Failed: { of: Schema.String, reason: Schema.String },
  ClickedOlder: {},
  Toggled: { id: Schema.Number },
  Read: { entry: LogWhole },
  FailedRead: { id: Schema.Number, reason: Schema.String },
  ClickedRetry: { route: Schema.String, id: Schema.Number },
  Retried: { reason: Schema.NullOr(Schema.String) },
})
const M = WebhookLogMessage

export const LoadArrivals = Command.make(
  "webhooks/LoadArrivals",
  {
    args: {
      source: Schema.String,
      text: Schema.String,
      before: Schema.NullOr(Schema.Number),
      typed: Schema.Boolean,
    },
    mode: "switch",
  },
  ({ source, text, before, typed }) =>
    Effect.andThen(
      typed ? Effect.sleep("250 millis") : Effect.void,
      Effect.promise(async () => {
        const got = await listArrivals(source, text, before)
        return got.ok
          ? M.Loaded({
              of: text,
              entries: got.value.entries,
              next: got.value.next ?? null,
              older: before !== null,
            })
          : M.Failed({ of: text, reason: got.reason })
      }),
    ),
)
export const ReadArrival = Command.make(
  "webhooks/ReadArrival",
  { args: { id: Schema.Number } },
  ({ id }) =>
    Effect.promise(async () => {
      const got = await readEntry(id)
      return got.ok ? M.Read({ entry: got.value }) : M.FailedRead({ id, reason: got.reason })
    }),
)
export const Retry = Command.make(
  "webhooks/Retry",
  { args: { route: Schema.String, id: Schema.Number } },
  ({ route, id }) =>
    Effect.promise(async () => {
      const got = await retryDelivery(route, id)
      return M.Retried({ reason: got.ok ? null : got.reason })
    }),
)

const words: Record<string, string> = {
  deciding: "being decided",
  waiting: "waiting",
  digest: "in the digest",
  delivered: "delivered",
  logged: "log only",
  shadow: "only watched",
  failed: "failed",
}
/** Records of deliveries are kept this long; the log is kept longer. */
const recordMs = 30 * 86_400_000

/** What became of one, in a few words: each different end once. */
export function endOf(
  arrival: Pick<Arrival, "became" | "run" | "at">,
  now: number,
): { readonly text: string; readonly tone: "bad" | "warn" | "plain" } {
  const { became, run } = arrival
  if (run) return { text: `run ${run.status}`, tone: run.status === "failed" ? "bad" : "plain" }
  if (became.length === 0)
    return {
      text: now - Date.parse(arrival.at) > recordMs ? "no record left" : "log only",
      tone: "plain",
    }
  // The worst first: what each way out came to is in the entry, opened.
  const states = [...new Set(became.map((one) => one.state))].toSorted(
    (a, b) => Number(b === "failed") - Number(a === "failed"),
  )
  return {
    text: states.map((one) => words[one] ?? one).join(", "),
    tone: states.includes("failed") ? "bad" : states.includes("waiting") ? "warn" : "plain",
  }
}

const whyOf = (one: Became): string | undefined =>
  one.error ??
  (one.unclassified !== undefined
    ? `could not be judged: ${one.unclassified}`
    : one.rule === undefined
      ? undefined
      : one.rule === null
        ? "no rule held"
        : `rule: ${one.rule}`)

export const WebhookLog = Html.component({
  name: "WebhookLog",
  props: Schema.Struct({
    id: Schema.String,
    now: Schema.Number,
    /** Whether each arrival says what became of it: a channel server's go straight to its bot. */
    ends: Schema.Boolean,
  }),
  model: Schema.Struct({
    text: Schema.String,
    entries: Schema.NullOr(Schema.Array(Arrival)),
    next: Schema.NullOr(Schema.Number),
    busy: Schema.Boolean,
    older: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    open: Schema.NullOr(Schema.Number),
    whole: Schema.NullOr(LogWhole),
    unread: Schema.NullOr(Schema.String),
  }),
  message: WebhookLogMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      text: "",
      entries: null,
      next: null,
      busy: true,
      older: false,
      error: null,
      open: null,
      whole: null,
      unread: null,
    }).run(LoadArrivals.make({ source: $.props.id, text: "", before: null, typed: false })),
  update: {
    Ticked: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true }).run(
            LoadArrivals.make({
              source: $.props.id,
              text: $.model.text,
              before: null,
              typed: false,
            }),
          ),
    Searched: ($, { text }) =>
      $.evolve({ text, busy: true, open: null, whole: null }).run(
        LoadArrivals.make({ source: $.props.id, text, before: null, typed: true }),
      ),
    Loaded: ($, { of, entries, next, older }) => {
      if (of !== $.model.text) return $.model
      const held = $.model.entries ?? []
      if (older)
        return $.evolve({
          entries: [...held, ...entries],
          next,
          busy: false,
          older: false,
          error: null,
        })
      const last = entries.at(-1)?.id ?? 0
      const rest = held.filter((one) => one.id < last)
      const joins = rest.length > 0 && held.some((one) => one.id >= last)
      return $.evolve({
        entries: joins ? [...entries, ...rest] : entries,
        next: joins ? $.model.next : next,
        busy: false,
        older: false,
        error: null,
      })
    },
    Failed: ($, { of, reason }) =>
      of === $.model.text ? $.evolve({ error: reason, busy: false, older: false }) : $.model,
    ClickedOlder: ($) =>
      $.model.next === null || $.model.older
        ? $.model
        : $.evolve({ busy: true, older: true }).run(
            LoadArrivals.make({
              source: $.props.id,
              text: $.model.text,
              before: $.model.next,
              typed: false,
            }),
          ),
    Toggled: ($, { id }) =>
      $.model.open === id
        ? $.evolve({ open: null, whole: null, unread: null })
        : $.evolve({ open: id, whole: null, unread: null }).run(ReadArrival.make({ id })),
    Read: ($, { entry }) => ($.model.open === entry.id ? $.evolve({ whole: entry }) : $.model),
    FailedRead: ($, { id, reason }) =>
      $.model.open === id ? $.evolve({ unread: reason }) : $.model,
    ClickedRetry: ($, { route, id }) => $.evolve({ error: null }).run(Retry.make({ route, id })),
    Retried: ($, { reason }) =>
      $.evolve({ error: reason, busy: true }).run(
        LoadArrivals.make({ source: $.props.id, text: $.model.text, before: null, typed: false }),
      ),
  },
  subscriptions: () => [
    Subscription.make("webhook-log", "4 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { now, ends } = h.props
    const { entries } = model
    const searching = model.text.trim() !== ""

    const outcome = (one: Became) => {
      const why = whyOf(one)
      return h.li
        .key(String(one.id))
        .class("flex min-w-0 items-baseline gap-2")
        .children(
          h.span
            .class("flex-none", one.state === "failed" ? "text-bad" : "text-ink")
            .children(`${whoWord(one.to ?? "the log")}: ${words[one.state] ?? one.state}`),
          why !== undefined &&
            h.span.class("min-w-0 flex-1 wrap-anywhere text-muted").children(why),
          one.state === "failed" &&
            Button(h, { kind: "link", label: "Send again" }).on(
              "click",
              M.ClickedRetry({ route: one.route, id: one.id }),
            ),
        )
    }

    const row = (entry: Arrival) => {
      const open = model.open === entry.id
      const end = endOf(entry, now)
      const why = less(entry)
      return h.div
        .key(String(entry.id))
        .class("webhook-arrival border-b border-line last:border-b-0")
        .children(
          h.button
            .class(
              "arrival-open flex min-h-row w-full min-w-0 cursor-pointer items-start gap-3 px-panel py-2 text-left hover:bg-hover",
              open && "bg-hover",
            )
            .attr("type", "button")
            .attr("aria-expanded", open ? "true" : "false")
            .on("click", M.Toggled({ id: entry.id }))
            .children(
              h.span
                .class("flex min-w-0 flex-1 flex-col")
                .children(
                  h.span
                    .class("truncate-1 text-13 text-strong")
                    .children(
                      entry.title ?? (entry.from === "" ? "Something" : whoWord(entry.from)),
                    ),
                  h.span
                    .class("truncate-1 text-12 text-muted")
                    .children(...(why === null ? snippet(h, entry.snippet, searching) : [why])),
                ),
              h.span.class("flex flex-none flex-col items-end text-12").children(
                h.span
                  .class("text-muted")
                  .attr("title", new Date(entry.at).toLocaleString())
                  .children(ago(now, Date.parse(entry.at))),
                ends &&
                  h.span
                    .class(
                      "arrival-end",
                      end.tone === "bad"
                        ? "text-bad"
                        : end.tone === "warn"
                          ? "text-warn"
                          : "text-muted",
                    )
                    .children(end.text),
              ),
            ),
          open &&
            h.div
              .class(
                "arrival-detail flex flex-col gap-3 border-t border-line bg-plate-deep px-panel py-3",
              )
              .children(
                entry.became.length > 0 &&
                  h.ul.class("flex flex-col gap-1 text-12").children(...entry.became.map(outcome)),
                entry.run !== undefined &&
                  h.p.class("flex flex-wrap items-baseline gap-2 text-12").children(
                    h.span
                      .class(entry.run.status === "failed" ? "text-bad" : "text-ink")
                      .children(`It started a run, ${entry.run.status}.`),
                    entry.run.error !== undefined &&
                      h.span.class("wrap-anywhere text-muted").children(entry.run.error),
                    ButtonLink(h, href(runRoute(entry.run.id)), {
                      kind: "link",
                      label: "Open the run",
                    }),
                  ),
                model.unread !== null
                  ? Problem(h, model.unread)
                  : model.whole === null
                    ? Loading(h, "Reading it…")
                    : EntryDetail(h, model.whole),
              ),
        )
    }

    return Panel(
      h,
      {
        title: "Log",
        flush: true,
        hook: "webhook-log",
        actions: [
          h.input
            .class(fieldClass("webhook-search w-48"))
            .attr("type", "search")
            .attr("aria-label", "Search this log")
            .attr("placeholder", "Search…")
            .attr("spellcheck", "false")
            .value(model.text)
            .on("input", ({ value }) => M.Searched({ text: value })),
        ],
      },
      model.error !== null && h.div.class("px-panel pt-3").children(Problem(h, model.error)),
      entries === null
        ? model.error === null &&
            h.div.class("p-panel").children(Skeleton(h, { label: "Loading its log…", rows: 4 }))
        : entries.length === 0
          ? h.p
              .class("empty p-panel text-13 text-muted")
              .children(searching ? "Nothing in it matches." : "Nothing has come by it yet.")
          : h.div.children(...entries.map(row)),
      model.next !== null &&
        h.div
          .class("px-panel pb-3")
          .children(
            Button(h, { label: model.older ? "Loading…" : "Older", pending: model.older }).on(
              "click",
              M.ClickedOlder(),
            ),
          ),
    )
  },
})
