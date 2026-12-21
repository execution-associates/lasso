// A bot's tool-use approvals, from herdr-core's status: when the bot's own
// terminal is blocked on a permission dialog, its owner (the bot's one owner
// in Chat, and only them) gets an ask in their Inbox, while the bot's
// permission relay is on (chat_bots.permission_relay). Their verdict comes
// back to the bot as a `permission` event, and lasso presses its key in the
// terminal (dialogs.ts `answerPermission`), only while that very dialog is
// still on screen. A dialog answered in the terminal, or gone, expires its
// ask (store.expirePermissionAsks), as does any approval still open once the
// bot is no longer blocked. Agents' dialogs are permission-asks.ts's: a bot's
// are its chat's.
import { createHash } from "node:crypto"
import type { Store } from "@lasso/chat-server"
import {
  isBot,
  permissionCall,
  trustMessage,
  type PermissionDialog,
  type Terminal,
} from "@lasso/protocol"
import { botLabel } from "./bots.ts"
import { answerPermission, permissionDialog, type DialogDeps } from "./dialogs.ts"
import { promptKey } from "./permission-asks.ts"

/** How long a filed dialog's key is remembered, so a dialog is filed for once. */
const REMEMBER_MS = 24 * 60 * 60_000

/** Chat's id for a dialog: five letters a-z without `l`, from its key. */
export function requestIdOf(key: string): string {
  const letters = "abcdefghijkmnopqrstuvwxyz"
  const digest = createHash("sha256").update(key).digest()
  let out = ""
  for (let i = 0; i < 5; i += 1) out += letters[digest[i]! % letters.length]
  return out
}

/** The permission dialog a bot's terminal is blocked on and that is read off its screen, if any. */
export function botPrompt(terminal: Terminal): PermissionDialog | undefined {
  if (!terminal.live || !isBot(terminal)) return undefined
  const status = terminal.status
  if (status?.state !== "blocked" || status.kind !== "permission") return undefined
  if (status.msg === trustMessage || !status.permission) return undefined
  if (!/^Do you want\b/.test(status.permission.question)) return undefined
  return status.permission
}

export interface BotPermissionsDeps {
  readonly store: Pick<Store, "permissionRequest" | "expirePermissionAsks" | "db">
  /** The fleet now, or undefined while herdr-core is not connected. */
  readonly terminals: () => ReadonlyArray<Terminal> | undefined
  readonly call: <T>(method: string, params: Record<string, unknown>) => Promise<T>
  /** Whether this process is the one that acts (the runner lease's holder). */
  readonly active?: () => boolean
  readonly sleep?: (ms: number) => Promise<void>
  readonly log?: (line: string) => void
  readonly now?: () => number
}

export class BotPermissions {
  private running = false
  /** Dialogs filed for, by key, and when. */
  private readonly filed = new Map<string, number>()

  constructor(private readonly deps: BotPermissionsDeps) {}

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  private async botId(name: string): Promise<string | undefined> {
    return (
      await this.deps.store.db.get<{ id: string }>("SELECT id FROM chat_bots WHERE name = ?", name)
    )?.id
  }

  /** One pass over the bots' terminals: files new dialogs, expires those gone. */
  async pass(): Promise<void> {
    if (this.running || this.deps.active?.() === false) return
    const terminals = this.deps.terminals()
    if (!terminals) return
    this.running = true
    try {
      for (const [key, at] of this.filed) if (this.now() - at > REMEMBER_MS) this.filed.delete(key)
      // The newest terminal of each bot is the bot.
      const byBot = new Map<string, Terminal>()
      for (const one of terminals) {
        const name = one.labels[botLabel]
        if (!one.live || !isBot(one) || !name) continue
        const seen = byBot.get(name)
        if (!seen || seen.createdMs < one.createdMs) byBot.set(name, one)
      }
      for (const [name, terminal] of byBot) {
        await this.judge(name, terminal).catch((error: unknown) =>
          this.deps.log?.(`bot permissions: ${name}: ${String(error)}`),
        )
      }
    } finally {
      this.running = false
    }
  }

  private async judge(name: string, terminal: Terminal): Promise<void> {
    const id = await this.botId(name)
    if (!id) return
    const dialog = botPrompt(terminal)
    const current = dialog ? requestIdOf(promptKey(terminal, dialog)) : undefined
    const open = await this.deps.store.db.all<{ permission_request_id: string }>(
      "SELECT permission_request_id FROM chat_asks WHERE bot_id = ? AND category = 'permission' AND state = 'open'",
      id,
    )
    // The dialog an open ask was filed for is gone (answered in the terminal, or another came up).
    if (open.some((one) => one.permission_request_id !== current)) {
      await this.deps.store.expirePermissionAsks(id)
    }
    if (!dialog || !current) return
    const key = `${name}:${promptKey(terminal, dialog)}`
    if (this.filed.has(key)) return
    this.filed.set(key, this.now())
    const what = permissionCall(terminal.status?.msg) ?? dialog.title
    try {
      await this.deps.store.permissionRequest(id, {
        request_id: current,
        tool_name: what.slice(0, 200),
        description: [dialog.title, dialog.question].filter((one) => one.trim()).join("\n"),
        input_preview: dialog.body,
      })
    } catch (error) {
      // Its relay is off, or it has no single owner: the dialog is answered in its terminal.
      const code = (error as { code?: unknown })?.code
      if (code !== "permission_relay_off" && code !== "no_single_owner") throw error
    }
  }

  /** The owner's verdict: pressed only while the dialog it was filed for is still on screen. */
  async answer(name: string, requestId: string, behavior: "allow" | "deny"): Promise<void> {
    const terminal = (this.deps.terminals() ?? [])
      .filter((one) => one.live && isBot(one) && one.labels[botLabel] === name)
      .toSorted((a, b) => b.createdMs - a.createdMs)[0]
    const dialog = terminal ? botPrompt(terminal) : undefined
    if (!terminal || !dialog || requestIdOf(promptKey(terminal, dialog)) !== requestId) {
      throw new Error("the dialog was no longer on screen: nothing was pressed")
    }
    const keys = this.keysOf(terminal.address)
    const shown = permissionDialog(await keys.screen())
    if (!shown || shown.title !== dialog.title || shown.question !== dialog.question) {
      throw new Error("the dialog changed before it was answered: nothing was pressed")
    }
    await answerPermission(keys, behavior === "allow")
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
