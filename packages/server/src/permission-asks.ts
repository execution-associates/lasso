// Every permission prompt an agent in one of throne's terminals shows is an ask
// in the Inbox, filed here from herdr-core's status, so it reaches the person
// whichever harness the agent runs, on whichever machine, with or without the
// mod, and also when the prompt came up while throne was down.
//
// - Filed once the dialog has been read off its screen (fleet.describe), so the
//   ask says what would be allowed. One ask a dialog: its key is the status's
//   time and the dialog's words (their spaces left out, so a screen that wraps
//   them another way is the same dialog), and a dialog filed for is never filed
//   again, however its ask was settled. The same words under a status a few
//   seconds apart are the same dialog: herdr-core's time for a status can move
//   by milliseconds across a restart.
// - Answered in throne, its keys are pressed in the terminal (Yes once, or No),
//   only while that very dialog is still on screen, by the process that holds
//   the runner lease, once: a press is recorded as the ask's delivery, and a
//   press that cannot be made is recorded as the answer's failure.
// - Answered in the terminal (it is no longer blocked on that dialog), the ask
//   is withdrawn. A terminal still blocked on a dialog not yet read again
//   (throne just started) keeps its ask.
// - A plan's approval ("Would you like to proceed?") is the mod's own ask
//   (register.ts, ExitPlanMode), and the folder trust dialog throne answers or
//   shows as it is: neither is filed here.
// - The Inbox's rule for whose dialogs it shows holds: a bot's permissions are
//   its chat's, and a split or a background command is its parent's.
import { createHash } from "node:crypto"
import {
  isBot,
  isOmpAgent,
  parentOf,
  permissionCall,
  trustMessage,
  workingFor,
  type PermissionDialog,
  type Terminal,
} from "@throne/protocol"
import type { AgentAsks, AgentAskView } from "./agent-asks.ts"
import { answerPermission, permissionDialog, type DialogDeps } from "./dialogs.ts"
import { pageOf, titleOf } from "./push.ts"

export const PERMISSION_KEY = "permission:"

/** How long a settled ask's key is remembered: a dialog that long up is filed for once. */
const REMEMBER_MS = 24 * 60 * 60_000

/** The ask's options, by id: an answer whose label is still the option's has not been pressed or failed. */
const OPTIONS = { allow: "Yes, allow once", deny: "No" } as const

type Keyed = Awaited<ReturnType<AgentAsks["keyed"]>>[number]

export interface PermissionAsksDeps {
  readonly asks: Pick<
    AgentAsks,
    "create" | "keyed" | "withdraw" | "reportFailure" | "delivered" | "hasOmpReview"
  >
  readonly ompPlan?: (address: string) => Promise<string | undefined>
  /** The fleet now, or undefined while herdr-core is not connected. */
  readonly terminals: () => ReadonlyArray<Terminal> | undefined
  /** herdr-core's terminal calls: terminal.keys and terminal.read. */
  readonly call: <T>(method: string, params: Record<string, unknown>) => Promise<T>
  /** Whether this process is the one that acts (the runner lease's holder). */
  readonly active?: () => boolean
  /** A new ask was filed: push it through the Inbox's gate. */
  readonly filed?: (ask: AgentAskView) => void
  readonly sleep?: (ms: number) => Promise<void>
  readonly log?: (line: string) => void
}

/**
 * Whether the Inbox asks for this terminal's permission prompt, and what it
 * shows: the dialog, "unread" while it is not read off its screen yet, or
 * undefined when it shows no such prompt.
 */
function promptState(terminal: Terminal): PermissionDialog | "unread" | undefined {
  const status = terminal.status
  if (!terminal.live || isBot(terminal)) return undefined
  if (parentOf(terminal) !== undefined && !workingFor(terminal)) return undefined
  if (status?.state !== "blocked" || status.kind !== "permission") return undefined
  if (status.msg === trustMessage) return undefined
  if (!status.permission) return "unread"
  // A permission's question; a plan's is "Would you like to proceed?".
  if (!/^Do you want\b/.test(status.permission.question)) return undefined
  return status.permission
}

/** The dialog a terminal is blocked on that is filed for, or undefined. */
export function promptOf(terminal: Terminal): PermissionDialog | undefined {
  const state = promptState(terminal)
  return state === "unread" ? undefined : state
}

/**
 * A dialog's text, its spaces left out already, without the sentence Claude
 * Code adds to one nobody answers: "⚠ Claude Code will automatically block this
 * request in 1:43, to avoid holding up an unattended session". It counts down,
 * so kept in it would make each second another dialog, and another ask.
 */
export const withoutCountdown = (squashed: string): string =>
  squashed.replace(
    /⚠?(ClaudeCodewill)?automaticallyblockthisrequestin[\d:hms]+(,toavoidholdingupanunattendedsession)?/gi,
    "",
  )

/** A dialog's words without their spaces: the same however the screen wraps them, and as its countdown runs. */
export const words = (dialog: PermissionDialog | undefined): string =>
  dialog
    ? withoutCountdown([dialog.title, dialog.body, dialog.question].join("|").replace(/\s+/g, ""))
    : ""

/** One dialog's key: when its status began, and what it shows. */
export function promptKey(terminal: Terminal, dialog: PermissionDialog): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([terminal.status?.msg ?? "", words(dialog)]))
    .digest("base64url")
    .slice(0, 16)
  return `${PERMISSION_KEY}${terminal.statusMs ?? 0}:${hash}`
}

/**
 * How far apart herdr-core may report one status's time: it was seen to give
 * the same status 2 ms apart before and after throne restarted.
 */
const SAME_STATUS_MS = 5000

/** A key's status time and words. */
const parts = (key: string): { since: number; hash: string } => {
  const [since = "", hash = ""] = key.slice(PERMISSION_KEY.length).split(":")
  return { since: Number(since), hash }
}

/** Whether the terminal's status is the one a key was made under. */
const sameStatus = (terminal: Terminal, key: string): boolean =>
  Math.abs((terminal.statusMs ?? 0) - parts(key).since) <= SAME_STATUS_MS

/** Whether two keys name one dialog: the same words, under one status. */
export const sameDialog = (a: string, b: string): boolean => {
  const one = parts(a)
  const other = parts(b)
  return one.hash === other.hash && Math.abs(one.since - other.since) <= SAME_STATUS_MS
}

/** The ask a permission dialog becomes. */
export function permissionAsk(terminal: Terminal, dialog: PermissionDialog, key: string) {
  const firstLine = dialog.body
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "")
  const what = permissionCall(terminal.status?.msg) ?? firstLine ?? dialog.title
  // A sign-in's callback is a credential: an ask is kept and pushed, so it names the tool alone.
  // Spaces are left out, as the screen may wrap the name.
  const secret = [terminal.status?.msg, dialog.body]
    .join("")
    .replace(/\s+/g, "")
    .includes("complete_gateway_server")
  const long = what.length > 300 ? `${what.slice(0, 300)}…` : what
  const shown = secret ? "complete_gateway_server" : long
  return {
    question: `Allow ${shown}?`,
    why: (secret ? [dialog.title, dialog.question] : [dialog.title, dialog.body, dialog.question])
      .filter((one) => one.trim() !== "")
      .join("\n\n"),
    options: [
      { id: "allow", label: OPTIONS.allow },
      { id: "deny", label: OPTIONS.deny },
    ],
    allow_other: false,
    source: "hook" as const,
    dedupe_key: key,
  }
}

/** An answer from throne still to press: allow or deny, its label not yet replaced by a failure. */
const toPress = (ask: Keyed): "allow" | "deny" | undefined => {
  if (ask.state !== "answered" || ask.delivered) return undefined
  const choice = ask.answer?.choice
  if (choice !== "allow" && choice !== "deny") return undefined
  return ask.answer?.label === OPTIONS[choice] ? choice : undefined
}

// A running omp may predate the review hook, or have opened its review
// while throne was restarting. Never guess approval keys from a TUI screen.
function planKey(terminal: Terminal): string | undefined {
  if (
    !isOmpAgent(terminal) ||
    !terminal.status?.msg?.startsWith("Review plan: ") ||
    promptState(terminal) === undefined
  )
    return
  const title = createHash("sha256").update(terminal.status.msg).digest("base64url").slice(0, 16)
  return `${PERMISSION_KEY}${terminal.statusMs ?? terminal.createdMs}:omp-plan-${title}`
}

export class PermissionAsks {
  private running = false
  /** The answers being pressed now, by ask id. */
  private readonly pressing = new Set<string>()

  constructor(private readonly deps: PermissionAsksDeps) {}

  /**
   * One pass: files an ask for each new prompt, withdraws those whose prompt
   * is gone, and presses each answer from throne not pressed yet.
   */
  async pass(): Promise<void> {
    if (this.running || this.deps.active?.() === false) return
    const terminals = this.deps.terminals()
    if (!terminals) return
    this.running = true
    try {
      await this.judge(terminals)
    } finally {
      this.running = false
    }
  }

  private async judge(terminals: ReadonlyArray<Terminal>): Promise<void> {
    const byAddress = new Map(terminals.map((one) => [one.address, one]))
    const known = await this.deps.asks.keyed(PERMISSION_KEY, REMEMBER_MS)
    for (const ask of known) {
      if (toPress(ask)) {
        await this.press(ask, byAddress.get(ask.terminal))
        continue
      }
      if (ask.state !== "open") continue
      const terminal = byAddress.get(ask.terminal)
      // A terminal out of the fleet is ask-orphans.ts's to judge: its machine may be out of reach.
      if (!terminal) continue
      const state = promptState(terminal)
      if (parts(ask.key).hash.startsWith("omp-plan-")) {
        const key = planKey(terminal)
        if (key && sameDialog(key, ask.key) && !(await this.mirrored(terminal))) continue
      } else if (state === "unread" && sameStatus(terminal, ask.key)) continue
      if (
        state !== undefined &&
        state !== "unread" &&
        sameDialog(promptKey(terminal, state), ask.key)
      ) {
        continue
      }
      // The prompt was answered in the terminal, or another came up in its place.
      await this.deps.asks
        .withdraw({ address: ask.terminal, title: "" }, ask.id, "answered_in_terminal")
        .catch(() => undefined)
    }
    for (const terminal of terminals) {
      const plan = planKey(terminal)
      const dialog = promptOf(terminal)
      const key = plan ?? (dialog && promptKey(terminal, dialog))
      if (!key) continue
      if (known.some((one) => one.terminal === terminal.address && sameDialog(one.key, key))) {
        continue
      }
      try {
        const input = plan
          ? await this.planAsk(terminal, key)
          : permissionAsk(terminal, dialog!, key)
        if (!input) continue
        const made = await this.deps.asks.create(
          { address: terminal.address, title: titleOf(terminal), page: pageOf(terminal) },
          input,
        )
        if (made.created) this.deps.filed?.(made.ask)
      } catch (error) {
        this.deps.log?.(`permission asks: ${terminal.address}: ${String(error)}`)
      }
    }
  }

  private mirrored(terminal: Terminal) {
    return this.deps.asks.hasOmpReview(terminal.address, terminal.statusMs ?? terminal.createdMs)
  }

  private async planAsk(terminal: Terminal, key: string) {
    // Give the extension's POST first refusal. A late native ask replaces this one.
    if (Date.now() - (terminal.statusMs ?? 0) < SAME_STATUS_MS || (await this.mirrored(terminal)))
      return
    const why = await this.deps.ompPlan?.(terminal.address).catch(() => undefined)
    const current = this.deps.terminals()?.find((one) => one.address === terminal.address)
    if (!current || planKey(current) !== key || (await this.mirrored(terminal))) return
    return {
      question: "Approve omp's plan?",
      why: why || terminal.status?.msg || undefined,
      blocking: true,
      source: "hook" as const,
      terminal_only: true,
      allow_other: false,
      dedupe_key: key,
    }
  }

  /** An ask changed: one of these answered in throne is pressed at once, not at the next pass. */
  async settled(ask: AgentAskView): Promise<void> {
    if (ask.state !== "answered" || ask.agent.source !== "hook") return
    if (this.deps.active?.() === false) return
    const row = (await this.deps.asks.keyed(PERMISSION_KEY, REMEMBER_MS)).find(
      (one) => one.id === ask.id,
    )
    if (!row || !toPress(row)) return
    await this.press(
      row,
      this.deps.terminals()?.find((one) => one.address === row.terminal),
    )
  }

  /**
   * Presses an answer, once, while the terminal shows the very dialog it was
   * filed for. Waits while that dialog is not read off the screen again yet.
   */
  private async press(seen: Keyed, terminal: Terminal | undefined): Promise<void> {
    if (!toPress(seen) || this.pressing.has(seen.id)) return
    const state = terminal ? promptState(terminal) : undefined
    if (terminal && state === "unread" && sameStatus(terminal, seen.key)) return
    this.pressing.add(seen.id)
    try {
      // Read again under the guard: a press that just ended may have delivered it.
      const ask = (await this.deps.asks.keyed(PERMISSION_KEY, REMEMBER_MS)).find(
        (one) => one.id === seen.id,
      )
      const choice = ask ? toPress(ask) : undefined
      if (!ask || !choice) return
      const failed = async (reason: string) => {
        this.deps.log?.(`permission asks: ${ask.id}: ${reason}`)
        // The answer's label becomes the reason: it is never pressed after.
        await this.deps.asks.reportFailure(ask.id, reason).catch(() => undefined)
      }
      if (
        !terminal ||
        !state ||
        state === "unread" ||
        !sameDialog(promptKey(terminal, state), ask.key)
      ) {
        return await failed("the dialog was no longer on screen: nothing was pressed")
      }
      const keys = this.keysOf(terminal.address)
      if (words(permissionDialog(await keys.screen())) !== words(state)) {
        return await failed("the dialog changed before it was answered: nothing was pressed")
      }
      try {
        await answerPermission(keys, choice === "allow")
      } catch (error) {
        return await failed(`throne could not press it: ${String(error)}`)
      }
      // Pressed: its delivery, so no pass presses it again.
      await this.deps.asks.delivered(ask.id, "self").catch(() => undefined)
    } finally {
      this.pressing.delete(seen.id)
    }
  }

  private keysOf(address: string): DialogDeps {
    const { call } = this.deps
    return {
      keys: async (key) => {
        await call("terminal.keys", { terminal: address, keys: [key] })
      },
      paste: async (text) => {
        await call("terminal.send", { terminal: address, text, force: true })
      },
      screen: async () =>
        (await call<{ text?: string }>("terminal.read", { terminal: address })).text ?? "",
      ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
    }
  }
}
