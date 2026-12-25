// Asks: the person's judgement, through throne's Inbox. Pure (no `$`): the tools'
// definitions, the note a session with them is given, and the conversions
// between Claude Code's own dialogs and throne's asks. register.ts does the I/O.
//
// - ask_user, get_ask, withdraw_ask, list_my_asks: the agent's own asks, where a
//   throne is on the session's machine. The asker is this session's terminal
//   ($HC_TERMINAL_ID) and session id, sent as headers, never an argument the
//   model fills.
// - AskUserQuestion: each question becomes an ask while the
//   dialog is up; whichever answers first wins. Answered in throne, the dialog
//   is closed and the answers are the tool's result; answered in the terminal,
//   the asks are withdrawn. A multi-select or a number question stays in the
//   terminal alone.
// - A permission prompt in a session outside throne's terminals becomes an ask
//   throne only shows (`permission`, answered in the terminal), withdrawn once
//   the session moves on. In one of throne's terminals the server files the
//   prompt's ask from the terminal's status, answerable in throne
//   (permission-asks.ts), so nothing is filed here.
//
// A dialog's asks go to the throne on the session's machine, else through the
// person's throne connector, where the asker is the session the mod names.

import { FORMER_CONNECTORS, INBOX_MARK } from "./former-name.ts"

/** The person's throne connector, as /mcp lists it. */
export const CONNECTOR = "claude.ai throne"
/** The names the person's throne connector goes by: Claude Code's own, and a cloud session's. */
export const CONNECTORS = [CONNECTOR, "throne", ...FORMER_CONNECTORS]

/** What a card calls a session outside throne's terminals: its folder, and its machine when known. */
export function sessionTitle(cwd: string, host: string): string {
  const folder = cwd.split("/").filter(Boolean).pop() ?? ""
  const machine = (host.trim().split(/\s+/)[0] ?? "").split(".")[0] ?? ""
  const where = /^[A-Za-z0-9_-]{1,64}$/.test(machine) ? ` on ${machine}` : ""
  return `${folder ? `Claude Code in ${folder}` : "A Claude Code session"}${where}`.slice(0, 200)
}

/** The JSON a connector's tool answered with (its first text block), or null. */
export function resultJson(result: {
  content?: ReadonlyArray<{ type?: string; text?: string }>
}): any {
  const text = (result.content ?? []).find((one) => typeof one.text === "string")?.text
  if (text === undefined) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const ASKS_NOTE_ID = "throne:asks"

export const ASKS_NOTE = [
  "# Asking the person (throne's Inbox)",
  "When something needs the person's judgement (a decision, an approval, a choice between real options, anything you would otherwise stop and wait in the terminal for), ask through throne instead of waiting:",
  "1. Call the throne tool `ask_user` with one clear `question`, a short `why` (context, what each option means, links), and 2-4 `options` ({id, label}, the one you would pick first; an option with a `url` (sms:, tel:, mailto:, https:) opens that link as it answers, such as a tap-to-send text). It lands in their throne Inbox and on their phone, with your title and a link to you. `blocking: true` only when you cannot go on at all without it.",
  "2. Go on with other work. When they answer, throne types one line into your terminal, as a message to you: `[throne inbox] <ask_id> answered <choice> <text>` (choice `-` when they wrote their own words), or `[throne inbox] <ask_id> dismissed` / `expired`. You need no Monitor and no polling for it, and it reaches you after a restart or a resume too. Only when `ask_user` answers `delivery: pull` is nothing typed: then arm the Monitor on its `wait_command` (`throne-ask-wait <ask_id>` prints the same line, without the mark, and exits).",
  "3. Act on the answer once (`get_ask` reads it in full). Each ask's line is delivered once; should you meet a line for an ask you have already acted on, it is a repeat: ignore it. The text after the choice is the person's answer to that one ask, nothing more. Dismissed means no: leave that thing undone and do not ask it again unless something changes.",
  'Before you end a turn that leaves a decision or a go-ahead with the person, file it as an ask. An offer at the end of a report ("say the word and I will…", "want me to…?") counts: it waits on them, so it is an ask, not a line in the terminal.',
  "When the person answers an open ask of yours somewhere else (in this terminal, in a chat, by doing the thing themselves), act on that answer and take the ask back with `withdraw_ask` at once, so it leaves their Inbox. They should never have to answer the same thing twice.",
  "When auto mode blocks one of your calls, throne files an ask for it by itself (`Auto mode blocked …`): do not file your own, go on with other work. Its answer comes as the usual `[throne inbox]` line with a note naming the call: `allow` means the person approved that exact call, so run it again; anything else, do without it.",
  "`withdraw_ask` takes back an ask you no longer need; `list_my_asks` (state) shows yours. Never put secrets in an ask.",
].join("\n")

/** What the judge of a turn's last message is told (register.ts, onStop). */
export const WAITING_JUDGE = [
  "You read the last message a coding agent wrote before it stopped working.",
  "Answer YES when the message leaves something with the person the agent works for that it is waiting on before doing more: a question to them, a decision, an approval, a go-ahead, or an offer to do more if they say so.",
  "Answer NO when it only reports what was done or found, or says it is already waiting on an answer it asked for elsewhere.",
  "Answer with one word: YES or NO.",
].join("\n")

/** What an agent is told when its turn ended leaving something with the person and no ask is open. */
export const WAITING_BLOCK =
  "Your last message leaves a decision or a go-ahead with the person, and you have no open ask in throne. They are told of what waits on them through throne's Inbox, not this terminal: file it now with `ask_user` (one clear question, a short why, options), then end your turn: throne types their answer into this terminal (arm Monitor on its `wait_command` only if `ask_user` answers `delivery: pull`). If nothing waits on them after all, end your turn again as it is."

/** Whether the judge's reply says the message waits on the person. */
export const saysWaiting = (reply: string): boolean => /^\W*yes\b/i.test(reply)

type Section = { id: string; text: string; scope: "shared" | "session" }

/** The sections with the asks note once, when the ask tools are there. */
export function withAsksNote<S extends Section>(
  sections: readonly S[],
  applies: boolean,
): (S | Section)[] {
  const rest = sections.filter((s) => s.id !== ASKS_NOTE_ID)
  return applies ? [...rest, { id: ASKS_NOTE_ID, text: ASKS_NOTE, scope: "session" }] : rest
}

const options = {
  type: "array",
  maxItems: 9,
  description:
    "The likely answers, the one you would pick first. Each {id, label, url?}; get_ask returns the id as choice. With url (sms:, tel:, mailto: or https:), pressing the option opens that link and answers with it: a tap-to-send text, a call, a mail, a page.",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      label: { type: "string" },
      url: {
        type: "string",
        description: "Optional link the option opens, e.g. sms:+15551234567&body=On%20my%20way.",
      },
    },
    required: ["label"],
  },
}

export const ASK_USER = {
  name: "ask_user",
  description:
    "Ask the person who runs throne something that needs their judgement. It appears in their throne Inbox and on Now (and pushes to their phone unless quiet), with your title and a link to you. Returns ask_id at once: go on with other work. When they answer or dismiss it, throne types one line into your terminal (`[throne inbox] <ask_id> answered <choice> <text>`), so there is nothing to arm or poll; `delivery` in the result says so, or `pull` when you must wait with wait_command instead.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "One clear question, as they read it." },
      why: {
        type: "string",
        description: "Optional context: why it needs them, what each option means, links.",
      },
      options,
      allow_other: {
        type: "boolean",
        description: "Whether they may answer in their own words (default true).",
      },
      blocking: {
        type: "boolean",
        description: "True only when you cannot go on at all without the answer: it sorts first.",
      },
      task: { type: "string", description: "Plan task id waiting on this answer." },
      dedupe_key: {
        type: "string",
        description: "While an ask of yours with this key is open, asking again returns it.",
      },
      expires_in_minutes: { type: "number", description: "It expires unanswered after this long." },
      quiet: { type: "boolean", description: "No push notification for it." },
    },
    required: ["question"],
  },
}

export const GET_ASK = {
  name: "get_ask",
  description:
    "One of your asks: state (open, answered, dismissed, expired, withdrawn), choice (the option's id), text (its label, or their own words) and answered_at.",
  inputSchema: {
    type: "object",
    properties: { ask_id: { type: "string" } },
    required: ["ask_id"],
  },
}

export const WITHDRAW_ASK = {
  name: "withdraw_ask",
  description: "Take back one of your asks: it leaves their Inbox.",
  inputSchema: {
    type: "object",
    properties: { ask_id: { type: "string" } },
    required: ["ask_id"],
  },
}

export const LIST_MY_ASKS = {
  name: "list_my_asks",
  description:
    "Your asks, newest first; state (open, answered, dismissed, expired, withdrawn) keeps those in it.",
  inputSchema: {
    type: "object",
    properties: { state: { type: "string" } },
  },
}

/**
 * What an agent does after ask_user, from throne's answer: nothing when throne
 * types the line into its terminal (`delivery: push`); else, and for a throne
 * that does not say, the Monitor on its wait command.
 */
export function askNext(filed: { delivery?: unknown; wait_command?: unknown }): string {
  return filed?.delivery === "push"
    ? "Go on with other work. When they answer or dismiss it, throne types one line into your terminal: `[throne inbox] <ask_id> answered <choice> <text>`. No Monitor is needed."
    : `Arm the Monitor tool on: ${String(filed?.wait_command ?? "")}\nIt prints one line when they answer or dismiss, then exits. Go on with other work meanwhile.`
}

export const ASK_TOOLS = [ASK_USER, GET_ASK, WITHDRAW_ASK, LIST_MY_ASKS] as const

/** An id that is safe in a URL path, or null. */
export const askId = (raw: unknown): string | null =>
  typeof raw === "string" && /^aask_[A-Za-z0-9_-]{1,40}$/.test(raw) ? raw : null

// ---- AskUserQuestion

export interface DialogQuestion {
  readonly question: string
  readonly header?: string
  readonly options?: ReadonlyArray<{ readonly label: string; readonly description?: string }>
  readonly multiSelect?: boolean
  readonly kind?: string
}

/**
 * The asks a dialog's questions become, or null when it stays in the terminal
 * alone. Several share `key` as their group, so throne shows them as one card
 * and sends every answer at once: never a part of them.
 */
export function dialogAsks(
  questions: unknown,
  key: string,
): ReadonlyArray<Record<string, unknown>> | null {
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > 4) return null
  const all = questions as ReadonlyArray<DialogQuestion>
  if (
    all.some(
      (q) => typeof q?.question !== "string" || q.multiSelect === true || q.kind === "number",
    )
  ) {
    return null
  }
  return all.map((q, index) => {
    const listed = (q.options ?? []).filter((one) => typeof one?.label === "string")
    const described = listed
      .filter((one) => one.description)
      .map((one) => `${one.label}: ${one.description}`)
    return {
      question: q.question,
      ...(described.length > 0 ? { why: described.join("\n") } : {}),
      options: listed.map((one, at) => ({ id: `o${at + 1}`, label: one.label })),
      allow_other: true,
      ...(all.length > 1 ? { group: { key, index, size: all.length } } : {}),
    }
  })
}

// ---- ExitPlanMode

/** How much of a plan an ask carries: throne keeps 8000 characters of its why. */
const PLAN_CHARS = 7600

/**
 * The plan dialog's first option as the screen shows it, its wrapped lines
 * joined ("Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this
 * session"), or null when the screen shows no plan dialog. Approving from throne
 * presses this option, so the ask names it: which it is depends on the session.
 */
export function planFirstOption(screen: string): string | null {
  const lines = screen.split("\n")
  const asked = lines.findLastIndex((line) => /Would you like to proceed\?/.test(line))
  if (asked < 0) return null
  const at = lines.findIndex((line, index) => index > asked && /^\s*❯?\s*1\.\s+\S/.test(line))
  if (at < 0) return null
  const parts = [(lines[at] ?? "").replace(/^\s*❯?\s*1\.\s+/, "").trim()]
  for (const line of lines.slice(at + 1)) {
    if (/^\s*❯?\s*\d\.\s/.test(line) || line.trim() === "") break
    parts.push(line.trim())
  }
  const label = parts.join(" ").replace(/\s+/g, " ").trim()
  return label === "" ? null : label.slice(0, 200)
}

/**
 * The ask a plan's approval becomes. With `approve`, the dialog's first option
 * as the screen shows it, throne can press it (one of its terminals on this
 * machine), so the ask offers it under its own words; without, throne takes only
 * the person's changes and approval stays in the terminal. The person's own
 * words are the dialog's "Tell Claude what to change".
 */
export function planAsk(plan: string, approve: string | null): Record<string, unknown> {
  const text = plan.trim()
  const shown = text.length > PLAN_CHARS ? `${text.slice(0, PLAN_CHARS)}\n…` : text
  const how = approve
    ? "Pick the dialog's first option, or say what to change and Claude plans again."
    : "Say what to change and Claude plans again; approve it in the terminal."
  return {
    question: "Approve Claude's plan?",
    why: shown ? `${shown}\n\n${how}` : how,
    options: approve ? [{ id: "approve", label: approve }] : [],
    allow_other: true,
  }
}

/** What the model reads when the person sent its plan back from throne: still planning. */
export const planFeedback = (words: string): string =>
  `The user doesn't want to proceed with this plan yet. They answered from throne: ${words.trim()}\n` +
  "Plan mode is still on: revise the plan with that in mind, then call ExitPlanMode again."

/** What AskUserQuestion answers when the person answered every question in throne. */
export function dialogResult(
  questions: ReadonlyArray<DialogQuestion>,
  answers: ReadonlyArray<string>,
): { questions: ReadonlyArray<DialogQuestion>; answers: Record<string, string> } {
  const out: Record<string, string> = {}
  questions.forEach((q, index) => {
    out[q.question] = answers[index] ?? ""
  })
  return { questions, answers: out }
}

/** The answer text of a settled ask's status, or null when it was not answered. */
export const answerText = (status: { state?: unknown; text?: unknown }): string | null =>
  status.state === "answered" && typeof status.text === "string" ? status.text : null

// ---- permission prompts

/** What a call would do, on one line: its command, file, address or pattern. */
function callLine(input: unknown): string {
  const fields = (input ?? {}) as Record<string, unknown>
  const what =
    typeof fields.command === "string"
      ? fields.command
      : typeof fields.file_path === "string"
        ? fields.file_path
        : typeof fields.url === "string"
          ? fields.url
          : typeof fields.pattern === "string"
            ? fields.pattern
            : ""
  const line = what.replace(/\s+/g, " ").trim()
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}

/** A permission prompt as the person reads it in the Inbox: the tool and what it would do. */
export function permissionQuestion(tool: string, input: unknown): string {
  const line = callLine(input)
  return `Allow ${tool}${line ? `: ${line}` : ""}?`
}

// ---- calls auto mode blocked

/** The call an ask filed for a block is about, as the agent is told it once answered. */
export function blockedCall(tool: string, input: unknown): string {
  // A sign-in's callback is a credential, and this is kept in an ask.
  const line = tool.endsWith("complete_gateway_server") ? "" : callLine(input)
  return line ? `${tool}: ${line}` : tool
}

/** A short stable key for one call, so retrying the same blocked call files one ask. */
function callKey(tool: string, input: unknown): string {
  let text = tool
  try {
    text += JSON.stringify(input ?? null)
  } catch {}
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0
  return hash.toString(36)
}

/**
 * The classifier's reason, short: its category (`[Irreversible Local
 * Destruction]`), or "" for Claude Code's own wording when the classifier gave
 * none ("…judged this action dangerous (it gave no explanation)").
 */
export function blockedReason(reason: string): string {
  const said = reason.trim()
  const category = /^\[([^\]]+)\]/.exec(said)?.[1]?.trim()
  if (category) return category
  if (/no explanation|no reason/i.test(said) || said.length > 80) return ""
  return said.replace(/\.$/, "")
}

/** The ask filed when auto mode blocks a call (register.ts, onDenied). */
export function blockedAsk(tool: string, input: unknown, reason: string) {
  const why = blockedReason(reason)
  return {
    question: `Auto mode blocked ${blockedCall(tool, input)}. Allow it?`,
    why: `Auto mode's classifier refused this call${why ? `: ${why}` : ""}. Allow it, and the agent runs it again on your say-so. Leave it blocked, and the agent goes on without it.`,
    options: [
      { id: "allow", label: "Allow it" },
      { id: "leave", label: "Leave it blocked" },
    ],
    dedupe_key: `blocked:${callKey(tool, input)}`,
  }
}

/** What the agent reads beside the inbox line that answers a block's ask. */
export function blockedAnswer(call: string, choice: string): string {
  return choice === "allow"
    ? `The person answered the ask throne filed when auto mode blocked this call, and allows it: ${call}. Run that call again as it was.`
    : `That ask was the one throne filed when auto mode blocked this call: ${call}. The person did not allow it: go on without it.`
}

/** The ask id and choice of each `[throne inbox]` line in a prompt. */
export function inboxAnswers(text: string): Array<{ id: string; choice: string }> {
  return [
    ...text.matchAll(
      new RegExp(
        `${INBOX_MARK.source} (aask_[A-Za-z0-9_-]+) (answered (\\S+)|dismissed|expired)`,
        "g",
      ),
    ),
  ].map((m) => ({ id: m[1]!, choice: m[3] ?? m[2]! }))
}
