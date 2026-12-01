// /asks: this session's open asks in a pane, answered where the person is.
// An agent's asks are lasso's own; a bot's are chat's, and lasso lists both
// for the session that asks (`GET /api/agent-asks/mine/open`). An answer here
// is the person's, as one in the Inbox is, and reaches the asker the same way.
// Pure (no `$`): the list's shape, the routes, and the drawing. register.ts
// does the I/O.

export const ASKS_PANE = "lasso-asks"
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

/** The asks lasso listed, as the pane draws them; what is not an ask is left out. */
export function paneAsks(listed: unknown): PaneAsk[] {
  if (!Array.isArray(listed)) return []
  const out: PaneAsk[] = []
  for (const one of listed as ReadonlyArray<Record<string, unknown> | null>) {
    if (!one || typeof one.id !== "string" || !ANY_ASK.test(one.id)) continue
    if (typeof one.question !== "string") continue
    const options = (Array.isArray(one.options) ? one.options : []).filter(
      (o): o is { id: string; label: string } =>
        typeof o?.id === "string" && typeof o?.label === "string",
    )
    out.push({
      id: one.id,
      question: one.question,
      ...(typeof one.why === "string" && one.why !== "" ? { why: one.why } : {}),
      options: options.map((o) => ({ id: o.id, label: o.label })),
      allowOther: one.allow_other === true,
      blocking: one.blocking === true,
    })
  }
  return out
}

/** Where the person's answer or dismissal of an ask goes: lasso's own, or chat's for a bot's. */
export const askRoute = (id: string, verb: "answer" | "drop"): string =>
  AGENT_ASK.test(id) ? `/api/agent-asks/${id}/${verb}` : `/api/chat/v1/asks/${id}/${verb}`

/** What `/asks` prints once it has looked. */
export const asksLine = (count: number, placed: boolean): string =>
  count === 0
    ? "No open asks from this session."
    : `${count} open ${count === 1 ? "ask" : "asks"}${placed ? ", in the Asks pane." : ". The pane has no room to show yet: widen the terminal, or answer in lasso's Inbox."}`

export interface AsksView {
  readonly asks: ReadonlyArray<PaneAsk>
  /** What went wrong with the last answer or reload, shown at the top. */
  readonly error: string
}

export interface AsksHandlers {
  readonly choose: (ask: string, choice: string) => Promise<unknown>
  readonly say: (ask: string, text: string) => Promise<unknown>
  readonly dismiss: (ask: string) => Promise<unknown>
  readonly reload: () => Promise<unknown>
}

/**
 * The pane: each ask with its why, an option a Button (the first ask's also on
 * the digits), a field for the person's own words where the ask takes them,
 * and Dismiss.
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
          { key: `${ask.id}:dismiss`, plain: true, onPress: () => on.dismiss(ask.id) },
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
  readonly say: (ask: string, text: string) => Promise<unknown>
  readonly dismiss: (ask: string) => Promise<unknown>
  /** Opens the /asks pane, for the asks after the first. */
  readonly more: () => Promise<unknown>
}

/**
 * The band above the prompt: the first open ask, inline and not in the way. Its
 * options are on the digits, which a bare digit typed into an empty prompt
 * presses; the person's own words take ctrl+x tab to the band first. The turn
 * goes on under it. The asks after the first are a count that opens the pane.
 */
export function drawBand(ui: any, view: AsksView, on: BandHandlers): unknown {
  const { Box, Text, Button, Input } = ui
  const ask = view.asks[0]
  if (!ask) return null
  const rest = view.asks.length - 1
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
            ...(index < 9 ? { hotkey: String(index + 1) } : {}),
            onPress: () => on.choose(ask.id, option.id),
          },
          option.label,
        ),
      ),
      h(
        Button,
        {
          key: `band:${ask.id}:dismiss`,
          plain: true,
          dimColor: true,
          onPress: () => on.dismiss(ask.id),
        },
        "Dismiss",
      ),
      rest > 0
        ? h(
            Button,
            { key: "band:more", plain: true, dimColor: true, onPress: () => on.more() },
            `+${rest} more (/asks)`,
          )
        : null,
    ),
    ask.allowOther
      ? h(Input, {
          key: `band:${ask.id}:say`,
          placeholder: "Or your own words (ctrl+x tab to type here)",
          submitLabel: "answer",
          onSubmit: (value: string) => {
            void on.say(ask.id, value)
          },
        })
      : null,
  )
}
