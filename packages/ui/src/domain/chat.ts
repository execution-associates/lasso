// Chat's people API as the UI reads it: the few wire shapes throne shows,
// decoded at the boundary, and the rules over them. Chat is reached only
// through throne's own door, `/api/chat`, as the bots' owner.
import { safeAskUrl } from "@throne/protocol"
import { Schema } from "effect"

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
  /** Throne's own notice, not a question: nothing to answer, only Dismiss. */
  alert: Schema.optionalKey(Schema.Boolean),
  /**
   * An agent's ask (throne's own, not chat's): the terminal that asked, its
   * title then, its page, and what filed it (`tool`: ask_user; `hook`: the
   * mod's mirror of a dialog). `bot` is empty on one.
   */
  agent: Schema.optionalKey(
    Schema.Struct({
      address: Schema.String,
      title: Schema.String,
      page: Schema.optionalKey(Schema.String),
      source: Schema.Literals(["tool", "hook"]),
      /** Answered in the agent's terminal only: throne shows it. */
      terminal_only: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /** The agent cannot go on without the answer. */
  blocking: Schema.optionalKey(Schema.Boolean),
  /**
   * One question of an agent's dialog of several: its key, its place and how
   * many there are. The dialog is one card, every answer sent with one Submit.
   */
  group: Schema.optionalKey(
    Schema.Struct({ key: Schema.String, index: Schema.Number, size: Schema.Number }),
  ),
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

/** An agent's ask is throne's own; a bot's is chat's. */
export const isAgentAsk = (ask: { readonly id: string }): boolean => ask.id.startsWith("aask_")

/** Where an ask is answered, dropped and reopened. */
export const askPath = (id: string): string =>
  isAgentAsk({ id })
    ? `/api/agent-asks/${encodeURIComponent(id)}`
    : `/api/chat/asks/${encodeURIComponent(id)}`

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
export const JobsAnswer = Schema.Struct({ jobs: Schema.Array(Job) })
export const JobAnswer = Schema.Struct({ job: Job })
export const PreviewAnswer = Schema.Struct({ times: Schema.Array(Schema.String) })

/** What `GET /api/chat/stream` says, one member per event name throne reads. */
export const StreamEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("hello") }),
  Schema.Struct({ type: Schema.Literal("ask"), ask: Ask }),
  Schema.Struct({
    type: Schema.Literal("bot_presence"),
    bot: Schema.String,
    connected: Schema.Boolean,
    last_seen_at: Schema.optionalKey(Schema.String),
  }),
])
export type StreamEvent = typeof StreamEvent.Type

const decodeEvent = Schema.decodeUnknownOption(StreamEvent)

/**
 * One event of the stream as throne reads it, from its name and its data, or
 * undefined for a name throne has no use for or data that makes no sense.
 */
export const streamEventOf = (name: string, data: string): StreamEvent | undefined => {
  let body: unknown
  try {
    body = JSON.parse(data)
  } catch {
    return undefined
  }
  const shaped =
    name === "hello"
      ? { type: name }
      : typeof body === "object" && body !== null
        ? { ...body, type: name }
        : undefined
  const event = shaped === undefined ? undefined : decodeEvent(shaped)
  return event !== undefined && event._tag === "Some" ? event.value : undefined
}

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

/** Whether throne still holds an ask: one that waits, or one whose drop can be undone. */
export const held = (ask: Ask, now: number): boolean => ask.state === "open" || undoable(ask, now)

/**
 * The asks throne holds once it learns of `ask`: it takes the place of an
 * older revision of itself, and leaves when it is settled for good.
 */
export const withAsk = (asks: ReadonlyArray<Ask>, ask: Ask, now: number): ReadonlyArray<Ask> => {
  const known = asks.find((one) => one.id === ask.id)
  if (known && known.revision > ask.revision) return asks
  const rest = asks.filter((one) => one.id !== ask.id)
  return held(ask, now) ? [...rest, ask] : rest
}

/**
 * The asks throne holds once chat has listed the open ones: those, and any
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

/** The time of day an instant falls at, on this browser's clock. */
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

/** The settled asks throne holds once it learns of `ask`: it joins them when it closes, and leaves when it opens again. */
export const withClosedAsk = (closed: ReadonlyArray<Ask>, ask: Ask): ReadonlyArray<Ask> => {
  const known = closed.find((one) => one.id === ask.id)
  if (known && known.revision > ask.revision) return closed
  const rest = closed.filter((one) => one.id !== ask.id)
  return ask.state === "open" ? rest : [ask, ...rest]
}
