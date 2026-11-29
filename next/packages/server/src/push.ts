// Web Push for the admin, on chat's one push system: each browser the admin
// turns notifications on in is a chat device of the admin's person with a
// push subscription, sent with chat's VAPID key. Each device chooses which
// kinds reach it. Bot asks come from chat's own notifier, which asks
// `accepts` per device; an agent's question, permission request or finished
// turn comes from herdr-core's status, which `AgentNotices` watches.
//
// A subscription's endpoint is a bearer capability to push to that device:
// it is never returned to a client and never logged.
import type { Fleet, Terminal } from "@lasso/protocol"
import { parseQuestion } from "@lasso/protocol"
import type { Chat } from "./chat.ts"

export const pushKinds = [
  "agent_question",
  "agent_permission",
  "bot_ask",
  "agent_done",
  "bot_down",
  "bot_recovered",
] as const
export type PushKind = (typeof pushKinds)[number]
export type Kinds = Record<PushKind, boolean>

/** A new device's choice: everything that needs the admin, not finished work. */
export const defaultKinds: Kinds = {
  agent_question: true,
  agent_permission: true,
  bot_ask: true,
  agent_done: false,
  // A bot down when it should be running, and back (alerts.ts).
  bot_down: true,
  bot_recovered: true,
}

export interface PushDevice {
  readonly id: string
  readonly name: string
  /** When it was added, in epoch milliseconds. */
  readonly added_at: number
  readonly kinds: Kinds
}

/** What lasso's service worker shows: a title, a body, and where a tap opens. */
export interface Notice {
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly url: string
}

export class PushError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

interface Sub {
  readonly device_id: string
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
}

const kindsKey = "lasso_push_kinds"

export class AdminPush {
  constructor(private readonly chat: Chat) {}

  private get db() {
    return this.chat.store.db
  }

  private allKinds(): Record<string, Partial<Kinds>> {
    try {
      return JSON.parse(this.chat.store.setting(kindsKey) ?? "{}") as Record<string, Partial<Kinds>>
    } catch {
      return {}
    }
  }

  private saveKinds(all: Record<string, Partial<Kinds>>): void {
    this.db
      .query(
        "INSERT INTO chat_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(kindsKey, JSON.stringify(all))
  }

  /** A device's kinds; undefined for a device that is not one of lasso's. */
  kindsOf(deviceId: string): Kinds | undefined {
    const chosen = this.allKinds()[deviceId]
    return chosen ? { ...defaultKinds, ...chosen } : undefined
  }

  /** The admin's devices with a push subscription, oldest first. */
  devices(): ReadonlyArray<PushDevice> {
    const person = this.chat.adminPersonId()
    const rows = this.db
      .query<{ id: string; label: string; created_at: string }, [string]>(
        `SELECT d.id, d.label, d.created_at FROM chat_devices d
         JOIN chat_push_subscriptions s ON s.device_id = d.id
         WHERE d.person_id = ? AND d.revoked_at IS NULL ORDER BY d.created_at`,
      )
      .all(person)
    return rows.map((row) => ({
      id: row.id,
      name: row.label,
      added_at: Date.parse(row.created_at) || 0,
      kinds: this.kindsOf(row.id) ?? { ...defaultKinds },
    }))
  }

  /** The key a browser subscribes with; made the first time it is asked for. */
  publicKey(): Promise<string> {
    return this.chat.notifier.webpush.publicKey()
  }

  /**
   * Adds a browser: a device of the admin's with its subscription. The same
   * browser subscribing again (its endpoint) is the device it already was.
   */
  add(input: {
    endpoint: string
    keys: { p256dh: string; auth: string }
    name?: string | undefined
  }): PushDevice {
    const person = this.chat.adminPersonId()
    const name =
      (input.name ?? "")
        .replace(/[<>"\\`\n\r\t]/g, "")
        .trim()
        .slice(0, 64) || "browser"
    const same = this.db
      .query<{ id: string }, [string, string]>(
        `SELECT d.id FROM chat_push_subscriptions s JOIN chat_devices d ON d.id = s.device_id
         WHERE s.endpoint = ? AND d.person_id = ? AND d.revoked_at IS NULL`,
      )
      .get(input.endpoint, person)
    const id = same?.id ?? this.chat.store.addDevice(person, name).id
    try {
      this.chat.notifier.subscribe({ personId: person, deviceId: id }, input)
    } catch (error) {
      if (!same) this.chat.store.revokeDevice(id)
      throw new PushError(error instanceof Error ? error.message : "not a push subscription")
    }
    if (same) this.db.query("UPDATE chat_devices SET label = ? WHERE id = ?").run(name, id)
    const all = this.allKinds()
    all[id] ??= { ...defaultKinds }
    this.saveKinds(all)
    return this.device(id)
  }

  private device(id: string): PushDevice {
    const found = this.devices().find((one) => one.id === id)
    if (!found) throw new PushError("no such device", 404)
    return found
  }

  /** Replaces a device's kinds whole; a kind left out is off. */
  setKinds(id: string, kinds: Record<string, boolean>): PushDevice {
    this.device(id)
    for (const key of Object.keys(kinds)) {
      if (!(pushKinds as ReadonlyArray<string>).includes(key)) throw new PushError(`no kind ${key}`)
    }
    const all = this.allKinds()
    all[id] = Object.fromEntries(pushKinds.map((kind) => [kind, kinds[kind] === true])) as Kinds
    this.saveKinds(all)
    return this.device(id)
  }

  /** Forgets a device: its subscription and its kinds go. */
  remove(id: string): void {
    this.device(id)
    this.db.query("DELETE FROM chat_push_subscriptions WHERE device_id = ?").run(id)
    this.chat.store.revokeDevice(id)
    const all = this.allKinds()
    delete all[id]
    this.saveKinds(all)
  }

  /**
   * Whether chat's notifier sends this to a device: a device of lasso's
   * takes a bot's ask when it chose `bot_ask`, and nothing else chat sends
   * (replies have no kind here). Anyone else's device takes what chat sends.
   */
  accepts(deviceId: string, payload: { readonly type: string }): boolean {
    const kinds = this.kindsOf(deviceId)
    if (!kinds) return true
    return payload.type === "ask" && kinds.bot_ask
  }

  /** Sends a notice to every device that chose its kind; how many took it. */
  async send(kind: PushKind | "test", notice: Notice, only?: string): Promise<number> {
    const person = this.chat.adminPersonId()
    const subs = this.db
      .query<Sub, [string]>(
        `SELECT s.device_id, s.endpoint, s.p256dh, s.auth FROM chat_push_subscriptions s
         JOIN chat_devices d ON d.id = s.device_id WHERE d.person_id = ? AND d.revoked_at IS NULL`,
      )
      .all(person)
      .filter(
        (sub) => (only === undefined || sub.device_id === only) && this.kindsOf(sub.device_id),
      )
      .filter((sub) => kind === "test" || this.kindsOf(sub.device_id)?.[kind])
    let sent = 0
    for (const sub of subs) {
      const result = await this.chat.notifier.webpush.send(sub, JSON.stringify(notice), {
        ttl: kind === "agent_permission" ? 600 : 24 * 60 * 60,
        urgent: kind !== "agent_done" && kind !== "bot_recovered",
      })
      if (result === "sent") sent++
      // Only a push service saying the subscription is gone removes it.
      if (result === "gone") {
        this.db.query("DELETE FROM chat_push_subscriptions WHERE device_id = ?").run(sub.device_id)
      }
    }
    return sent
  }

  /** A test notification to one device. */
  test(id: string): Promise<number> {
    this.device(id)
    return this.send(
      "test",
      {
        title: "lasso",
        body: "Notifications reach this device.",
        tag: "lasso-test",
        url: "/settings/notifications",
      },
      id,
    )
  }
}

/** The agent's page, as the UI routes it. */
const pageOf = (terminal: Terminal): string =>
  `/agent/${encodeURIComponent(terminal.name ?? terminal.address.replaceAll("/", "~"))}`

const titleOf = (terminal: Terminal): string =>
  terminal.title !== "" ? terminal.title : (terminal.name ?? terminal.program ?? terminal.address)

/** What a terminal's status is worth a notification as, if anything. */
export function noticeOf(terminal: Terminal): { kind: PushKind; notice: Notice } | undefined {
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
    // Lasso answers the trust dialog itself in worktrees it made.
    if (status.msg === "trust this folder" && terminal.labels["lasso.checkout"] === terminal.cwd) {
      return undefined
    }
    const what = (status.msg ?? "").replace(/^approve\s+/, "")
    return {
      kind: "agent_permission",
      notice: { title: `${title} wants to run`, body: what || "a tool", tag, url },
    }
  }
  // A bot finishes turns all day; only an agent's finished work is news.
  if (status.state === "done" && terminal.labels["lasso.kind"] !== "bot") {
    return {
      kind: "agent_done",
      notice: { title: `${title} finished`, body: status.msg ?? "Done", tag, url },
    }
  }
  return undefined
}

/**
 * Watches the fleet and notifies on each change into a state worth one: a
 * new question, a new permission request, a turn that finished. The first
 * fleet herdr-core sends is what was already so, and notifies nothing.
 */
export class AgentNotices {
  private readonly last = new Map<string, string>()
  private ready = false

  constructor(private readonly send: (kind: PushKind, notice: Notice) => Promise<number>) {}

  observe(fleet: Fleet): void {
    if (!fleet.connected) return
    const live = new Set<string>()
    for (const terminal of fleet.terminals) {
      live.add(terminal.address)
      const found = noticeOf(terminal)
      const key = found ? `${found.kind}|${terminal.status?.msg ?? ""}|${terminal.turn}` : ""
      const before = this.last.get(terminal.address)
      this.last.set(terminal.address, key)
      if (!this.ready || !found || key === before) continue
      void this.send(found.kind, found.notice).catch(() => 0)
    }
    for (const address of this.last.keys()) if (!live.has(address)) this.last.delete(address)
    this.ready = true
  }
}
