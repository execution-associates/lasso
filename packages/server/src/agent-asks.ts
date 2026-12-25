// Agent asks: a question any agent puts to the person, in the same Inbox and
// on the same cards as a bot's ask. A bot's ask is chat's (filed in its
// conversation with the person); an agent has none, so its asks are throne's
// own, kept here, in throne's database.
//
// The asker is the terminal the call came from, never an argument: the throne
// mod sends its session's own `$HC_TERMINAL_ID` (and its session id) with
// every call, and throne's `/mcp` names its caller itself. The card links back
// to that agent.
//
// Throne records, per ask, whether its settlement (answered, dismissed, expired)
// has been handed to the agent that asked: `delivered_ms` and how
// (`delivered_via`). Three things hand it over, and whichever is first counts:
// - push: throne types one line into the asking session's terminal
//   (ask-delivery.ts), for an ask a Claude Code or omp session filed itself;
// - pull: `GET /api/agent-asks/wait?terminal=&undelivered=1` answers one
//   line per ask of that agent settled and not yet delivered, and
//   `GET /api/agent-asks/<id>/wait` one line once that ask is settled.
//   `throne ask wait` (`throne-ask-wait`, ask-cli.ts) wraps both and acknowledges each
//   line it printed (`POST /api/agent-asks/<id>/ack`);
// - read: the agent reads its settled ask itself (`get_ask`, `list_my_asks`).
// A line handed to a pull that says it will acknowledge is held for it a short
// while (`held_until_ms`); unacknowledged, it is handed out again, so a client
// that dies between the answer and its next request loses nothing. The same
// hold keeps a push in flight from being pulled as well.
//
// A dismissal can be undone for a while (the same window as a bot's ask): the
// agent reads its ask as open until the window has run out, then dismissed.
import { randomBytes } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import { askUrlOf, formerName, type Terminal } from "@throne/protocol"
import { askedBy } from "./ask-event-log.ts"
import { pageOf } from "./push.ts"

export interface AskOption {
  readonly id: string
  readonly label: string
  /** A link pressing the option opens (sms:, tel:, mailto:, https:), as it answers the ask. */
  readonly url?: string
}

/** Who asked: an agent's terminal (`t7`), or an MCP caller (no address). */
export interface Asker {
  /** The terminal's address, or "" for a caller that has none (claude.ai). */
  readonly address: string
  /** What the card calls it: the agent's title when the ask was filed. */
  readonly title: string
  /** The Claude Code session, when the mod sent it. */
  readonly session?: string | undefined
  /** The agent's page in the UI, when it has one. */
  readonly page?: string | undefined
}

export interface NewAsk {
  readonly task?: string | undefined
  readonly question: string
  readonly why?: string | undefined
  readonly options?:
    | ReadonlyArray<{ readonly id?: string; readonly label: string; readonly url?: string }>
    | undefined
  readonly allow_other?: boolean | undefined
  readonly blocking?: boolean | undefined
  readonly dedupe_key?: string | undefined
  /**
   * Throne's own notice, not a question: it takes no answer, only Dismiss.
   * Only throne sets it (`newAskOf` never reads it from a caller).
   */
  readonly alert?: boolean | undefined
  /** File it without a push notification. */
  readonly quiet?: boolean | undefined
  /** How long it stays open before it expires, in minutes. */
  readonly expires_in_minutes?: number | undefined
  /**
   * What filed it: `tool` (ask_user) or `hook` (the mod's mirror of a
   * dialog Claude Code shows: AskUserQuestion, a permission prompt).
   */
  readonly source?: "tool" | "hook" | undefined
  /** On a hook's ask: the person answers in the terminal; throne only shows it. */
  readonly terminal_only?: boolean | undefined
  /** One question of a dialog of several: the Inbox shows them as one card, answered at once. */
  readonly group?: AskGroup | undefined
}

/**
 * Where an ask sits in a dialog of several questions: the dialog's key (unique
 * for the terminal that asked), this question's place in it, and how many it has.
 */
export interface AskGroup {
  readonly key: string
  readonly index: number
  readonly size: number
}

type State = "open" | "answered" | "dropped" | "withdrawn" | "expired"

interface Row {
  task_id: string | null
  id: string
  terminal: string
  session: string | null
  title: string
  page: string | null
  question: string
  why: string | null
  options: string
  allow_other: number
  dedupe_key: string | null
  blocking: number
  quiet: number
  source: string
  terminal_only: number
  state: State
  revision: number
  answer: string | null
  created_ms: number
  updated_ms: number
  closed_ms: number | null
  deadline_ms: number | null
  tell_ms: number | null
  settle_seq: number | null
  delivered_ms: number | null
  delivered_via: string | null
  held_until_ms: number | null
  group_key: string | null
  group_index: number | null
  group_size: number | null
  alert: number
}

/** How a settlement reached its agent. `self`: the agent's own withdrawal. `before`: settled before throne kept this. */
export type DeliveredVia = "push" | "pull" | "read" | "self" | "before"

/** A settled ask throne may type into its asker's terminal. */
export interface PushableAsk {
  readonly ask_id: string
  /** The terminal it was filed from, which a resumed session has left. */
  readonly terminal: string
  /** The Claude Code session that asked: the line goes to the terminal running it. */
  readonly session: string
  readonly status: AgentAskStatus
}

/** The answer as stored: an option, or the person's own words. */
interface Answer {
  readonly choice?: string
  readonly label?: string
  readonly url?: string
  readonly text?: string
  readonly at: number
}

/** An ask as the agent reads it. */
export interface AgentAskStatus {
  readonly ask_id: string
  readonly state: "open" | "answered" | "dismissed" | "expired" | "withdrawn"
  readonly question: string
  /** The option picked, by its id. */
  readonly choice: string | null
  /** The option's label, or the person's own words. */
  readonly text: string | null
  /** The picked option's link, when it has one: the person opened it as they answered. */
  readonly url?: string
  readonly answered_at: string | null
  readonly created_at: string
}

/** An ask as the UI reads it: the shape of a bot's ask, with who asked. */
export interface AgentAskView {
  readonly task?: string
  readonly id: string
  readonly bot: ""
  readonly question: string
  readonly why?: string
  readonly category: "other"
  readonly options: ReadonlyArray<AskOption>
  readonly allow_other: boolean
  readonly state: State
  readonly revision: number
  readonly deadline?: string
  readonly reopen_until?: string
  readonly created_at: string
  readonly updated_at: string
  /** When it was settled: answered, dismissed, withdrawn or expired. */
  readonly closed_at?: string
  readonly agent: {
    readonly address: string
    readonly title: string
    readonly page?: string
    readonly source: "tool" | "hook"
    readonly terminal_only?: boolean
  }
  readonly blocking?: boolean
  /** Throne's own notice: shown as an alert, with no answer to give. */
  readonly alert?: boolean
  readonly answer?: { readonly choice?: string; readonly label?: string; readonly other?: string }
  /** One question of a dialog of several, answered together. */
  readonly group?: AskGroup
}

/** One answer of a dialog's: an option, or the person's own words. */
export interface GroupAnswer {
  readonly ask: string
  readonly choice?: string | undefined
  readonly other?: string | undefined
}

export class AskError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const LIMITS = { question: 2000, why: 8000, option: 2000, options: 9 }

const clean = (text: string, max: number): string => text.replace(/\0/g, "").trim().slice(0, max)

const optionId = (label: string, index: number, taken: Set<string>): string => {
  let id =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32) || `option-${index + 1}`
  while (taken.has(id)) id = `${id}-${index + 1}`
  taken.add(id)
  return id
}

const stateWord = (state: State): string => (state === "dropped" ? "dismissed" : state)

/** The answer the person gave an open ask, checked against it. */
function answerFor(
  row: Row,
  req: { choice?: string | undefined; other?: string | undefined },
  now: number,
): Answer {
  if (row.alert === 1) {
    throw new AskError("an alert takes no answer: dismiss it", 409)
  }
  if (row.terminal_only === 1) {
    throw new AskError("this one is answered in the agent's terminal", 409)
  }
  const options = JSON.parse(row.options) as AskOption[]
  const picked = req.choice === undefined ? undefined : options.find((o) => o.id === req.choice)
  if (req.choice !== undefined && !picked) throw new AskError("unknown choice")
  const text = req.other === undefined ? "" : clean(req.other, LIMITS.why)
  if (req.other !== undefined && (row.allow_other !== 1 || text === "")) {
    throw new AskError(
      row.allow_other === 1 ? "the answer is empty" : "this ask takes one of its options",
    )
  }
  return picked
    ? {
        choice: picked.id,
        label: picked.label,
        ...(picked.url ? { url: picked.url } : {}),
        at: now,
      }
    : { text, at: now }
}

/** A group as given, checked: null when none was. */
const groupOf = (given: AskGroup | undefined): AskGroup | null => {
  if (given === undefined) return null
  const key = clean(String(given.key ?? ""), 200)
  const { index, size } = given
  if (key === "") throw new AskError("group.key is empty")
  if (!(Number.isInteger(size) && size >= 1 && size <= 9))
    throw new AskError("group.size is 1 to 9")
  if (!(Number.isInteger(index) && index >= 0 && index < size)) {
    throw new AskError("group.index is from 0 to group.size - 1")
  }
  return { key, index, size }
}

const iso = (ms: number | null | undefined): string | null =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString()

export interface AgentAsksOptions {
  readonly terminals?: () => ReadonlyArray<Terminal>
  readonly now?: () => number
  /** How long a dismissal can be undone before the agent hears of it. */
  readonly undoMs?: number
  /** Called after any change to an ask, with its view (the UI's stream). */
  readonly changed?: (ask: AgentAskView) => void
  /** How long a line handed to a pull waits for its acknowledgement. */
  readonly ackMs?: number
}

/** A pull waiting now: for one ask by its id, or for an agent's asks by its terminal and session. */
interface Pull {
  readonly id?: string
  readonly terminal?: string
  readonly session?: string | undefined
}

/**
 * The next place in the order asks settle in, read in the statement that
 * settles one: the database runs one statement at a time, so no two share it.
 */
const NEXT_SEQ = "(SELECT COALESCE(MAX(settle_seq), 0) + 1 FROM agent_asks)"

export class AgentAsks {
  private readonly now: () => number
  private readonly undoMs: number
  private readonly ackMs: number
  private readonly waiters = new Set<() => void>()
  /** The pulls waiting now: for one ask by its id, or for an agent's asks by its terminal and session. */
  private readonly pulls = new Set<Pull>()

  constructor(
    readonly db: Db,
    private readonly options: AgentAsksOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.undoMs = options.undoMs ?? 60_000
    this.ackMs = options.ackMs ?? 15_000
  }

  // ---- reading

  private row(id: string): Promise<Row | undefined> {
    return this.db.get<Row>("SELECT * FROM agent_asks WHERE id = ?", id)
  }

  /** The ask as the UI shows it. */
  view(row: Row): AgentAskView {
    const answer = row.answer ? (JSON.parse(row.answer) as Answer) : undefined
    // Older asks stored agent links even for bots. Match both fields in case an address was reused.
    const bot = row.page?.startsWith("/agent/")
      ? this.options
          .terminals?.()
          .find((one) => one.address === row.terminal && one.labels["throne.bot"] === row.title)
      : undefined
    const page = bot ? pageOf(bot) : row.page
    return {
      id: row.id,
      bot: "",
      ...(row.task_id ? { task: row.task_id } : {}),
      question: row.question,
      ...(row.why ? { why: row.why } : {}),
      category: "other",
      options: JSON.parse(row.options) as AskOption[],
      allow_other: row.allow_other === 1,
      state: row.state,
      revision: row.revision,
      ...(row.deadline_ms !== null ? { deadline: iso(row.deadline_ms) as string } : {}),
      ...(row.state === "dropped" && row.tell_ms !== null
        ? { reopen_until: iso(row.tell_ms) as string }
        : {}),
      created_at: iso(row.created_ms) as string,
      updated_at: iso(row.updated_ms) as string,
      ...(row.closed_ms !== null ? { closed_at: iso(row.closed_ms) as string } : {}),
      agent: {
        address: row.terminal,
        title: row.title,
        ...(page ? { page } : {}),
        source: row.source === "hook" ? "hook" : "tool",
        ...(row.terminal_only === 1 ? { terminal_only: true } : {}),
      },
      ...(row.blocking === 1 ? { blocking: true } : {}),
      ...(row.alert === 1 ? { alert: true } : {}),
      ...(row.group_key !== null
        ? {
            group: {
              key: row.group_key,
              index: Number(row.group_index ?? 0),
              size: Number(row.group_size ?? 1),
            },
          }
        : {}),
      ...(answer
        ? {
            answer: {
              ...(answer.choice !== undefined ? { choice: answer.choice } : {}),
              ...(answer.label !== undefined ? { label: answer.label } : {}),
              ...(answer.text !== undefined ? { other: answer.text } : {}),
            },
          }
        : {}),
    }
  }

  /** The ask as its agent reads it: a dismissal reads open until it cannot be undone. */
  status(row: Row): AgentAskStatus {
    const answer = row.answer ? (JSON.parse(row.answer) as Answer) : undefined
    const state: AgentAskStatus["state"] =
      row.state === "dropped"
        ? row.tell_ms === null
          ? "dismissed"
          : "open"
        : row.state === "answered"
          ? "answered"
          : row.state
    return {
      ask_id: row.id,
      state,
      question: row.question,
      choice: state === "answered" ? (answer?.choice ?? null) : null,
      text: state === "answered" ? (answer?.label ?? answer?.text ?? null) : null,
      ...(state === "answered" && answer?.url ? { url: answer.url } : {}),
      answered_at: state === "answered" ? iso(answer?.at) : null,
      created_at: iso(row.created_ms) as string,
    }
  }

  /** Settles what time settles: open asks past their deadline, dismissals past the undo. */
  async sweep(): Promise<void> {
    const now = this.now()
    // Each settles in one statement that checks it still should, so a sweep
    // beside this one, or an answer, never settles it twice.
    const changed: Row[] = []
    const late = await this.db.all<Row>(
      "SELECT * FROM agent_asks WHERE state = 'open' AND deadline_ms IS NOT NULL AND deadline_ms <= ?",
      now,
    )
    for (const one of late) {
      const done = await this.db.run(
        `UPDATE agent_asks SET state = 'expired', closed_ms = ?, updated_ms = ?, revision = revision + 1, settle_seq = ${NEXT_SEQ}
         WHERE id = ? AND state = 'open' AND deadline_ms <= ?`,
        now,
        now,
        one.id,
        now,
      )
      if (done.changes > 0) changed.push(one)
    }
    const told = await this.db.all<Row>(
      "SELECT * FROM agent_asks WHERE state = 'dropped' AND tell_ms IS NOT NULL AND tell_ms <= ?",
      now,
    )
    for (const one of told) {
      const done = await this.db.run(
        `UPDATE agent_asks SET tell_ms = NULL, updated_ms = ?, revision = revision + 1, settle_seq = ${NEXT_SEQ}
         WHERE id = ? AND state = 'dropped' AND tell_ms <= ?`,
        now,
        one.id,
        now,
      )
      if (done.changes > 0) changed.push(one)
    }
    for (const one of changed) await this.announce(one.id)
  }

  private async announce(id: string): Promise<void> {
    const row = await this.row(id)
    if (row) this.options.changed?.(this.view(row))
    // A waiter removes itself as it wakes, which a Set allows mid-iteration.
    for (const wake of this.waiters) wake()
  }

  /** One ask, by its id, as the UI shows it. */
  async get(id: string): Promise<AgentAskView> {
    await this.sweep()
    const row = await this.row(id)
    if (!row) throw new AskError("no ask has that id", 404)
    return this.view(row)
  }

  /** What the UI holds: the open asks, oldest first, and dismissals that can still be undone. */
  async listOpen(): Promise<AgentAskView[]> {
    await this.sweep()
    return (
      await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE state = 'open' OR (state = 'dropped' AND tell_ms IS NOT NULL) ORDER BY created_ms, id",
      )
    ).map((row) => this.view(row))
  }

  /**
   * What the person has settled or the agents took back lately, newest first:
   * the asks closed in the last `days`, for Done. A dismissal still inside its
   * undo is one of them, as it is of the open list.
   */
  async listClosed(days = 7, limit = 100): Promise<AgentAskView[]> {
    await this.sweep()
    const sinceMs = this.now() - days * 86_400_000
    return (
      await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE state <> 'open' AND closed_ms IS NOT NULL AND closed_ms >= ? ORDER BY closed_ms DESC, id LIMIT ?",
        sinceMs,
        Math.min(Math.max(Math.trunc(limit), 1), 500),
      )
    ).map((row) => this.view(row))
  }

  /** The open asks, for the Inbox rule: `{id, bot, state, category, created_at}` and more. */
  async openForInbox(): Promise<AgentAskView[]> {
    return (await this.listOpen()).filter((one) => one.state === "open")
  }

  // ---- the agent's side

  /** Whether the ask is this asker's: filed from its terminal, or by its session (a resumed one has a new terminal). */
  private owns(asker: Asker, row: Row): boolean {
    return (
      row.terminal === asker.address ||
      (asker.session !== undefined && asker.session !== "" && row.session === asker.session)
    )
  }

  private async mine(asker: Asker, id: string): Promise<Row> {
    const row = await this.row(id)
    if (!row || (asker.address !== "" && !this.owns(asker, row))) {
      throw new AskError("you have no ask with that id", 404)
    }
    return row
  }

  // ---- delivery

  /** Whether the ask is settled for its agent: what a delivery hands over. */
  private settled(row: Row): boolean {
    return row.settle_seq !== null && this.status(row).state !== "open"
  }

  /** Records that the ask's settlement reached its agent; false when it already had, or is not settled. */
  async delivered(id: string, via: DeliveredVia): Promise<boolean> {
    const done = await this.db.run(
      "UPDATE agent_asks SET delivered_ms = ?, delivered_via = ?, held_until_ms = NULL WHERE id = ? AND delivered_ms IS NULL AND settle_seq IS NOT NULL",
      this.now(),
      via,
      id,
    )
    return done.changes > 0
  }

  /** The session an ask was filed by, when throne knows it. */
  async sessionOf(id: string): Promise<string | undefined> {
    return (await this.row(id))?.session ?? undefined
  }

  /** How one ask's settlement reached its agent, and when; null while it has not. */
  async deliveryOf(id: string): Promise<{ via: DeliveredVia; at: string } | null> {
    const row = await this.row(id)
    return row && row.delivered_ms !== null
      ? { via: (row.delivered_via ?? "pull") as DeliveredVia, at: iso(row.delivered_ms) as string }
      : null
  }

  /**
   * Holds an undelivered, settled ask for one deliverer for `ms`: a pull that
   * will acknowledge, or a push in flight. False when another holds it or it
   * is delivered.
   */
  async hold(id: string, ms: number): Promise<boolean> {
    const now = this.now()
    const done = await this.db.run(
      "UPDATE agent_asks SET held_until_ms = ? WHERE id = ? AND delivered_ms IS NULL AND settle_seq IS NOT NULL AND (held_until_ms IS NULL OR held_until_ms <= ?)",
      now + ms,
      id,
      now,
    )
    return done.changes > 0
  }

  /** Lets go of a hold whose delivery did not happen. */
  async release(id: string): Promise<void> {
    await this.db.run(
      "UPDATE agent_asks SET held_until_ms = NULL WHERE id = ? AND delivered_ms IS NULL",
      id,
    )
  }

  /**
   * The settled asks throne may type into a terminal now: filed with ask_user
   * (never a hook's mirror of a dialog, never one answered in the terminal) by
   * a session it can follow, undelivered, held by nobody, settled within
   * `maxAgeMs`. Oldest settlement first.
   */
  async pushable(maxAgeMs: number): Promise<PushableAsk[]> {
    await this.sweep()
    const now = this.now()
    return (
      await this.db.all<Row>(
        `SELECT * FROM agent_asks
         WHERE settle_seq IS NOT NULL AND delivered_ms IS NULL AND state <> 'withdrawn'
           AND source = 'tool' AND terminal_only = 0 AND session IS NOT NULL AND session <> ''
           AND (held_until_ms IS NULL OR held_until_ms <= ?) AND updated_ms >= ?
         ORDER BY settle_seq`,
        now,
        now - maxAgeMs,
      )
    )
      .filter((row) => this.settled(row))
      .map((row) => ({
        ask_id: row.id,
        terminal: row.terminal,
        session: row.session as string,
        status: this.status(row),
      }))
  }

  /** Files an ask. Under a `dedupe_key` still open for this agent, that ask is answered instead. */
  async create(
    asker: Asker,
    input: NewAsk,
  ): Promise<{ ask: AgentAskView; status: AgentAskStatus; created: boolean }> {
    const question = clean(input.question ?? "", LIMITS.question)
    if (question === "") throw new AskError("question is empty")
    // omp supplies its plan only at review time, not in the tool transcript.
    const plan = input.source === "hook" && question === "Approve omp's plan?"
    const why = input.why === undefined ? "" : clean(input.why, plan ? 128_000 : LIMITS.why)
    const taken = new Set<string>()
    const alert = input.alert === true
    const given = alert ? [] : (input.options ?? [])
    if (given.length > LIMITS.options) throw new AskError(`at most ${LIMITS.options} options`)
    const options: AskOption[] = given.map((one, index) => {
      const label = clean(String(one.label ?? ""), LIMITS.option)
      if (label === "") throw new AskError(`option ${index + 1} has no label`)
      const asked = one.id === undefined ? "" : clean(String(one.id), 64)
      const id = asked !== "" && !taken.has(asked) ? asked : optionId(label, index, taken)
      taken.add(id)
      if (one.url === undefined || one.url === "") return { id, label }
      const url = askUrlOf(String(one.url))
      if (!url.ok) throw new AskError(`option ${index + 1}: ${url.reason}`)
      return { id, label, url: url.url }
    })
    const allowOther = !alert && (input.allow_other ?? true)
    if (options.length === 0 && !allowOther && input.terminal_only !== true && !alert) {
      throw new AskError("give options, or let the person answer in their own words")
    }
    const dedupe = input.dedupe_key === undefined ? "" : clean(input.dedupe_key, 200)
    const minutes = input.expires_in_minutes
    if (minutes !== undefined && !(minutes > 0 && minutes <= 60 * 24 * 30)) {
      throw new AskError("expires_in_minutes is from 1 to 43200")
    }
    const group = groupOf(input.group)
    const now = this.now()
    const id = `aask_${randomBytes(9).toString("base64url")}`
    // The check for an open ask under the key and the insert are one step:
    // two calls with the same key at once file one ask.
    const open = await this.db.tx(async () => {
      if (
        input.task !== undefined &&
        !(await this.db.get("SELECT id FROM plan_tasks WHERE id = ?", input.task))
      )
        throw new AskError("Unknown Plan task")
      if (dedupe !== "") {
        const already = await this.db.get<Row>(
          "SELECT * FROM agent_asks WHERE terminal = ? AND dedupe_key = ? AND state = 'open'",
          asker.address,
          dedupe,
        )
        if (already) return already
      }
      await this.db.run(
        `INSERT INTO agent_asks (id, terminal, session, title, page, question, why, options, allow_other,
          dedupe_key, blocking, quiet, source, terminal_only, state, created_ms, updated_ms, deadline_ms, task_id,
          group_key, group_index, group_size, alert)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        asker.address,
        asker.session ?? null,
        clean(asker.title, 200) || "An agent",
        asker.page ?? null,
        question,
        why === "" ? null : why,
        JSON.stringify(options),
        allowOther ? 1 : 0,
        dedupe === "" ? null : dedupe,
        input.blocking ? 1 : 0,
        input.quiet ? 1 : 0,
        input.source === "hook" ? "hook" : "tool",
        input.terminal_only ? 1 : 0,
        now,
        now,
        minutes === undefined ? null : now + Math.round(minutes * 60_000),
        input.task ?? null,
        group?.key ?? null,
        group?.index ?? null,
        group?.size ?? null,
        alert ? 1 : 0,
      )
      return undefined
    })
    if (open) return { ask: this.view(open), status: this.status(open), created: false }
    await this.announce(id)
    const row = (await this.row(id)) as Row
    return { ask: this.view(row), status: this.status(row), created: true }
  }

  /** Whether an ask was filed quiet: no push for it. */
  async quiet(id: string): Promise<boolean> {
    return (await this.row(id))?.quiet === 1
  }

  /** The agent reads its ask; a settled one has then reached it. */
  async statusOf(asker: Asker, id: string): Promise<AgentAskStatus> {
    await this.sweep()
    const row = await this.mine(asker, id)
    if (this.owns(asker, row) && this.settled(row)) await this.delivered(row.id, "read")
    return this.status(row)
  }

  /** The agent's own asks, newest first; `state` keeps those in it. */
  async listMine(
    asker: Asker,
    filter: {
      state?: string | undefined
      limit?: number | undefined
    } = {},
  ): Promise<AgentAskStatus[]> {
    await this.sweep()
    const shown = (
      await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE terminal = ? OR (session IS NOT NULL AND session = ?) ORDER BY created_ms DESC, id LIMIT ?",
        asker.address,
        asker.session ?? "",
        Math.min(Math.max(filter.limit ?? 50, 1), 200),
      )
    )
      .map((row) => ({ row, status: this.status(row) }))
      .filter((one) => filter.state === undefined || one.status.state === filter.state)
    // What the agent is shown settled has reached it.
    for (const one of shown) if (this.settled(one.row)) await this.delivered(one.row.id, "read")
    return shown.map((one) => one.status)
  }

  /**
   * The agent's asks the person can answer now, oldest first, as the UI reads
   * them (with their options): what the mod's `/asks` pane draws. A hook's
   * mirror of a dialog is left out: that dialog is up in the session itself.
   */
  async openOf(asker: Asker): Promise<AgentAskView[]> {
    await this.sweep()
    return (
      await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE (terminal = ? OR (session IS NOT NULL AND session = ?)) AND state = 'open' AND source = 'tool' ORDER BY created_ms, id",
        asker.address,
        asker.session ?? "",
      )
    ).map((row) => this.view(row))
  }

  /**
   * The agent takes its ask back: it no longer needs the answer. `reason`:
   * throne takes it back on the agent's behalf, and why (ask-event-log.ts).
   */
  async withdraw(asker: Asker, id: string, reason?: string): Promise<AgentAskStatus> {
    await this.sweep()
    const now = this.now()
    const changed = await this.db.tx(async () => {
      const row = await this.mine(asker, id)
      if (!(row.state === "open" || (row.state === "dropped" && row.tell_ms !== null))) return false
      if (reason) await askedBy(this.db, reason)
      await this.db.run(
        `UPDATE agent_asks SET state = 'withdrawn', tell_ms = NULL, closed_ms = ?, updated_ms = ?, revision = revision + 1,
           settle_seq = ${NEXT_SEQ}, delivered_ms = ?, delivered_via = 'self' WHERE id = ?`,
        now,
        now,
        now,
        id,
      )
      return true
    })
    if (changed) await this.announce(id)
    return this.status((await this.row(id)) as Row)
  }

  /** Withdraws every open ask a hook filed for this session (its dialog was answered in the terminal). */
  async withdrawHooked(asker: Asker, except: ReadonlyArray<string> = []): Promise<number> {
    const open = (
      await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE terminal = ? AND source = 'hook' AND (state = 'open' OR (state = 'dropped' AND tell_ms IS NOT NULL))",
        asker.address,
      )
    )
      .filter((row) => (asker.session ? row.session === asker.session : true))
      .filter((row) => !except.includes(row.id))
    for (const row of open) await this.withdraw(asker, row.id, "answered_in_terminal")
    return open.length
  }

  /**
   * Takes back every open ask filed from this terminal: the person closed or
   * archived the agent, so nothing is left there to answer. Returns how many.
   */
  async withdrawTerminal(address: string): Promise<number> {
    const open = await this.db.all<Row>(
      "SELECT * FROM agent_asks WHERE terminal = ? AND state = 'open'",
      address,
    )
    for (const row of open)
      await this.withdraw({ address, title: row.title }, row.id, "agent_closed")
    return open.length
  }

  /**
   * The asks throne filed itself under a dedupe key with this prefix (a hook's,
   * never an agent's ask_user) that are open, or were settled within
   * `withinMs`: what permission-asks.ts has filed, so a dialog it filed for is
   * never filed for again however its ask was settled. `answer` is the
   * option picked, by its id and its label as it now stands.
   */
  async keyed(
    prefix: string,
    withinMs: number,
  ): Promise<
    Array<{
      id: string
      terminal: string
      key: string
      state: State
      /** Throne acted on its answer (permission-asks.ts pressed it). */
      delivered: boolean
      answer?: { choice?: string; label?: string }
    }>
  > {
    return (
      await this.db.all<Row>(
        `SELECT * FROM agent_asks WHERE source = 'hook' AND session IS NULL AND dedupe_key LIKE ?
           AND (state = 'open' OR updated_ms >= ?)`,
        `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
        this.now() - withinMs,
      )
    ).map((row) => {
      const answer = row.answer ? (JSON.parse(row.answer) as Answer) : undefined
      return {
        id: row.id,
        terminal: row.terminal,
        key: row.dedupe_key ?? "",
        state: row.state,
        delivered: row.delivered_ms !== null,
        ...(answer
          ? {
              answer: {
                ...(answer.choice ? { choice: answer.choice } : {}),
                ...(answer.label ? { label: answer.label } : {}),
              },
            }
          : {}),
      }
    })
  }

  /** A native review owns this prompt even after the person dismisses its card. */
  async hasOmpReview(address: string, since: number): Promise<boolean> {
    return !!(await this.db.get(
      `SELECT id FROM agent_asks WHERE terminal = ? AND source = 'hook'
         AND dedupe_key LIKE 'omp:plan:%' AND (state = 'open' OR closed_ms >= ?) LIMIT 1`,
      address,
      since,
    ))
  }

  /** Every open ask with the terminal and session that filed it (ask-orphans.ts). */
  async openFiled(): Promise<
    Array<{ id: string; terminal: string; session: string | null; title: string }>
  > {
    return (
      await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE state = 'open' ORDER BY created_ms, id",
      )
    ).map((row) => ({
      id: row.id,
      terminal: row.terminal,
      session: row.session,
      title: row.title,
    }))
  }

  // ---- the person's side

  async answer(
    id: string,
    req: { choice?: string | undefined; other?: string | undefined },
  ): Promise<AgentAskView> {
    if ((req.choice === undefined) === (req.other === undefined)) {
      throw new AskError("give exactly one of choice and other")
    }
    await this.sweep()
    const row = await this.row(id)
    if (!row) throw new AskError("no ask has that id", 404)
    if (row.state !== "open") {
      // Answering again what was answered the same way is no error.
      if (row.state === "answered") return this.view(row)
      throw new AskError(`that ask is ${row.state === "dropped" ? "dismissed" : row.state}`, 409)
    }
    const now = this.now()
    const answer = answerFor(row, req, now)
    // Only an ask still open is answered: the first answer stands.
    const changed = (
      await this.db.run(
        `UPDATE agent_asks SET state = 'answered', answer = ?, closed_ms = ?, updated_ms = ?, revision = revision + 1,
           settle_seq = ${NEXT_SEQ} WHERE id = ? AND state = 'open'`,
        JSON.stringify(answer),
        now,
        now,
        id,
      )
    ).changes
    if (changed > 0) await this.announce(id)
    return this.view((await this.row(id)) as Row)
  }

  /**
   * Answers every question of a dialog of several at once: each still open
   * needs its answer here, so the agent never gets a part of them. One step:
   * all are answered, or none is.
   */
  async answerGroup(answers: ReadonlyArray<GroupAnswer>): Promise<AgentAskView[]> {
    if (answers.length === 0) throw new AskError("give the dialog's answers")
    if (new Set(answers.map((one) => one.ask)).size !== answers.length) {
      throw new AskError("one answer for each question")
    }
    for (const one of answers) {
      if ((one.choice === undefined) === (one.other === undefined)) {
        throw new AskError("give exactly one of choice and other for each question")
      }
    }
    await this.sweep()
    const now = this.now()
    const { members, changed } = await this.db.tx(async () => {
      const first = await this.row(answers[0]!.ask)
      if (!first) throw new AskError("no ask has that id", 404)
      if (first.group_key === null) throw new AskError("that ask is not one of a dialog's")
      const members = await this.groupRows(first)
      const byId = new Map(members.map((row) => [row.id, row]))
      for (const one of answers) {
        if (!byId.has(one.ask)) throw new AskError("every answer is for one dialog")
      }
      // Filed one question at a time: wait for the rest before any is answered.
      if (members.length < Number(first.group_size ?? 1)) {
        throw new AskError("the dialog's questions are still arriving", 409)
      }
      const open = members.filter((row) => row.state === "open")
      if (open.length === 0) {
        const settled = members.find((row) => row.state !== "answered")
        if (settled) throw new AskError(`that dialog is ${stateWord(settled.state)}`, 409)
        return { members, changed: [] as string[] }
      }
      const missing = open.filter((row) => !answers.some((one) => one.ask === row.id))
      if (missing.length > 0) throw new AskError("answer every question of the dialog", 409)
      const settled = members.find((row) => row.state !== "open" && row.state !== "answered")
      if (settled) throw new AskError(`that dialog is ${stateWord(settled.state)}`, 409)
      const answered: Array<{ id: string; answer: Answer }> = []
      for (const one of answers) {
        const row = byId.get(one.ask) as Row
        if (row.state !== "open") continue
        answered.push({ id: row.id, answer: answerFor(row, one, now) })
      }
      const changed: string[] = []
      for (const one of answered) {
        const done = await this.db.run(
          `UPDATE agent_asks SET state = 'answered', answer = ?, closed_ms = ?, updated_ms = ?, revision = revision + 1,
             settle_seq = ${NEXT_SEQ} WHERE id = ? AND state = 'open'`,
          JSON.stringify(one.answer),
          now,
          now,
          one.id,
        )
        if (done.changes > 0) changed.push(one.id)
      }
      return { members, changed }
    })
    for (const id of changed) await this.announce(id)
    const views: AgentAskView[] = []
    for (const row of members) views.push(this.view((await this.row(row.id)) as Row))
    return views
  }

  /** Every ask of the dialog this one is part of, in its order; just this one when it is alone. */
  private async groupRows(row: Row): Promise<Row[]> {
    if (row.group_key === null) return [row]
    return this.db.all<Row>(
      "SELECT * FROM agent_asks WHERE terminal = ? AND group_key = ? ORDER BY group_index, created_ms, id",
      row.terminal,
      row.group_key,
    )
  }

  /** A decision can be accepted even when the proposed operation subsequently fails. */
  async reportFailure(id: string, reason: string) {
    const row = await this.row(id)
    if (!row?.answer || row.state !== "answered") return
    const answer = { ...JSON.parse(row.answer), label: reason }
    await this.db.run(
      `UPDATE agent_asks SET answer=?,revision=revision+1,updated_ms=?,settle_seq=${NEXT_SEQ},delivered_ms=NULL,delivered_via=NULL,held_until_ms=NULL WHERE id=? AND state='answered'`,
      JSON.stringify(answer),
      this.now(),
      id,
    )
    await this.announce(id)
  }

  /** Dismisses without answering; the agent hears of it once the undo has run out. */
  async drop(id: string): Promise<AgentAskView> {
    await this.sweep()
    const row = await this.row(id)
    if (!row) throw new AskError("no ask has that id", 404)
    if (row.state === "dropped") return this.view(row)
    if (row.state !== "open") throw new AskError(`that ask is ${row.state}`, 409)
    const now = this.now()
    // A dialog's questions go together, in one step: dismissing one dismisses the dialog.
    const changed = await this.db.tx(async () => {
      const ids: string[] = []
      for (const one of await this.groupRows(row)) {
        const done = await this.db.run(
          "UPDATE agent_asks SET state = 'dropped', closed_ms = ?, updated_ms = ?, tell_ms = ?, revision = revision + 1 WHERE id = ? AND state = 'open'",
          now,
          now,
          now + this.undoMs,
          one.id,
        )
        if (done.changes > 0) ids.push(one.id)
      }
      return ids
    })
    for (const one of changed) await this.announce(one)
    return this.view((await this.row(id)) as Row)
  }

  /** Undoes a dismissal while the agent has not heard of it. */
  async reopen(id: string): Promise<AgentAskView> {
    await this.sweep()
    const row = await this.row(id)
    if (!row) throw new AskError("no ask has that id", 404)
    if (row.state === "open") return this.view(row)
    if (row.state !== "dropped" || row.tell_ms === null) {
      throw new AskError("that ask can no longer be reopened", 409)
    }
    const now = this.now()
    // Only while the agent has not heard of the dismissal (the sweep clears
    // tell_ms as it tells), and a dialog only whole: in one step, every question
    // dismissed with it comes back, or none does.
    const changed = await this.db.tx(async () => {
      const rows = (await this.groupRows(row)).filter(
        (one) => one.id === id || (one.state === "dropped" && one.closed_ms === row.closed_ms),
      )
      if (rows.some((one) => one.state !== "dropped" || one.tell_ms === null)) {
        throw new AskError("that ask can no longer be reopened", 409)
      }
      for (const one of rows) {
        const done = await this.db.run(
          "UPDATE agent_asks SET state = 'open', closed_ms = NULL, tell_ms = NULL, updated_ms = ?, revision = revision + 1 WHERE id = ? AND state = 'dropped' AND tell_ms IS NOT NULL",
          now,
          one.id,
        )
        if (done.changes === 0) throw new AskError("that ask can no longer be reopened", 409)
      }
      return rows.map((one) => one.id)
    })
    for (const one of changed) await this.announce(one)
    return this.view((await this.row(id)) as Row)
  }

  // ---- waiting

  /** Whether a pull waiting now would be handed this ask: the push then gives it a moment to. */
  pulling(ask: Pick<PushableAsk, "ask_id" | "terminal" | "session">): boolean {
    for (const pull of this.pulls) {
      if (pull.id !== undefined ? pull.id === ask.ask_id : pull.terminal === ask.terminal)
        return true
      if (pull.session !== undefined && pull.session !== "" && pull.session === ask.session)
        return true
    }
    return false
  }

  /** Runs a pull, known as waiting while it does. */
  private async pull<T>(pull: Pull, wait: () => Promise<T>): Promise<T> {
    this.pulls.add(pull)
    try {
      return await wait()
    } finally {
      this.pulls.delete(pull)
    }
  }

  /** Resolves when something changes here, or after `ms`. */
  private changeOrTimeout(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        if (timer) clearTimeout(timer)
        this.waiters.delete(done)
        signal?.removeEventListener("abort", done)
        resolve()
      }
      timer = setTimeout(done, Math.max(0, ms))
      this.waiters.add(done)
      signal?.addEventListener("abort", done)
    })
  }

  /**
   * Waits up to `ms` for the ask to be settled for its agent. Another throne
   * on the same database settles asks too, so the row is read again every
   * second whatever this one hears.
   */
  async waitOne(
    id: string,
    ms: number,
    signal?: AbortSignal,
    /** `acks`: the caller acknowledges the line (`delivered`), so it is only held for it. */
    options: { acks?: boolean } = {},
  ): Promise<AgentAskStatus | undefined> {
    return this.pull({ id }, () => this.waitingOne(id, ms, signal, options))
  }

  private async waitingOne(
    id: string,
    ms: number,
    signal: AbortSignal | undefined,
    options: { acks?: boolean },
  ): Promise<AgentAskStatus | undefined> {
    const until = this.now() + ms
    for (;;) {
      await this.sweep()
      const row = await this.row(id)
      if (!row) throw new AskError("no ask has that id", 404)
      const status = this.status(row)
      if (status.state !== "open") {
        // Asked for by its id, it is answered whoever else was handed it.
        if (options.acks) await this.hold(id, this.ackMs)
        else await this.delivered(id, "pull")
        return status
      }
      const left = until - this.now()
      if (left <= 0 || signal?.aborted) return undefined
      await this.changeOrTimeout(Math.min(left, 1000), signal)
    }
  }

  /**
   * The agent's asks settled after `after` (a cursor this returns), waiting
   * up to `ms` for the first. Withdrawn ones are the agent's own doing and
   * are left out.
   */
  async waitMine(
    terminal: string,
    filter: { after: number },
    ms: number,
    signal?: AbortSignal,
  ): Promise<{ cursor: number; asks: AgentAskStatus[] }> {
    return this.pull({ terminal }, () => this.waitingMine(terminal, filter, ms, signal))
  }

  private async waitingMine(
    terminal: string,
    filter: { after: number },
    ms: number,
    signal?: AbortSignal,
  ): Promise<{ cursor: number; asks: AgentAskStatus[] }> {
    const until = this.now() + ms
    for (;;) {
      await this.sweep()
      const rows = await this.db.all<Row>(
        "SELECT * FROM agent_asks WHERE terminal = ? AND settle_seq > ? ORDER BY settle_seq",
        terminal,
        filter.after,
      )
      const cursor = rows.reduce((top, row) => Math.max(top, row.settle_seq ?? 0), filter.after)
      const asks = rows
        .map((row) => this.status(row))
        .filter((one) => one.state !== "withdrawn" && one.state !== "open")
      const left = until - this.now()
      if (asks.length > 0 || left <= 0 || signal?.aborted) {
        // A cursor's caller acknowledges nothing: what it is handed has reached it.
        for (const one of asks) await this.delivered(one.ask_id, "pull")
        return { cursor, asks }
      }
      filter = { ...filter, after: cursor }
      await this.changeOrTimeout(Math.min(left, 1000), signal)
    }
  }

  /**
   * The agent's asks that are settled and not yet delivered, waiting up
   * to `ms` for the first. No cursor: throne holds what was handed over, so a caller that starts again misses nothing.
   * Each ask returned is held for the caller until it acknowledges it
   * (`delivered`), and handed out again when it does not. The agent is its
   * terminal, and its session when the caller knows it (a resumed one's asks
   * were filed from another terminal).
   */
  async waitUndelivered(
    who: { terminal: string; session?: string | undefined },
    ms: number,
    signal?: AbortSignal,
  ): Promise<AgentAskStatus[]> {
    return this.pull({ terminal: who.terminal, session: who.session }, () =>
      this.waitingUndelivered(who, ms, signal),
    )
  }

  private async waitingUndelivered(
    who: { terminal: string; session?: string | undefined },
    ms: number,
    signal?: AbortSignal,
  ): Promise<AgentAskStatus[]> {
    const until = this.now() + ms
    for (;;) {
      await this.sweep()
      const now = this.now()
      const settled = (
        await this.db.all<Row>(
          `SELECT * FROM agent_asks
           WHERE ((terminal = ? AND (session IS NULL OR session = '' OR ?::text = '')) OR session = NULLIF(?::text, ''))
             AND settle_seq IS NOT NULL AND delivered_ms IS NULL AND state <> 'withdrawn'
             AND source = 'tool' AND (held_until_ms IS NULL OR held_until_ms <= ?)
           ORDER BY settle_seq`,
          who.terminal,
          who.session ?? "",
          who.session ?? "",
          now,
        )
      )
        .filter((row) => this.settled(row))
        .map((row) => this.status(row))
      // Each is handed out only when this caller takes its hold.
      const asks: AgentAskStatus[] = []
      for (const one of settled) if (await this.hold(one.ask_id, this.ackMs)) asks.push(one)
      const left = until - this.now()
      if (asks.length > 0 || left <= 0 || signal?.aborted) return asks
      await this.changeOrTimeout(Math.min(left, 1000), signal)
    }
  }

  /** The current end of every agent's settled asks: a cursor that skips what is already settled. */
  async cursorNow(): Promise<number> {
    const got = await this.db.get<{ n: number | null }>(
      "SELECT MAX(settle_seq) AS n FROM agent_asks",
    )
    return got?.n ?? 0
  }
}

/**
 * One settled ask as one line: `<ask_id> <state> <choice> <text>`. It is what
 * `throne-ask-wait` prints and what throne types into the asker's terminal, so
 * an agent that meets both knows them for the same answer by the ask's id.
 * Control characters go: the text is the person's, and it is typed.
 */
export const lineOf = (one: AgentAskStatus): string => {
  const text = (one.text ?? "")
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return one.state === "answered"
    ? `${one.ask_id} answered ${one.choice ?? "-"} ${text}`.trimEnd()
    : `${one.ask_id} ${one.state}`
}

/** What marks a line throne typed into a terminal as the Inbox's. */
export const PUSH_PREFIX = "[throne inbox]"

/**
 * The line throne types into the asking session's terminal: its fixed mark,
 * then the line `throne-ask-wait` prints. It carries the ask's id, its state,
 * and for an answer the option picked (its id and label) or the person's own
 * words: never the question or the `why`. A session from before throne had its
 * name watches for the mark by the `former` one.
 */
export const pushLine = (one: AgentAskStatus, former = false): string =>
  `${former ? formerName(PUSH_PREFIX) : PUSH_PREFIX} ${lineOf(one)}`
