// Chat's people API as the UI reads it: the few wire shapes lasso shows,
// decoded at the boundary, and the rules over them. Chat is reached only
// through lasso's own door, `/api/chat`, as the bots' owner.
import { safeAskUrl } from "@lasso/protocol"
import { Schema } from "effect"

export const Thread = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  kind: Schema.Literals(["main", "thread"]),
  title: Schema.String,
  archived: Schema.Boolean,
  created_at: Schema.String,
})
export type Thread = typeof Thread.Type

export const Attachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.Number,
  /** Chat's read of its bytes: an image is shown in the thread. */
  kind: Schema.optionalKey(Schema.Literals(["image", "file"])),
})
export type Attachment = typeof Attachment.Type

export const MessageState = Schema.Literals(["queued", "delivered", "failed"])

export const Message = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  /** Its place in the thread's history: what `before` takes. */
  cursor: Schema.String,
  role: Schema.Literals(["person", "bot"]),
  text: Schema.String,
  /** False on a bot's interim note. */
  done: Schema.Boolean,
  created_at: Schema.String,
  state: Schema.optionalKey(MessageState),
  client_id: Schema.optionalKey(Schema.String),
  in_reply_to: Schema.optionalKey(Schema.String),
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  /** The ask this message carries: an ask's own thread starts with it. */
  ask_id: Schema.optionalKey(Schema.String),
})
export type Message = typeof Message.Type

export const AskOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** A link the option opens as it answers: sms:, tel:, mailto: or https:. */
  url: Schema.optionalKey(Schema.String),
})
export type AskOption = typeof AskOption.Type

/**
 * An option's link as a card draws it, or undefined for a plain option (or a
 * link the rule refuses, which is then drawn as a plain option). An app link
 * (Messages, a call, Mail) opens in place, as iOS hands it to its app; a page
 * opens in a new tab.
 */
export const optionLink = (
  option: AskOption,
): { readonly href: string; readonly kind: "sms" | "tel" | "mailto" | "web" } | undefined => {
  const href = safeAskUrl(option.url)
  if (href === undefined) return undefined
  const scheme = href.slice(0, href.indexOf(":")).toLowerCase()
  return {
    href,
    kind: scheme === "sms" || scheme === "tel" || scheme === "mailto" ? scheme : "web",
  }
}

/**
 * Opens an option's link from a key press, where no `<a>` was pressed: a
 * page in a new tab, an app link in place. A tap or click follows the
 * card's own `<a>` instead, which iOS lets through where it blocks this.
 */
export const openOptionLink = (option: AskOption): void => {
  const link = optionLink(option)
  if (link === undefined || typeof window === "undefined") return
  if (link.kind === "web") window.open(link.href, "_blank", "noopener,noreferrer")
  else window.location.href = link.href
}

export const Ask = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  thread_id: Schema.String,
  question: Schema.String,
  why: Schema.optionalKey(Schema.String),
  category: Schema.Literals(["money", "people", "other", "permission"]),
  options: Schema.Array(AskOption),
  allow_other: Schema.Boolean,
  state: Schema.Literals(["open", "answered", "withdrawn", "dropped", "expired"]),
  revision: Schema.Number,
  deadline: Schema.optionalKey(Schema.String),
  /** On a dropped ask: until when the drop can be undone. */
  reopen_until: Schema.optionalKey(Schema.String),
  /** What the bot's session said about the tool call: text to show, never to act on. */
  permission: Schema.optionalKey(
    Schema.Struct({
      tool_name: Schema.String,
      description: Schema.String,
      input_preview: Schema.String,
    }),
  ),
  created_at: Schema.String,
  /** The ask's own thread, once someone opened it. */
  discussion_thread_id: Schema.optionalKey(Schema.String),
  /**
   * An agent's ask (lasso's own, not chat's): the terminal that asked, its
   * title then, its page, and what filed it (`tool`: ask_user; `hook`: the
   * mod's mirror of a dialog). `bot` is empty on one.
   */
  agent: Schema.optionalKey(
    Schema.Struct({
      address: Schema.String,
      title: Schema.String,
      page: Schema.optionalKey(Schema.String),
      source: Schema.Literals(["tool", "hook"]),
      /** Answered in the agent's terminal only: lasso shows it. */
      terminal_only: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /** An agent's tags for it: shown on the card, and what the Inbox filters by. */
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The agent cannot go on without the answer. */
  blocking: Schema.optionalKey(Schema.Boolean),
  /** How the person answered it: an option (its id and label), or their own words. */
  answer: Schema.optionalKey(
    Schema.Struct({
      choice: Schema.optionalKey(Schema.String),
      label: Schema.optionalKey(Schema.String),
      other: Schema.optionalKey(Schema.String),
    }),
  ),
  /** The bot's note when it was done with what the ask was about (`ask_resolve`). */
  resolution: Schema.optionalKey(Schema.String),
  resolved_at: Schema.optionalKey(Schema.String),
  updated_at: Schema.optionalKey(Schema.String),
  /** When it was settled: answered, dismissed, withdrawn or expired. */
  closed_at: Schema.optionalKey(Schema.String),
})
export type Ask = typeof Ask.Type

/** Who asked: the bot, or the agent by its title. */
export const askerOf = (ask: Ask): string => ask.agent?.title ?? ask.bot

/** An agent's ask is lasso's own; a bot's is chat's. */
export const isAgentAsk = (ask: { readonly id: string }): boolean => ask.id.startsWith("aask_")

/** Where an ask is answered, dropped and reopened. */
export const askPath = (id: string): string =>
  isAgentAsk({ id })
    ? `/api/agent-asks/${encodeURIComponent(id)}`
    : `/api/chat/asks/${encodeURIComponent(id)}`

/** What the Inbox shows: everything, or the asks with one label, or one asker's. */
export interface InboxFilter {
  readonly label?: string | undefined
  readonly asker?: string | undefined
}

export const matchesFilter = (ask: Ask, filter: InboxFilter | null): boolean =>
  filter === null ||
  ((filter.label === undefined || (ask.labels ?? []).includes(filter.label)) &&
    (filter.asker === undefined || askerOf(ask) === filter.asker))

/** A bot as its owner holds it in chat. */
export const BotInfo = Schema.Struct({
  name: Schema.String,
  connected: Schema.Boolean,
  last_seen_at: Schema.optionalKey(Schema.String),
})
export type BotInfo = typeof BotInfo.Type

export const Job = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  name: Schema.String,
  message: Schema.String,
  cron: Schema.String,
  time_zone: Schema.String,
  enabled: Schema.Boolean,
  next_run: Schema.optionalKey(Schema.String),
  last_run: Schema.optionalKey(Schema.String),
  last_status: Schema.optionalKey(Schema.String),
})
export type Job = typeof Job.Type

export const AsksAnswer = Schema.Struct({ asks: Schema.Array(Ask) })
export const AskAnswer = Schema.Struct({ ask: Ask })
export const BotsAnswer = Schema.Struct({ bots: Schema.Array(BotInfo) })
export const ThreadsAnswer = Schema.Struct({ threads: Schema.Array(Thread) })
export const ThreadAnswer = Schema.Struct({ thread: Thread })
export const MessagesAnswer = Schema.Struct({
  messages: Schema.Array(Message),
  older_cursor: Schema.NullOr(Schema.String),
})
export const SentAnswer = Schema.Struct({ message: Message })
export const JobsAnswer = Schema.Struct({ jobs: Schema.Array(Job) })
export const JobAnswer = Schema.Struct({ job: Job })
export const PreviewAnswer = Schema.Struct({ times: Schema.Array(Schema.String) })

/** What `GET /api/chat/stream` says, one member per event name lasso reads. */
export const StreamEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("hello") }),
  Schema.Struct({ type: Schema.Literal("message"), message: Message }),
  Schema.Struct({
    type: Schema.Literal("message_state"),
    thread_id: Schema.String,
    message_id: Schema.String,
    state: MessageState,
  }),
  Schema.Struct({ type: Schema.Literal("ask"), ask: Ask }),
  Schema.Struct({
    type: Schema.Literal("bot_presence"),
    bot: Schema.String,
    connected: Schema.Boolean,
    last_seen_at: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("thread"), thread: Thread }),
])
export type StreamEvent = typeof StreamEvent.Type

const decodeEvent = Schema.decodeUnknownOption(StreamEvent)

/**
 * One event of the stream as lasso reads it, from its name and its data, or
 * undefined for a name lasso has no use for or data that makes no sense.
 */
export const streamEventOf = (name: string, data: string): StreamEvent | undefined => {
  let body: unknown
  try {
    body = JSON.parse(data)
  } catch {
    return undefined
  }
  const shaped =
    name === "message"
      ? { type: name, message: body }
      : name === "hello"
        ? { type: name }
        : typeof body === "object" && body !== null
          ? { ...body, type: name }
          : undefined
  const event = shaped === undefined ? undefined : decodeEvent(shaped)
  return event !== undefined && event._tag === "Some" ? event.value : undefined
}

/** The thread's page in lasso, which is the bot's. */
export const threadPath = (bot: string, thread: string): string =>
  `/bots/${encodeURIComponent(bot)}/threads/${encodeURIComponent(thread)}`

const ms = (instant: string | undefined): number => {
  const at = instant === undefined ? Number.NaN : Date.parse(instant)
  return Number.isNaN(at) ? 0 : at
}

export const askMs = (ask: Ask): number => ms(ask.created_at)

const minute = 60_000

/** Asks about money, people and permissions go ahead of whatever else arrived that minute. */
export const pressing = (ask: Ask): boolean =>
  ask.category === "money" ||
  ask.category === "people" ||
  ask.category === "permission" ||
  ask.blocking === true

/** Whether a dropped ask can still be brought back. */
export const undoable = (ask: Ask, now: number): boolean =>
  ask.state === "dropped" && ask.reopen_until !== undefined && ms(ask.reopen_until) > now

/** Whether lasso still holds an ask: one that waits, or one whose drop can be undone. */
export const held = (ask: Ask, now: number): boolean => ask.state === "open" || undoable(ask, now)

/**
 * The asks lasso holds once it learns of `ask`: it takes the place of an
 * older revision of itself, and leaves when it is settled for good.
 */
export const withAsk = (asks: ReadonlyArray<Ask>, ask: Ask, now: number): ReadonlyArray<Ask> => {
  const known = asks.find((one) => one.id === ask.id)
  if (known && known.revision > ask.revision) return asks
  const rest = asks.filter((one) => one.id !== ask.id)
  return held(ask, now) ? [...rest, ask] : rest
}

/**
 * The asks lasso holds once chat has listed the open ones: those, and any
 * dropped here whose undo still runs, which the list of open asks leaves out.
 */
export const withOpenAsks = (
  asks: ReadonlyArray<Ask>,
  open: ReadonlyArray<Ask>,
  now: number,
): ReadonlyArray<Ask> => [
  ...open.filter((ask) => ask.state === "open"),
  ...asks.filter((ask) => undoable(ask, now) && !open.some((one) => one.id === ask.id)),
]

export const openAsks = (asks: ReadonlyArray<Ask>): ReadonlyArray<Ask> =>
  asks.filter((ask) => ask.state === "open")

/** How long ago, as short as it reads: `3m ago`. */
export const since = (now: number, then: number): string => {
  const minutes = Math.floor((now - then) / minute)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** Whether a bot's channel is there, in a few words. */
export const presenceOf = (bot: BotInfo, now: number): string =>
  bot.connected
    ? "connected"
    : bot.last_seen_at === undefined
      ? "never connected"
      : `last seen ${since(now, ms(bot.last_seen_at))}`

/** When each thread last had a message, as far as this page has seen. */
export type Activity = Readonly<Record<string, number>>

/** A bot's threads: the main one first, then the one last written in. */
export const threadsOf = (
  threads: ReadonlyArray<Thread>,
  bot: string,
  activity: Activity,
): ReadonlyArray<Thread> => {
  const at = (thread: Thread) => activity[thread.id] ?? ms(thread.created_at)
  return (
    threads
      // A bot's own conversation is its session, not a thread: the chat's per-person
      // main thread (where asks are filed) is never listed as one.
      .filter((thread) => thread.bot === bot && !thread.archived && thread.kind !== "main")
      .sort((a, b) => at(b) - at(a) || a.id.localeCompare(b.id))
  )
}

/** How many threads Now lists before "Show more". */
export const threadsShown = 5

/**
 * Every bot's open threads for Now, newest first: never a bot's main
 * conversation, an archived thread, or a thread with a bot lasso no longer
 * has (it would open on "gone"). `shown` is the first few unless all are asked for.
 */
export const nowThreads = (
  threads: ReadonlyArray<Thread>,
  bots: ReadonlyArray<string>,
  all: boolean,
  limit = threadsShown,
): {
  readonly threads: ReadonlyArray<Thread>
  readonly shown: ReadonlyArray<Thread>
  readonly more: number
} => {
  const open = threads
    .filter((thread) => !thread.archived && thread.kind !== "main" && bots.includes(thread.bot))
    .toSorted((a, b) => ms(b.created_at) - ms(a.created_at) || a.id.localeCompare(b.id))
  const shown = all ? open : open.slice(0, limit)
  return { threads: open, shown, more: open.length - shown.length }
}

/** When a thread was opened, in epoch ms. */
export const openedAt = (thread: Thread): number => ms(thread.created_at)

export const titleOfThread = (thread: Thread): string =>
  thread.title !== "" ? thread.title : "Untitled"

/** A message the person sent that the server has not answered for yet. */
export interface Pending {
  readonly clientId: string
  readonly text: string
}

/**
 * The history once `message` is known: it replaces itself by id, keeps the
 * order chat gave (a newer message goes last), and no message is there twice.
 */
export const withMessage = (
  messages: ReadonlyArray<Message>,
  message: Message,
): ReadonlyArray<Message> =>
  messages.some((one) => one.id === message.id)
    ? messages.map((one) => (one.id === message.id ? message : one))
    : [...messages, message]

/** What is still on its way once `message` has arrived: all but the one it was. */
export const withoutPending = <P extends Pending>(
  pending: ReadonlyArray<P>,
  message: Message,
): ReadonlyArray<P> =>
  message.client_id === undefined
    ? pending
    : pending.filter((one) => one.clientId !== message.client_id)

/**
 * What became of a message the person sent, in one quiet word: queued for
 * the bot, delivered to its session, answered, or failed. Null for a bot's.
 */
export const stateOfMessage = (
  message: Message,
  messages: ReadonlyArray<Message>,
): "queued" | "delivered" | "answered" | "failed" | null => {
  if (message.role !== "person") return null
  if (messages.some((one) => one.role === "bot" && one.done && one.in_reply_to === message.id)) {
    return "answered"
  }
  return message.state ?? null
}

/** A clock time in a zone, such as `Mon 08:30`; the instant as written when the zone is unknown. */
export const clockIn = (instant: string, timeZone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(instant))
  } catch {
    return instant
  }
}

/** The time of day a message was written, on this browser's clock. */
export const timeOf = (instant: string): string => {
  const at = new Date(instant)
  return Number.isNaN(at.getTime())
    ? ""
    : `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`
}

/** When an ask was settled, else when it last changed. */
export const closedMs = (ask: Ask): number =>
  ms(ask.closed_at) || ms(ask.updated_at) || ms(ask.created_at)

/**
 * How a settled ask ended, in a few words: "Withdrawn by jessica · Superseded:
 * …", "Answered · Yes", "Dismissed", "Expired". The bot's note follows when it
 * left one.
 */
export const closedWords = (ask: Ask): string => {
  const answer = ask.answer?.label ?? ask.answer?.other
  const how =
    ask.state === "withdrawn"
      ? `Withdrawn by ${askerOf(ask)}`
      : ask.state === "answered"
        ? answer === undefined
          ? "Answered"
          : `Answered · ${answer}`
        : ask.state === "dropped"
          ? "Dismissed"
          : ask.state === "expired"
            ? "Expired"
            : "Open"
  const note = ask.resolution?.trim()
  return note ? `${how} · ${note}` : how
}

/**
 * Whether a settled ask belongs in Done: what someone asked and the person
 * might want back. A relayed approval and a hook's mirror of a terminal
 * dialog were answered where they were asked, so neither is.
 */
export const doneAsk = (ask: Ask): boolean =>
  ask.state !== "open" && ask.category !== "permission" && ask.agent?.source !== "hook"

/** The settled asks lasso holds once it learns of `ask`: it joins them when it closes, and leaves when it opens again. */
export const withClosedAsk = (closed: ReadonlyArray<Ask>, ask: Ask): ReadonlyArray<Ask> => {
  const known = closed.find((one) => one.id === ask.id)
  if (known && known.revision > ask.revision) return closed
  const rest = closed.filter((one) => one.id !== ask.id)
  return ask.state === "open" ? rest : [ask, ...rest]
}

/** What a thread draws, in order: its messages, and its asks as cards. */
export type ThreadItem =
  | { readonly kind: "message"; readonly message: Message }
  | { readonly kind: "ask"; readonly ask: Ask }

/**
 * A thread's messages with its asks among them. A message that carries an
 * ask is drawn as that ask's card in its place (the first one carrying it;
 * a later one stays the bot's own words). A settled ask no message carries
 * sits where it ended, among the messages loaded (`complete`: the history is
 * all there; otherwise one older than the first page waits for its page).
 * An open ask no message carries goes after everything (`trailing`).
 */
export const threadItems = (
  messages: ReadonlyArray<Message>,
  asks: ReadonlyArray<Ask>,
  complete: boolean,
): { readonly items: ReadonlyArray<ThreadItem>; readonly trailing: ReadonlyArray<Ask> } => {
  const placed = new Set<string>()
  const carried = new Map<string, Ask>()
  for (const message of messages) {
    const ask =
      message.ask_id === undefined ? undefined : asks.find((one) => one.id === message.ask_id)
    if (ask && !placed.has(ask.id)) {
      carried.set(message.id, ask)
      placed.add(ask.id)
    }
  }
  const oldest = complete ? -Infinity : ms(messages[0]?.created_at)
  const loose = asks
    .filter((ask) => ask.state !== "open" && !placed.has(ask.id) && closedMs(ask) >= oldest)
    .toSorted((a, b) => closedMs(a) - closedMs(b))
  for (const ask of loose) placed.add(ask.id)
  const items: ThreadItem[] = []
  for (const message of messages) {
    const at = ms(message.created_at)
    while (loose.length > 0 && closedMs(loose[0]!) <= at)
      items.push({ kind: "ask", ask: loose.shift()! })
    const ask = carried.get(message.id)
    items.push(ask ? { kind: "ask", ask } : { kind: "message", message })
  }
  for (const ask of loose) items.push({ kind: "ask", ask })
  return { items, trailing: asks.filter((ask) => !placed.has(ask.id) && ask.state === "open") }
}
