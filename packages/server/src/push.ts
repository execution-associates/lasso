// Web Push for the admin, on chat's one push system: each browser the admin
// turns notifications on in is a chat device of the admin's person with a
// push subscription, sent with chat's VAPID key. Each device chooses which
// kinds reach it. Bot asks come from chat's own notifier, which asks
// `accepts` per device; an agent's question or permission request comes from
// herdr-core's status, which `AgentNotices` watches; a bot that is down from
// alerts.ts.
//
// Every one of them passes `PushGate`: a notification is sent only for
// something in the Inbox (@lasso/protocol's inbox.ts, the rule the UI lists
// by), and closed on the device when that thing leaves the Inbox.
//
// A subscription's endpoint is a bearer capability to push to that device:
// it is never returned to a client and never logged.
import type { Fleet, InboxItem, Terminal } from "@lasso/protocol"
import { inboxTag, lassoAnswersTrust, parseQuestion } from "@lasso/protocol"
import type { Chat } from "./chat.ts"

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
      // A finished turn was a kind once; a page from before may still send it.
      if (key === "agent_done") continue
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
        urgent: kind !== "bot_recovered",
      })
      if (result === "sent") sent++
      // Only a push service saying the subscription is gone removes it.
      if (result === "gone") {
        this.db.query("DELETE FROM chat_push_subscriptions WHERE device_id = ?").run(sub.device_id)
      }
    }
    return sent
  }

  /**
   * Closes the notifications with these tags on every device of lasso's that
   * takes a push with no notification to show. Apple's push service is left
   * out: Safari takes away the permission of a site whose push shows nothing,
   * and its page closes them itself when it next opens.
   */
  async close(tags: ReadonlyArray<string>): Promise<number> {
    if (tags.length === 0) return 0
    const person = this.chat.adminPersonId()
    const subs = this.db
      .query<Sub, [string]>(
        `SELECT s.device_id, s.endpoint, s.p256dh, s.auth FROM chat_push_subscriptions s
         JOIN chat_devices d ON d.id = s.device_id WHERE d.person_id = ? AND d.revoked_at IS NULL`,
      )
      .all(person)
      .filter((sub) => this.kindsOf(sub.device_id) && !appleEndpoint(sub.endpoint))
    let sent = 0
    for (const sub of subs) {
      const result = await this.chat.notifier.webpush.send(sub, JSON.stringify({ close: tags }), {
        ttl: 24 * 60 * 60,
        urgent: false,
      })
      if (result === "sent") sent++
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

/** Apple's push service (Safari, and iOS from the home screen). */
const appleEndpoint = (endpoint: string): boolean => {
  try {
    return new URL(endpoint).hostname.endsWith(".push.apple.com")
  } catch {
    return false
  }
}

/** Bot terminals have a bot page, not an agent page. */
export const pageOf = (terminal: Terminal): string => {
  const bot = terminal.labels["lasso.bot"]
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
  terminal.labels["lasso.bot"] ||
  terminal.title ||
  terminal.labels["lasso.title"] ||
  terminal.name ||
  (terminal.program && !wrappers.has(terminal.program) ? terminal.program : "") ||
  "An agent"

/**
 * What a terminal's status is worth a notification as, if anything: a
 * question or a permission request. A trust dialog lasso answers itself is
 * not one, nor a finished turn (it is not in the Inbox).
 */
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
    if (lassoAnswersTrust(terminal)) return undefined
    const what = (status.msg ?? "").replace(/^approve\s+/, "")
    return {
      kind: "agent_permission",
      notice: { title: `${title} wants to run`, body: what || "a tool", tag, url },
    }
  }
  return undefined
}

export interface GateDeps {
  /** The Inbox as the server reads it now; undefined while it cannot tell (herdr-core away). */
  readonly inbox: () => ReadonlyArray<InboxItem> | undefined
  readonly send: (kind: PushKind, notice: Notice) => Promise<number>
  readonly close: (tags: ReadonlyArray<string>) => Promise<number>
  /** The tags notified and not yet closed, kept where every lasso on the database reads them. */
  readonly sent: { load(): Record<string, number>; save(all: Record<string, number>): void }
  /** How long an agent's dialog must stay in the Inbox before it is pushed. */
  readonly settleMs?: number
  readonly log?: (line: string) => void
}

/**
 * The one way a notification reaches the admin's devices. It is sent only
 * for something in the Inbox, and an agent's dialog only once it has stayed
 * there a few seconds: one that lasso, an approval watcher or the agent
 * itself answers at once never buzzes. Whatever was sent is closed on the
 * devices when it leaves the Inbox: answered, dropped, resolved, or the
 * agent moved on.
 */
export class PushGate {
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>()
  private sweeping: Promise<void> | undefined

  constructor(private readonly deps: GateDeps) {}

  private present(tag: string): boolean {
    return this.deps.inbox()?.some((item) => inboxTag(item) === tag) === true
  }

  private mark(tag: string): void {
    const all = this.deps.sent.load()
    if (all[tag] !== undefined) return
    all[tag] = Date.now()
    this.deps.sent.save(all)
  }

  /** Sends a notice now when its tag is in the Inbox; how many devices took it. */
  async send(kind: PushKind, notice: Notice): Promise<number> {
    if (!this.present(notice.tag)) return 0
    this.mark(notice.tag)
    return this.deps.send(kind, notice)
  }

  /** Sends a notice once its tag has stayed in the Inbox for the settle time. */
  offer(kind: PushKind, notice: Notice): void {
    if (!this.present(notice.tag)) return
    const before = this.waiting.get(notice.tag)
    if (before) clearTimeout(before)
    this.waiting.set(
      notice.tag,
      setTimeout(() => {
        this.waiting.delete(notice.tag)
        void this.send(kind, notice).catch(() => 0)
      }, this.deps.settleMs ?? 6000),
    )
  }

  /** Whether chat's notifier may push this tag (a bot's ask): only while it is in the Inbox. */
  allows(tag: string): boolean {
    if (!this.present(tag)) return false
    this.mark(tag)
    return true
  }

  /**
   * Sends a notice outside the Inbox: only a bot's recovery, and only when
   * the person turned that on. It takes the place of the down notice it
   * answers (the same tag), and nothing closes it.
   */
  async exempt(kind: "bot_recovered", notice: Notice): Promise<number> {
    return this.deps.send(kind, notice)
  }

  /** Closes, on the devices, every notification whose thing has left the Inbox. */
  sweep(): Promise<void> {
    this.sweeping ??= this.sweepOnce().finally(() => {
      this.sweeping = undefined
    })
    return this.sweeping
  }

  private async sweepOnce(): Promise<void> {
    const inbox = this.deps.inbox()
    if (inbox === undefined) return
    const here = new Set(inbox.map(inboxTag))
    for (const [tag, timer] of this.waiting) {
      if (here.has(tag)) continue
      clearTimeout(timer)
      this.waiting.delete(tag)
    }
    const all = this.deps.sent.load()
    const gone = Object.keys(all).filter((tag) => !here.has(tag))
    if (gone.length === 0) return
    for (const tag of gone) delete all[tag]
    this.deps.sent.save(all)
    await this.deps.close(gone).catch(() => 0)
  }
}

/**
 * Watches the fleet and offers the gate each change into a state worth a
 * notification: a new question, a new permission request. The first fleet
 * herdr-core sends is what was already so, and offers nothing.
 */
export class AgentNotices {
  private readonly last = new Map<string, string>()
  private ready = false

  constructor(private readonly offer: (kind: PushKind, notice: Notice) => void) {}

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
      this.offer(found.kind, found.notice)
    }
    for (const address of this.last.keys()) if (!live.has(address)) this.last.delete(address)
    this.ready = true
  }
}
