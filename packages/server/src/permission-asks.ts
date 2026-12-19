// Every permission prompt an agent in one of lasso's terminals shows is an ask
// in the Inbox, filed here from herdr-core's status, so it reaches the person
// whichever harness the agent runs, on whichever machine, with or without the
// mod, and also when the prompt came up while lasso was down.
//
// - Filed once the dialog has been read off its screen (fleet.describe), so the
//   ask says what would be allowed. One ask a dialog: its key is the status's
//   time and the dialog's words, and a key filed for is never filed again,
//   however its ask was settled.
// - Answered in lasso, its keys are pressed in the terminal (Yes once, or No),
//   only while that very dialog is still on screen.
// - Answered in the terminal (the dialog is gone or another took its place),
//   the ask is withdrawn.
// - A plan's approval ("Would you like to proceed?") is the mod's own ask
//   (register.ts, ExitPlanMode), and the folder trust dialog lasso answers or
//   shows as it is: neither is filed here.
// - The Inbox's rule for whose dialogs it shows holds: a bot's permissions are
//   its chat's, and a split or a background command is its parent's.
import { createHash } from "node:crypto"
import {
  isBot,
  parentOf,
  permissionCall,
  trustMessage,
  workingFor,
  type PermissionDialog,
  type Terminal,
} from "@lasso/protocol"
import type { AgentAsks, AgentAskView } from "./agent-asks.ts"
import { answerPermission, permissionDialog, type DialogDeps } from "./dialogs.ts"
import { pageOf, titleOf } from "./push.ts"

export const PERMISSION_KEY = "permission:"

/** How long a settled ask's key is remembered: a dialog that long up is filed for once. */
const REMEMBER_MS = 24 * 60 * 60_000

export interface PermissionAsksDeps {
  readonly asks: Pick<AgentAsks, "create" | "keyed" | "withdraw" | "reportFailure">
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

/** The dialog a terminal is blocked on that is filed for, or undefined. */
export function promptOf(terminal: Terminal): PermissionDialog | undefined {
  const status = terminal.status
  if (!terminal.live || isBot(terminal)) return undefined
  if (parentOf(terminal) !== undefined && !workingFor(terminal)) return undefined
  if (status?.state !== "blocked" || status.kind !== "permission") return undefined
  if (status.msg === trustMessage || !status.permission) return undefined
  // A permission's question; a plan's is "Would you like to proceed?".
  if (!/^Do you want\b/.test(status.permission.question)) return undefined
  return status.permission
}

/** One dialog's key: when its status began, and what it shows. */
export function promptKey(terminal: Terminal, dialog: PermissionDialog): string {
  const words = JSON.stringify([terminal.status?.msg ?? "", dialog])
  const hash = createHash("sha256").update(words).digest("base64url").slice(0, 16)
  return `${PERMISSION_KEY}${terminal.statusMs ?? 0}:${hash}`
}

/** The ask a permission dialog becomes. */
export function permissionAsk(terminal: Terminal, dialog: PermissionDialog, key: string) {
  const firstLine = dialog.body
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "")
  const what = permissionCall(terminal.status?.msg) ?? firstLine ?? dialog.title
  const shown = what.length > 300 ? `${what.slice(0, 300)}…` : what
  return {
    question: `Allow ${shown}?`,
    why: [dialog.title, dialog.body, dialog.question]
      .filter((one) => one.trim() !== "")
      .join("\n\n"),
    options: [
      { id: "allow", label: "Yes, allow once" },
      { id: "deny", label: "No" },
    ],
    allow_other: false,
    source: "hook" as const,
    dedupe_key: key,
  }
}

export class PermissionAsks {
  private running = false
  /** The asks filed this run, by id: the terminal and key each was filed for. */
  private readonly mine = new Map<string, { terminal: string; key: string }>()

  constructor(private readonly deps: PermissionAsksDeps) {}

  /** One pass: files an ask for each new prompt and withdraws those whose prompt is gone. */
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
    const up = new Map<string, { terminal: Terminal; dialog: PermissionDialog; key: string }>()
    for (const terminal of terminals) {
      const dialog = promptOf(terminal)
      if (dialog) up.set(terminal.address, { terminal, dialog, key: promptKey(terminal, dialog) })
    }
    const present = new Set(terminals.map((one) => one.address))
    const known = await this.deps.asks.keyed(PERMISSION_KEY, REMEMBER_MS)
    for (const ask of known) {
      if (!ask.open || up.get(ask.terminal)?.key === ask.key) continue
      // A terminal out of the fleet is ask-orphans.ts's to judge: its machine may be out of reach.
      if (!present.has(ask.terminal)) continue
      // The prompt was answered in the terminal, or another came up in its place.
      await this.deps.asks
        .withdraw({ address: ask.terminal, title: "" }, ask.id, "answered_in_terminal")
        .catch(() => undefined)
      this.mine.delete(ask.id)
    }
    const filed = new Set(known.map((one) => one.key))
    for (const { terminal, dialog, key } of up.values()) {
      if (filed.has(key)) continue
      try {
        const made = await this.deps.asks.create(
          { address: terminal.address, title: titleOf(terminal), page: pageOf(terminal) },
          permissionAsk(terminal, dialog, key),
        )
        this.mine.set(made.ask.id, { terminal: terminal.address, key })
        if (made.created) this.deps.filed?.(made.ask)
      } catch (error) {
        this.deps.log?.(`permission asks: ${terminal.address}: ${String(error)}`)
      }
    }
    if (this.mine.size > 500) this.mine.clear()
  }

  /**
   * An ask changed: one of these answered in lasso presses its answer in the
   * terminal, only while the terminal still shows the very dialog it was filed
   * for. Whether it pressed.
   */
  async settled(ask: AgentAskView): Promise<boolean> {
    if (ask.state !== "answered" || ask.agent.source !== "hook") return false
    const choice = ask.answer?.choice
    if (choice !== "allow" && choice !== "deny") return false
    if (this.deps.active?.() === false) return false
    const found = await this.filedFor(ask)
    if (!found) return false
    const failed = async (reason: string) => {
      this.deps.log?.(`permission asks: ${ask.id}: ${reason}`)
      await this.deps.asks.reportFailure(ask.id, reason).catch(() => undefined)
      return false
    }
    const terminal = this.deps.terminals()?.find((one) => one.address === found.terminal)
    const dialog = terminal ? promptOf(terminal) : undefined
    if (!terminal || !dialog || promptKey(terminal, dialog) !== found.key) {
      return failed("the dialog was no longer on screen: nothing was pressed")
    }
    const keys = this.keysOf(terminal.address)
    if (JSON.stringify(permissionDialog(await keys.screen())) !== JSON.stringify(dialog)) {
      return failed("the dialog changed before it was answered: nothing was pressed")
    }
    try {
      await answerPermission(keys, choice === "allow")
      this.mine.delete(ask.id)
      return true
    } catch (error) {
      return failed(`lasso could not press it: ${String(error)}`)
    }
  }

  /** The terminal and key an answered ask was filed for, here or by an earlier run. */
  private async filedFor(ask: AgentAskView): Promise<{ terminal: string; key: string } | null> {
    const kept = this.mine.get(ask.id)
    if (kept) return kept
    const row = (await this.deps.asks.keyed(PERMISSION_KEY, REMEMBER_MS)).find(
      (one) => one.id === ask.id,
    )
    return row ? { terminal: row.terminal, key: row.key } : null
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
