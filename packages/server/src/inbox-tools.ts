// The person's Inbox as one list on `/mcp`: every agent's ask (ask_user), every
// bot's ask, each agent blocked on a dialog no ask stands for, and each bot
// alerted down, by the rule the UI and the push gate list by (`inboxItems`).
// Answering, dismissing and reopening take any ask's id and go to whichever
// side holds it: an agent's (`aask_…`) to throne's asks, a bot's to chat. The
// split tools (agent_ask_*, chat_ask_*) stay for callers that use them.
import type { InboxItem, Terminal } from "@throne/protocol"
import type { AgentAskView, AgentAsks } from "./agent-asks.ts"
import { AskError } from "./agent-asks.ts"
import type { ChatDoor } from "./actions.ts"
import type { Tool } from "./mcp.ts"

export interface InboxToolDeps {
  /** What the Inbox holds now: `serverInbox`'s items. */
  readonly items: () => Promise<ReadonlyArray<InboxItem>>
  readonly asks: Pick<AgentAsks, "answer" | "drop" | "reopen" | "listClosed">
  /** Chat's People API as throne's administrator, as chat_* tools reach it. */
  readonly chat: ChatDoor
}

/** A bot's ask, as chat's API answers it. */
interface BotAsk {
  readonly id: string
  readonly bot: string
  readonly question: string
  readonly why?: string
  readonly category: string
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>
  readonly allow_other: boolean
  readonly state: string
  readonly deadline?: string
  readonly reopen_until?: string
  readonly permission?: unknown
  readonly answer?: unknown
  readonly task?: string
  readonly created_at: string
  readonly updated_at: string
  readonly closed_at?: string
}

const isAgentAsk = (ask: { readonly id: string; readonly bot: string }): boolean =>
  ask.id.startsWith("aask_") || ask.bot === ""

/** An agent's ask id: the prefix throne gives them. Anything else is a bot's. */
export const agentAskId = (id: string): boolean => id.startsWith("aask_")

const askEntry = (ask: AgentAskView | BotAsk) => {
  const common = {
    ask_id: ask.id,
    question: ask.question,
    ...(ask.why ? { why: ask.why } : {}),
    options: ask.options.map((one) => ({ id: one.id, label: one.label })),
    allow_other: ask.allow_other,
    state: ask.state === "dropped" ? "dismissed" : ask.state,
    created_at: ask.created_at,
    ...(ask.deadline ? { deadline: ask.deadline } : {}),
    ...(ask.reopen_until ? { reopen_until: ask.reopen_until } : {}),
    ...(ask.closed_at ? { closed_at: ask.closed_at } : {}),
    ...(ask.task ? { task: ask.task } : {}),
    ...(ask.answer ? { answer: ask.answer } : {}),
  }
  if ("agent" in ask && ask.alert) return { from: "alert" as const, ...common }
  if ("agent" in ask && isAgentAsk(ask)) {
    return {
      from: "agent" as const,
      agent: { address: ask.agent.address, title: ask.agent.title },
      ...common,
      ...(ask.blocking ? { blocking: true } : {}),
    }
  }
  const bot = ask as BotAsk
  return {
    from: "bot" as const,
    bot: bot.bot,
    category: bot.category,
    ...common,
    ...(bot.permission ? { permission: bot.permission } : {}),
  }
}

const dialogEntry = (terminal: Terminal) => ({
  from: "agent_dialog" as const,
  agent: { address: terminal.address, title: terminal.title },
  dialog: terminal.status?.kind ?? "dialog",
  ...(terminal.status?.msg ? { message: terminal.status.msg } : {}),
  ...(terminal.status?.questions ? { questions: terminal.status.questions } : {}),
  since: new Date(terminal.statusMs ?? 0).toISOString(),
  answer_with:
    terminal.status?.kind === "permission"
      ? "answer_permission"
      : "answer_question (or press_dialog_key)",
})

/** One Inbox item as the tool answers it. */
export const inboxEntry = (item: InboxItem) =>
  item.kind === "ask"
    ? askEntry(item.ask as unknown as AgentAskView | BotAsk)
    : item.kind === "agent"
      ? dialogEntry(item.terminal)
      : {
          from: "bot_down" as const,
          bot: item.bot.name,
          since: item.bot.health?.since ?? null,
          ...(item.bot.health?.state ? { state: item.bot.health.state } : {}),
          answer_with: "restart_bot, or dismiss_bot_alert",
        }

const chatCall = async <T>(door: ChatDoor, method: string, path: string, body?: unknown) => {
  const answer = await door(
    new Request(`http://throne.internal/api/chat/${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    }),
    `/${path.split("?")[0]}`,
  )
  const parsed = (await answer.json().catch(() => ({}))) as T & {
    error?: { message?: string } | string
  }
  if (!answer.ok) {
    const error = parsed.error
    throw new AskError(
      typeof error === "string" ? error : (error?.message ?? `failed (${answer.status})`),
      answer.status,
    )
  }
  return parsed
}

const optional = (value: unknown, name: string): string | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new AskError(`${name} is a string`)
  return value
}

export function inboxTools(deps: InboxToolDeps): ReadonlyArray<Tool> {
  const text = (out: unknown) => JSON.stringify(out, null, 2)
  const idOnly = {
    type: "object",
    properties: { ask_id: { type: "string" } },
    required: ["ask_id"],
    additionalProperties: false,
  }
  const askId = (args: Record<string, unknown>) => {
    const id = String(args.ask_id ?? "").trim()
    if (!id) throw new AskError("ask_id is required")
    return id
  }
  return [
    {
      name: "inbox",
      description:
        "The person's whole Throne Inbox in one list, as the UI shows it: every open ask from agents (ask_user) and from bots, each agent blocked on a dialog no ask stands for, and each bot alerted down; the longest wait first, throne's own alerts last. Each entry's from says which (agent, bot, agent_dialog, bot_down, alert). An alert asks nothing: it takes no answer, only inbox_drop. Answer an ask with inbox_answer and dismiss one with inbox_drop, whoever asked. state closed lists settled asks of the last days instead, newest first.",
      inputSchema: {
        type: "object",
        properties: {
          state: { type: "string", enum: ["open", "closed"] },
          days: { type: "number", description: "For closed: how far back, 1 to 90 (7)." },
          limit: { type: "number", description: "For closed: at most this many (100)." },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        const state = args.state ?? "open"
        if (state !== "open" && state !== "closed") throw new AskError("state is open or closed")
        if (state === "open") {
          const items = (await deps.items()).map(inboxEntry)
          return text({ count: items.length, items })
        }
        const days = Number(args.days ?? 7)
        const asked = Number(args.limit ?? 100)
        if (!(days > 0 && days <= 90)) throw new AskError("days is from 1 to 90")
        if (!(asked >= 1)) throw new AskError("limit is 1 or more")
        // Chat takes a whole number up to 500; the agents' side clamps the same.
        const limit = Math.min(Math.trunc(asked), 500)
        const since = Date.now() - days * 86_400_000
        const [agents, bots] = await Promise.all([
          deps.asks.listClosed(days, limit),
          chatCall<{ asks: BotAsk[] }>(deps.chat, "GET", `asks?state=closed&limit=${limit}`),
        ])
        const settledAt = (ask: AgentAskView | BotAsk) =>
          Date.parse(ask.closed_at ?? ask.updated_at) || 0
        const items = [...agents, ...bots.asks.filter((one) => settledAt(one) >= since)]
          .toSorted((a, b) => settledAt(b) - settledAt(a))
          .slice(0, limit)
          .map(askEntry)
        return text({ count: items.length, items })
      },
    },
    {
      name: "inbox_answer",
      description:
        "Answer any ask in the Inbox for the person, an agent's or a bot's, as the Inbox does: ask_id from inbox, and choice (an option's id) or other (their own words), exactly one. Whoever asked hears of it. An agent_dialog entry has no ask: answer it with the tool its answer_with names.",
      inputSchema: {
        type: "object",
        properties: {
          ask_id: { type: "string" },
          choice: { type: "string" },
          other: { type: "string" },
        },
        required: ["ask_id"],
        additionalProperties: false,
      },
      run: async (args) => {
        const id = askId(args)
        const choice = optional(args.choice, "choice")
        const other = optional(args.other, "other")
        if ((choice === undefined) === (other === undefined))
          throw new AskError("give exactly one of choice and other")
        if (agentAskId(id))
          return text({ ask: askEntry(await deps.asks.answer(id, { choice, other })) })
        const out = await chatCall<{ ask: BotAsk }>(
          deps.chat,
          "POST",
          `asks/${encodeURIComponent(id)}/answer`,
          choice !== undefined ? { choice } : { other },
        )
        return text({ ask: askEntry(out.ask) })
      },
    },
    {
      name: "inbox_drop",
      description:
        "Dismiss any ask in the Inbox without answering, an agent's or a bot's, as the Inbox does; inbox_reopen undoes it until its reopen_until.",
      inputSchema: idOnly,
      run: async (args) => {
        const id = askId(args)
        if (agentAskId(id)) return text({ ask: askEntry(await deps.asks.drop(id)) })
        const out = await chatCall<{ ask: BotAsk }>(
          deps.chat,
          "POST",
          `asks/${encodeURIComponent(id)}/drop`,
        )
        return text({ ask: askEntry(out.ask) })
      },
    },
    {
      name: "inbox_reopen",
      description: "Undo inbox_drop while the ask's undo window is open.",
      inputSchema: idOnly,
      run: async (args) => {
        const id = askId(args)
        if (agentAskId(id)) return text({ ask: askEntry(await deps.asks.reopen(id)) })
        const out = await chatCall<{ ask: BotAsk }>(
          deps.chat,
          "POST",
          `asks/${encodeURIComponent(id)}/reopen`,
        )
        return text({ ask: askEntry(out.ask) })
      },
    },
  ]
}
