// A bot's tool-use approvals, from herdr-core's status: when the bot's own
// terminal is blocked on a permission dialog, its owner (the bot's one owner
// in Chat, and only them) gets an ask in their Inbox, while the bot's
// permission relay is on (chat_bots.permission_relay). Their verdict comes
// back to the bot as a `permission` event, and throne presses its key in the
// terminal (dialogs.ts `answerPermission`), only while that very dialog is
// still on screen. A dialog answered in the terminal, or gone, expires its
// ask (store.expirePermissionAsks), as does any approval still open once the
// bot is no longer blocked. Agents' dialogs are permission-asks.ts's: a bot's
// are its chat's.
import { createHash } from "node:crypto"
import type { Store } from "@throne/chat-server"
import {
  isBot,
  permissionCall,
  trustMessage,
  type PermissionDialog,
  type Terminal,
} from "@throne/protocol"
import { hearsLines } from "./bot-place.ts"
import { botLabel } from "./bots.ts"
import { answerPermission, permissionDialog, type DialogDeps } from "./dialogs.ts"
import { promptKey, sameDialog, withoutCountdown, words } from "./permission-asks.ts"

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
}

/** A dialog a bot shows: its key, the id Chat knows it by, and whether it is filed. */
interface Shown {
  readonly key: string
  readonly id: string
  filed: boolean
}

/** Text without spaces, a countdown, or what Chat takes out of an ask's (controls, formats). */
const squash = (text: string): string => withoutCountdown(text.replace(/[\s\p{Cc}\p{Cf}]/gu, ""))

/** Whether a bot's terminal is on a permission dialog, read off its screen yet or not. */
const onDialog = (terminal: Terminal): boolean =>
  terminal.status?.state === "blocked" && terminal.status.kind === "permission"

export class BotPermissions {
  private running = false
  /** The dialog each bot shows, while it shows it. */
  private readonly shown = new Map<string, Shown>()
  /** Bots whose dialog was looked for in Chat since throne started. */
  private readonly looked = new Set<string>()

  constructor(private readonly deps: BotPermissionsDeps) {}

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
      // The newest terminal of each bot is the bot.
      const byBot = new Map<string, Terminal>()
      for (const one of terminals) {
        const name = one.labels[botLabel]
        // A session that hears no typed lines relays its approvals itself.
        if (!one.live || !isBot(one) || !name || !hearsLines(one)) continue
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
    // Blocked, and its dialog not read again yet (herdr-core just reached): as it was.
    if (!dialog && onDialog(terminal) && !terminal.status?.permission) return
    const current = dialog ? await this.identify(name, id, terminal, dialog) : undefined
    if (!current) this.shown.delete(name)
    const open = await this.deps.store.db.all<{ permission_request_id: string }>(
      "SELECT permission_request_id FROM chat_asks WHERE bot_id = ? AND category = 'permission' AND state = 'open'",
      id,
    )
    // The dialog an open ask was filed for is gone (answered in the terminal, or another came up).
    if (open.some((one) => one.permission_request_id !== current?.id)) {
      await this.deps.store.expirePermissionAsks(id)
    }
    if (!dialog || !current || current.filed) return
    const what = permissionCall(terminal.status?.msg) ?? dialog.title
    try {
      await this.deps.store.permissionRequest(id, {
        request_id: current.id,
        tool_name: what.slice(0, 200),
        description: [dialog.title, dialog.question].filter((one) => one.trim()).join("\n"),
        input_preview: dialog.body,
      })
      current.filed = true
    } catch (error) {
      // Its relay is off, or it has no single owner: the dialog is answered in its terminal.
      const code = (error as { code?: unknown })?.code
      if (code !== "permission_relay_off" && code !== "no_single_owner") throw error
    }
  }

  /**
   * The dialog on a bot's screen. It keeps one id while it is up, however far
   * herdr-core's time for its status drifts (permission-asks.ts), and across a
   * restart of throne, from the ask it was filed as.
   */
  private async identify(
    name: string,
    botId: string,
    terminal: Terminal,
    dialog: PermissionDialog,
  ): Promise<Shown> {
    const key = promptKey(terminal, dialog)
    const known = this.shown.get(name)
    if (known && sameDialog(known.key, key)) return known
    const before = this.looked.has(name)
      ? undefined
      : await this.filedBefore(botId, terminal, dialog)
    this.looked.add(name)
    const shown: Shown = before ? { key, ...before } : { key, id: requestIdOf(key), filed: false }
    this.shown.set(name, shown)
    return shown
  }

  /** The ask filed for this very dialog by the throne before this one, if there is one. */
  private async filedBefore(
    botId: string,
    terminal: Terminal,
    dialog: PermissionDialog,
  ): Promise<{ id: string; filed: boolean } | undefined> {
    const row = await this.deps.store.db.get<{
      permission_request_id: string
      permission: string
      state: string
      created_at: string
    }>(
      "SELECT permission_request_id, permission, state, created_at FROM chat_asks WHERE bot_id = ? AND category = 'permission' ORDER BY created_at DESC LIMIT 1",
      botId,
    )
    if (!row || row.state === "expired") return undefined
    // Its status began before the ask was filed: not a later dialog of the same words.
    if ((terminal.statusMs ?? 0) > Date.parse(row.created_at) + 5000) return undefined
    const filed = JSON.parse(row.permission) as { input_preview: string }
    if (!squash(dialog.body).startsWith(squash(filed.input_preview))) return undefined
    return { id: row.permission_request_id, filed: true }
  }

  /** The owner's verdict: pressed only while the dialog it was filed for is still on screen. */
  async answer(name: string, requestId: string, behavior: "allow" | "deny"): Promise<void> {
    const terminal = (this.deps.terminals() ?? [])
      .filter((one) => one.live && isBot(one) && one.labels[botLabel] === name)
      .toSorted((a, b) => b.createdMs - a.createdMs)[0]
    const dialog = terminal ? botPrompt(terminal) : undefined
    const botId = await this.botId(name)
    const up =
      terminal && dialog && botId ? await this.identify(name, botId, terminal, dialog) : undefined
    if (!terminal || !dialog || up?.id !== requestId) {
      throw new Error("the dialog was no longer on screen: nothing was pressed")
    }
    const keys = this.keysOf(terminal.address)
    // The command too: one Bash dialog after another has the same title and question.
    if (words(permissionDialog(await keys.screen())) !== words(dialog)) {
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
