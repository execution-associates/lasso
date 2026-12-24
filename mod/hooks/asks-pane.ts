// /asks: this session's open asks in a pane, answered where the person is.
// An agent's asks are throne's own; a bot's are chat's, and throne lists both
// for the session that asks (`GET /api/agent-asks/mine/open`). An answer here
// is the person's, as one in the Inbox is, and reaches the asker the same way.
// Pure (no `$`): the list's shape, the routes, and the drawing. register.ts
// does the I/O.

export const ASKS_PANE = "throne-asks"
export const ASKS_COMMAND = "asks"

export interface PaneAsk {
  readonly id: string
  readonly question: string
  readonly why?: string
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>
  readonly allowOther: boolean
  readonly blocking: boolean
}

const AGENT_ASK = /^aask_[A-Za-z0-9_-]{1,40}$/
const ANY_ASK = /^[A-Za-z0-9_-]{1,64}$/

/**
 * The asks throne listed, as the pane draws them, newest first: the band shows
 * the first, so the person is always answering the latest ask. Throne lists an
 * agent's asks oldest first with its bot's after them, so they are sorted here
 * by `created_at`; one without a time keeps its place after those with one.
 * What is not an ask is left out.
 */
export function paneAsks(listed: unknown): PaneAsk[] {
  if (!Array.isArray(listed)) return []
  const out: Array<{ readonly ask: PaneAsk; readonly at: number }> = []
  for (const one of listed as ReadonlyArray<Record<string, unknown> | null>) {
    if (!one || typeof one.id !== "string" || !ANY_ASK.test(one.id)) continue
    if (typeof one.question !== "string") continue
    const options = (Array.isArray(one.options) ? one.options : []).filter(
      (o): o is { id: string; label: string } =>
        typeof o?.id === "string" && typeof o?.label === "string",
    )
    out.push({
      ask: {
        id: one.id,
        question: one.question,
        ...(typeof one.why === "string" && one.why !== "" ? { why: one.why } : {}),
        options: options.map((o) => ({ id: o.id, label: o.label })),
        allowOther: one.allow_other === true,
        blocking: one.blocking === true,
      },
      at: typeof one.created_at === "string" ? Date.parse(one.created_at) : Number.NaN,
    })
  }
  const time = (at: number) => (Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at)
  // Array.prototype.sort is stable: equal times, and asks without one, keep throne's order.
  return out.sort((a, b) => time(b.at) - time(a.at) || 0).map(({ ask }) => ask)
}

/** Where the person's answer or dismissal of an ask goes: throne's own, or chat's for a bot's. */
export const askRoute = (id: string, verb: "answer" | "drop"): string =>
  AGENT_ASK.test(id) ? `/api/agent-asks/${id}/${verb}` : `/api/chat/asks/${id}/${verb}`

/** What `/asks` prints once it has looked. */
export const asksLine = (count: number, placed: boolean): string =>
  count === 0
    ? "No open asks from this session."
    : `${count} open ${count === 1 ? "ask" : "asks"}${placed ? ", in the Asks pane." : ". The pane has no room to show yet: widen the terminal, or answer in throne's Inbox."}`

export interface AsksView {
  readonly asks: ReadonlyArray<PaneAsk>
  /** What went wrong with the last answer or reload, shown at the top. */
  readonly error: string
  /** Whether a page of throne shows these asks in its Asks tab: the band is then one line. */
  readonly viewed?: boolean
}

export interface AsksHandlers {
  readonly choose: (ask: string, choice: string) => Promise<unknown>
  readonly say: (ask: string, text: string) => Promise<unknown>
  readonly dismiss: (ask: string) => Promise<unknown>
  readonly reload: () => Promise<unknown>
}

/**
 * The pane: each ask, newest first, with its why, an option a Button (the
 * newest's also on the digits), a field for the person's own words where the ask takes them,
 * and Dismiss (for the newest, on the digit after its options).
 */
export function drawAsks(ui: any, view: AsksView, on: AsksHandlers): unknown {
  const { Box, Text, Button, Input } = ui
  const rows: unknown[] = []
  if (view.error) rows.push(h(Text, { color: "error" }, view.error))
  if (view.asks.length === 0) {
    rows.push(h(Text, { dimColor: true }, "No open asks from this session."))
  }
  view.asks.forEach((ask, at) => {
    rows.push(
      h(
        Box,
        { flexDirection: "column", marginTop: at === 0 && !view.error ? 0 : 1 },
        h(Text, { bold: true }, `${ask.blocking ? "(blocking) " : ""}${ask.question}`),
        ask.why ? h(Text, { dimColor: true }, ask.why) : null,
        ...ask.options.map((option, index) =>
          h(
            Button,
            {
              key: `${ask.id}:choose:${option.id}`,
              ...(at === 0 && index < 9 ? { hotkey: String(index + 1) } : {}),
              ...(index === 0 ? { variant: "primary" } : {}),
              onPress: () => on.choose(ask.id, option.id),
            },
            option.label,
          ),
        ),
        ask.allowOther
          ? h(Input, {
              key: `${ask.id}:say`,
              placeholder: "Answer in your own words",
              submitLabel: "answer",
              onSubmit: (value: string) => {
                void on.say(ask.id, value)
              },
            })
          : null,
        h(
          Button,
          {
            key: `${ask.id}:dismiss`,
            plain: true,
            ...(at === 0 && ask.options.length < 9
              ? { hotkey: String(ask.options.length + 1) }
              : {}),
            onPress: () => on.dismiss(ask.id),
          },
          "Dismiss",
        ),
      ),
    )
  })
  rows.push(
    h(
      Box,
      { marginTop: 1 },
      h(Button, { key: "reload", plain: true, onPress: () => on.reload() }, "Reload"),
    ),
  )
  return h(Box, { flexDirection: "column" }, ...rows)
}

export interface BandHandlers {
  readonly choose: (ask: string, choice: string) => Promise<unknown>
  /** Opens the small focused box where the person types their own answer to this ask. */
  readonly words: (ask: string) => Promise<unknown>
  readonly dismiss: (ask: string) => Promise<unknown>
  /** Opens the /asks pane. */
  readonly more: () => Promise<unknown>
}

/** Claude Code's own "Heads up" notes, drawn in the band beside the ask. */
export const HEADS_UP_PLUGIN = "cc-plugin-you-should-know"

/**
 * The band's rows once the ask yields to a "Heads up" note: both use the
 * digits, and two plugins on one digit press neither, so the note goes first.
 * The ask comes back when the note closes; throne's Inbox and `/asks` still have it.
 */
export function bandRows<Row extends { readonly plugin: string }>(
  rows: ReadonlyArray<Row>,
  own: string | null,
): ReadonlyArray<Row> {
  if (own === null || !rows.some((row) => row.plugin === HEADS_UP_PLUGIN)) return rows
  return rows.filter((row) => row.plugin !== own)
}

/** The box for the person's own words to one ask: it opens focused, so typing lands there. */
export const WORDS_PANE = "throne-ask-words"

/**
 * The band above the prompt: the newest open ask, inline and not in the way. A
 * newer ask takes its place as soon as it is filed. Its
 * options are on the digits, which a bare digit typed into an empty prompt
 * presses; where the ask takes the person's own words, the next digit opens a
 * box for them, headed with this ask's question. The turn goes on under it. A
 * button opens the pane: `/asks`, or with older asks their count.
 * While a page of throne shows the asks in its Asks tab, the band is one line:
 * the ask's question and that button, and the digits are left to the prompt.
 */
export function drawBand(ui: any, view: AsksView, on: BandHandlers): unknown {
  const { Box, Text, Button } = ui
  const ask = view.asks[0]
  if (!ask) return null
  const rest = view.asks.length - 1
  const more = h(
    Button,
    { key: "band:more", plain: true, dimColor: true, onPress: () => on.more() },
    rest > 0 ? `+${rest} more (/asks)` : "/asks",
  )
  if (view.viewed) {
    return h(
      Box,
      { flexDirection: "row", columnGap: 2 },
      h(
        Box,
        { flexShrink: 1 },
        h(
          Text,
          { wrap: "truncate-end", dimColor: true },
          h(Text, { color: "claude" }, "Ask "),
          `${ask.blocking ? "(blocking) " : ""}${ask.question}`,
          " · open in throne",
        ),
      ),
      more,
    )
  }
  const digit = (index: number) => (index < 9 ? { hotkey: String(index + 1) } : {})
  // Dismiss takes the digit after the last answer, so it is on a key like the rest.
  const dismissAt = ask.options.length + (ask.allowOther ? 1 : 0)
  return h(
    Box,
    { flexDirection: "column" },
    view.error ? h(Text, { color: "error", wrap: "truncate-end" }, view.error) : null,
    h(
      Text,
      { wrap: "truncate-end" },
      h(Text, { color: "claude", bold: true }, "Ask "),
      h(Text, { bold: true }, `${ask.blocking ? "(blocking) " : ""}${ask.question}`),
    ),
    ask.why ? h(Text, { dimColor: true, maxLines: 2 }, ask.why) : null,
    h(
      Box,
      { flexDirection: "row", flexWrap: "wrap", columnGap: 2 },
      ...ask.options.map((option, index) =>
        h(
          Button,
          {
            key: `band:${ask.id}:choose:${option.id}`,
            plain: true,
            ...digit(index),
            onPress: () => on.choose(ask.id, option.id),
          },
          option.label,
        ),
      ),
      ask.allowOther
        ? h(
            Button,
            {
              key: `band:${ask.id}:words`,
              plain: true,
              ...digit(ask.options.length),
              onPress: () => on.words(ask.id),
            },
            "Own words…",
          )
        : null,
      h(
        Button,
        {
          key: `band:${ask.id}:dismiss`,
          plain: true,
          dimColor: true,
          ...digit(dismissAt),
          onPress: () => on.dismiss(ask.id),
        },
        "Dismiss",
      ),
      // Always there, so the pane is a click away even with one ask open.
      more,
    ),
  )
}

/** The own-words box: the ask it answers, then a field that holds the keys from the start. */
export function drawWords(
  ui: any,
  ask: PaneAsk | null,
  error: string,
  say: (ask: string, text: string) => Promise<unknown>,
): unknown {
  const { Box, Text, Input } = ui
  if (!ask) return h(Text, { dimColor: true }, "That ask is settled.")
  return h(
    Box,
    { flexDirection: "column" },
    error ? h(Text, { color: "error", wrap: "truncate-end" }, error) : null,
    h(Text, { bold: true, wrap: "truncate-end" }, ask.question),
    h(Input, {
      key: `words:${ask.id}`,
      autoFocus: true,
      placeholder: "Your answer",
      submitLabel: "answer",
      onSubmit: (value: string) => {
        void say(ask.id, value)
      },
    }),
    h(Text, { dimColor: true }, "Enter answers · Esc goes back"),
  )
}
