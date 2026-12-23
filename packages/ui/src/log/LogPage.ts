import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { ago } from "../domain/time.ts"
import { Icon, type IconName } from "../icons.ts"
import { bodyClass, pageClass, Problem } from "../jobs/parts.ts"
import { href, logRoute, pushesRoute, settingsRoute } from "../routes.ts"
import { Bar } from "../ui.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Loading, Skeleton } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { LogHit, LogKind, LogWhole, readEntry, searchLog } from "./client.ts"

const Kind = Schema.NullOr(LogKind)

export const LogPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Searched: { text: Schema.String },
  PickedKind: { kind: Kind },
  /** `of`: the search it answers, so an answer to an earlier one is dropped. */
  Loaded: {
    of: Schema.String,
    entries: Schema.Array(LogHit),
    next: Schema.NullOr(Schema.Number),
    /** An older page, under the ones shown. */
    older: Schema.Boolean,
  },
  Failed: { of: Schema.String, reason: Schema.String },
  ClickedOlder: {},
  Toggled: { id: Schema.Number },
  Read: { entry: LogWhole },
  FailedRead: { id: Schema.Number, reason: Schema.String },
})
const M = LogPageMessage

const searchOf = (text: string, kind: LogKind | null) => JSON.stringify([text.trim(), kind])

export const SearchLog = Command.make(
  "log/SearchLog",
  {
    args: {
      text: Schema.String,
      kind: Kind,
      before: Schema.NullOr(Schema.Number),
      /** While the person types: only what they stop at is asked. */
      typed: Schema.Boolean,
    },
    mode: "switch",
  },
  ({ text, kind, before, typed }) =>
    // The pause is Effect's own: what is typed next interrupts it, and nothing is asked.
    Effect.andThen(
      typed ? Effect.sleep("250 millis") : Effect.void,
      Effect.promise(async () => {
        const of = searchOf(text, kind)
        const got = await searchLog({ query: text, kind, ...(before === null ? {} : { before }) })
        return got.ok
          ? M.Loaded({
              of,
              entries: got.value.entries,
              next: got.value.next ?? null,
              older: before !== null,
            })
          : M.Failed({ of, reason: got.reason })
      }),
    ),
)

export const ReadLogEntry = Command.make(
  "log/ReadLogEntry",
  { args: { id: Schema.Number } },
  ({ id }) =>
    Effect.promise(async () => {
      const got = await readEntry(id)
      return got.ok ? M.Read({ entry: got.value }) : M.FailedRead({ id, reason: got.reason })
    }),
)

export const kindWords: Record<LogKind, { word: string; icon: IconName }> = {
  push: { word: "Pushes", icon: "channel" },
  message: { word: "Messages", icon: "chat" },
  tool_call: { word: "Tool calls", icon: "tool-mcp" },
}

/** The log's two faces: what passed through, and what is pushed in and where it goes. */
export const LogTabs = <N>(h: Html.H<N>, tab: "log" | "pushes") =>
  Segmented(h, {
    label: "Log",
    hook: "log-tabs",
    items: [
      { label: "Log", on: tab === "log", href: href(logRoute) },
      { label: "Pushes", on: tab === "pushes", href: href(pushesRoute) },
    ],
  })

/** `bot:ops` as a person reads it. */
export const whoWord = (who: string): string => {
  const [kind, ...rest] = who.split(":")
  const name = rest.join(":")
  switch (kind) {
    case "bot":
    case "person":
    case "server":
    case "job":
      return name
    case "agent":
      return name === "" ? "agent" : `agent ${name}`
    case "duet":
      return name === "Claude" || name === "" ? "Duet" : `Duet ${name}`
    default:
      return who
  }
}

/** Why an entry shows less than what passed. */
const less = (entry: Pick<LogHit, "state" | "why">): string | null =>
  entry.state === "excluded"
    ? `Kept out by ${entry.why ?? "an exclusion"}`
    : entry.state === "names"
      ? (entry.why ?? "Its content is not kept")
      : null

/** A snippet's text with what the search matched, which the server marks **so**. */
const snippet = <N>(h: Html.H<N>, text: string, searching: boolean) =>
  searching
    ? text
        .split(/\*\*/)
        .map((part, at) =>
          at % 2 === 1
            ? h.mark.key(String(at)).class("bg-transparent font-medium text-strong").children(part)
            : part,
        )
    : [text]

/**
 * The log: everything that passed through lasso, newest first and live, found
 * by its words, its names or a part of either. An entry opens in place to all
 * of it. What is kept is Settings › Server › Log.
 */
export const LogPage = Html.component({
  name: "LogPage",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({
    text: Schema.String,
    kind: Kind,
    entries: Schema.NullOr(Schema.Array(LogHit)),
    next: Schema.NullOr(Schema.Number),
    loadingOlder: Schema.Boolean,
    /** A search is on its way. */
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    open: Schema.NullOr(Schema.Number),
    whole: Schema.NullOr(LogWhole),
    unread: Schema.NullOr(Schema.String),
  }),
  message: LogPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      text: "",
      kind: null,
      entries: null,
      next: null,
      loadingOlder: false,
      busy: true,
      error: null,
      open: null,
      whole: null,
      unread: null,
    }).run(SearchLog.make({ text: "", kind: null, before: null, typed: false })),
  update: {
    // One search at a time: a slow one is not joined by another every tick.
    Ticked: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true }).run(
            SearchLog.make({
              text: $.model.text,
              kind: $.model.kind,
              before: null,
              typed: false,
            }),
          ),
    Searched: ($, { text }) =>
      $.evolve({ text, busy: true, open: null, whole: null }).run(
        SearchLog.make({ text, kind: $.model.kind, before: null, typed: true }),
      ),
    PickedKind: ($, { kind }) =>
      $.evolve({ kind, busy: true, open: null, whole: null }).run(
        SearchLog.make({ text: $.model.text, kind, before: null, typed: false }),
      ),
    Loaded: ($, { of, entries, next, older }) => {
      if (of !== searchOf($.model.text, $.model.kind)) return $.model
      const held = $.model.entries ?? []
      if (older)
        return $.evolve({
          entries: [...held, ...entries],
          next,
          loadingOlder: false,
          busy: false,
          error: null,
        })
      // The newest page again, over the older ones already read while it still reaches them.
      const last = entries.at(-1)?.id ?? 0
      const rest = held.filter((one) => one.id < last)
      const joins = rest.length > 0 && held.some((one) => one.id >= last)
      return $.evolve({
        entries: joins ? [...entries, ...rest] : entries,
        next: joins ? $.model.next : next,
        busy: false,
        loadingOlder: false,
        error: null,
      })
    },
    Failed: ($, { of, reason }) =>
      of === searchOf($.model.text, $.model.kind)
        ? $.evolve({ error: reason, loadingOlder: false, busy: false })
        : $.model,
    ClickedOlder: ($) =>
      $.model.next === null || $.model.loadingOlder
        ? $.model
        : $.evolve({ loadingOlder: true, busy: true }).run(
            SearchLog.make({
              text: $.model.text,
              kind: $.model.kind,
              before: $.model.next,
              typed: false,
            }),
          ),
    Toggled: ($, { id }) =>
      $.model.open === id
        ? $.evolve({ open: null, whole: null, unread: null })
        : $.evolve({ open: id, whole: null, unread: null }).run(ReadLogEntry.make({ id })),
    Read: ($, { entry }) => ($.model.open === entry.id ? $.evolve({ whole: entry }) : $.model),
    FailedRead: ($, { id, reason }) =>
      $.model.open === id ? $.evolve({ unread: reason }) : $.model,
  },
  subscriptions: () => [
    Subscription.make("log", "3 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { now } = h.props
    const { entries } = model
    const searching = model.text.trim() !== ""

    const detail = (entry: LogHit) => {
      const whole = model.whole
      if (model.unread !== null) return Problem(h, model.unread)
      if (whole === null) return Loading(h, "Reading the entry…")
      const fact = (label: string, value: string) =>
        h.div
          .class("flex min-w-0 gap-3")
          .children(
            h.dt.class("w-16 flex-none text-muted").children(label),
            h.dd.class("min-w-0 wrap-anywhere text-ink").children(value),
          )
      const block = (label: string, text: string) =>
        h.pre
          .class(
            "max-h-96 overflow-auto rounded-control border border-line bg-plate p-3 font-mono text-12 whitespace-pre-wrap wrap-anywhere text-ink",
          )
          .attr("tabindex", "0")
          .attr("role", "group")
          .attr("aria-label", label)
          .children(text)
      const why = less(whole)
      return h.div
        .class("flex min-w-0 flex-col gap-3")
        .children(
          h.dl
            .class("flex flex-col gap-1 text-12")
            .children(
              fact("When", new Date(whole.at).toLocaleString()),
              whole.from !== "" && fact("From", whole.from),
              whole.to !== "" && fact("To", whole.to),
              fact("Through", whole.source),
              whole.thread !== undefined && fact("Thread", whole.thread),
              fact("Entry", String(entry.id)),
            ),
          why !== null && h.p.class("text-12 text-muted").children(`${why}.`),
          whole.data !== undefined &&
            block("What came with it", JSON.stringify(whole.data, null, 2)),
          whole.text !== "" && block("What it says", whole.text),
          whole.state === "masked" &&
            h.p
              .class("text-12 text-muted")
              .children("Secrets, codes or card numbers were removed."),
          whole.cut === true &&
            h.p.class("text-12 text-muted").children("It was too long: this is its beginning."),
        )
    }

    const row = (entry: LogHit) => {
      const open = model.open === entry.id
      const { icon, word } = kindWords[entry.kind]
      const why = less(entry)
      return h.div
        .key(String(entry.id))
        .class("log-entry border-b border-line last:border-b-0")
        .children(
          h.button
            .class(
              "log-open flex min-h-row w-full min-w-0 cursor-pointer items-start gap-3 px-panel py-2 text-left hover:bg-hover",
              open && "bg-hover",
            )
            .attr("type", "button")
            .attr("aria-expanded", open ? "true" : "false")
            .on("click", M.Toggled({ id: entry.id }))
            .children(
              h.span.class("mt-1 flex-none text-muted").attr("title", word).children(Icon(h, icon)),
              h.span
                .class("flex min-w-0 flex-1 flex-col")
                .children(
                  h.span
                    .class("flex min-w-0 items-baseline gap-2")
                    .children(
                      h.span
                        .class("truncate-1 flex-none text-13 font-medium text-strong")
                        .children(
                          entry.from === "" && entry.to === ""
                            ? entry.source
                            : `${whoWord(entry.from)} → ${whoWord(entry.to)}`,
                        ),
                      entry.title !== undefined &&
                        h.span
                          .class("truncate-1 min-w-0 font-mono text-12 text-ink")
                          .children(entry.title),
                    ),
                  h.span
                    .class("truncate-1 text-12 text-muted")
                    .children(...(why === null ? snippet(h, entry.snippet, searching) : [why])),
                ),
              h.span
                .class("mt-1 flex-none text-right text-12 text-muted")
                .attr("title", new Date(entry.at).toLocaleString())
                .children(ago(now, Date.parse(entry.at))),
            ),
          open &&
            h.div
              .class("log-detail border-t border-line bg-plate-deep px-panel py-3")
              .children(detail(entry)),
        )
    }

    return h.div.class(pageClass).children(
      Bar(h, {
        title: "Log",
        controls: [
          LogTabs(h, "log"),
          ButtonLink(h, href(settingsRoute("server", "log")), {
            label: "What is kept",
            hook: "log-settings",
          }),
        ],
      }),
      h.div.class(bodyClass).children(
        h.div.class("log-filters flex flex-wrap items-center gap-2").children(
          h.input
            .class(fieldClass("log-search max-w-field flex-auto"))
            .attr("type", "search")
            .attr("aria-label", "Search the log")
            .attr("placeholder", "Search words, “phrases”, names…")
            .attr("spellcheck", "false")
            .value(model.text)
            .on("input", ({ value }) => M.Searched({ text: value })),
          Segmented(h, {
            label: "Kind",
            hook: "log-kind",
            items: [
              { label: "All", on: model.kind === null, message: M.PickedKind({ kind: null }) },
              ...LogKind.literals.map((kind) => ({
                label: kindWords[kind].word,
                on: model.kind === kind,
                message: M.PickedKind({ kind }),
              })),
            ],
          }),
        ),
        model.error !== null && Problem(h, model.error),
        entries === null
          ? model.error === null && Skeleton(h, { label: "Loading the log…", rows: 6 })
          : entries.length === 0
            ? h.p
                .class("empty text-13 text-muted")
                .children(
                  searching || model.kind !== null
                    ? "Nothing in the log matches."
                    : "Nothing has passed through yet. Webhooks, MCP events, messages and tool calls appear here.",
                )
            : Panel(
                h,
                { label: "Entries", flush: true, hook: "log-entries" },
                h.div.children(...entries.map(row)),
              ),
        model.next !== null &&
          h.div.children(
            Button(h, {
              label: model.loadingOlder ? "Loading…" : "Older",
              pending: model.loadingOlder,
              hook: "log-older",
            }).on("click", M.ClickedOlder()),
          ),
      ),
    )
  },
})
