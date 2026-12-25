// What throne notifies the person of, and in which words: the server's Web
// Push (push.ts) and the desktop app (the UI's desktop.ts) both send these, so
// a phone and a desk say the same thing about the same Inbox item, under the
// same tag, and close it when it leaves the Inbox.
import type { Terminal } from "./index.ts"
import { parseQuestion, permissionCall } from "./index.ts"
import {
  type InboxAsk,
  type InboxBot,
  type InboxItem,
  inboxTag,
  throneAnswersTrust,
  trustMessage,
} from "./inbox.ts"

// A finished turn is not in the Inbox, so it is never pushed: no kind for it.
export const pushKinds = [
  "agent_question",
  "agent_permission",
  "bot_ask",
  "bot_down",
  "bot_recovered",
  // An agent or claude.ai asking for the person with the notify tool: sent as asked, never gated.
  "agent_notify",
] as const
export type PushKind = (typeof pushKinds)[number]
export type Kinds = Record<PushKind, boolean>

/** A new device's choice: everything that needs the admin, not finished work. */
export const defaultKinds: Kinds = {
  agent_question: true,
  agent_permission: true,
  bot_ask: true,
  // A bot down when it should be running, and back (alerts.ts, which pushes
  // a recovery only when Settings › Notifications says so).
  bot_down: true,
  bot_recovered: true,
  agent_notify: true,
}

/** What throne's service worker shows: a title, a body, and where a tap opens. */
export interface Notice {
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly url: string
}
/** Bot terminals have a bot page, not an agent page. */
export const pageOf = (terminal: Terminal): string => {
  const bot = terminal.labels["throne.bot"]
  return bot
    ? `/bot/${encodeURIComponent(bot)}`
    : `/agent/${encodeURIComponent(terminal.name ?? terminal.address.replaceAll("/", "~"))}`
}

/** Programs that only start another, whose name says nothing about the session: never a title. */
const wrappers: ReadonlySet<string> = new Set([
  "fnox",
  "mise",
  "env",
  "bash",
  "sh",
  "zsh",
  "node",
  "bun",
])

/** Who a notification is from: the bot or agent by its name, never the program that runs it. */
export const titleOf = (terminal: Terminal): string =>
  terminal.labels["throne.bot"] ||
  terminal.title ||
  terminal.labels["throne.title"] ||
  terminal.name ||
  (terminal.program && !wrappers.has(terminal.program) ? terminal.program : "") ||
  "An agent"

/**
 * What a terminal's status is worth a notification as, if anything: a
 * question or a permission request. A trust dialog throne answers itself is
 * not one, nor a finished turn (it is not in the Inbox).
 */
export function agentNotice(terminal: Terminal): { kind: PushKind; notice: Notice } | undefined {
  const status = terminal.status
  if (!terminal.live || !status) return undefined
  const tag = `agent:${terminal.address}`
  const url = pageOf(terminal)
  const title = titleOf(terminal)
  if (status.state === "blocked" && status.kind === "question") {
    const question = parseQuestion(status.msg)
    return {
      kind: "agent_question",
      notice: {
        title: `${title} asks`,
        body: question?.text ?? status.msg ?? "A question",
        tag,
        url,
      },
    }
  }
  if (status.state === "blocked" && status.kind === "permission") {
    if (throneAnswersTrust(terminal)) return undefined
    if (status.msg === trustMessage) {
      return {
        kind: "agent_permission",
        notice: { title: `${title} asks to trust its folder`, body: terminal.cwd ?? "", tag, url },
      }
    }
    // A status that names no tool says nothing to approve: the notice says only that it waits.
    const what = permissionCall(status.msg)
    return {
      kind: "agent_permission",
      notice: what
        ? { title: `${title} wants to run`, body: what, tag, url }
        : {
            title: `${title} needs your permission`,
            body: "Open it to see what it asks.",
            tag,
            url,
          },
    }
  }
  return undefined
}

/**
 * The page an ask's notification opens: Now, at that ask's card. The page
 * reads `ask` once it loads, and opens the card in Now's carousel or the
 * Inbox's (App.ts, `openAsk`).
 */
export const askLink = (id: string): string => `/now?ask=${encodeURIComponent(id)}`

/** The part of an ask a notice reads. */
export interface NoticeAsk extends InboxAsk {
  readonly question: string
  readonly agent?:
    | {
        readonly address: string
        readonly source?: string
        readonly title?: string
        readonly page?: string
      }
    | undefined
}

/** The part of a bot a notice reads. */
export interface NoticeBot extends InboxBot {
  readonly health?:
    | {
        readonly down: boolean
        readonly since: string | null
        readonly state?: string
        readonly reason?: string | null
      }
    | null
    | undefined
}

/**
 * What an Inbox item is worth as a notification, in the server's words: an
 * agent's dialog as `agentNotice` says, an agent's ask as throne files it, a
 * bot's ask as chat sends it, a bot that is down as its alert says.
 */
export function inboxNotice(
  item: InboxItem<NoticeAsk, NoticeBot>,
): { kind: PushKind; notice: Notice } | undefined {
  const tag = inboxTag(item)
  if (item.kind === "agent") return agentNotice(item.terminal)
  if (item.kind === "ask") {
    const { ask } = item
    if (ask.agent) {
      return {
        kind: "agent_question",
        notice: {
          title: ask.alert ? "Throne alert" : `${ask.agent.title ?? "An agent"} asks`,
          body: ask.question,
          tag,
          url: askLink(ask.id),
        },
      }
    }
    return {
      kind: "bot_ask",
      notice: {
        title: ask.bot,
        body: ask.question,
        tag,
        url: askLink(ask.id),
      },
    }
  }
  const { bot } = item
  return {
    kind: "bot_down",
    notice: {
      title: `${bot.name} is ${bot.health?.state ?? "down"}`,
      body: bot.health?.reason ?? "",
      tag,
      url: `/bot/${encodeURIComponent(bot.name)}`,
    },
  }
}
