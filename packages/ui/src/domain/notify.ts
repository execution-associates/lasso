// The kinds of notification throne sends, as throne's notifications.md keeps
// them, by the ids the server stores: a closed catalog, chosen per device. A choice never hides anything
// from Now; it only decides what interrupts that device. Every one stands for
// something in the Inbox (a finished turn is not, so it is never pushed), and
// goes from the device when that thing leaves the Inbox.

import { inboxTagPrefixes } from "@throne/protocol"

export type NotifyKind =
  | "agent_question"
  | "agent_permission"
  | "bot_ask"
  | "bot_down"
  | "bot_recovered"
  | "agent_notify"

export interface KindDef {
  readonly id: NotifyKind
  readonly label: string
  readonly blurb: string
  /** On for a newly added device. */
  readonly byDefault: boolean
  /** What it looks like on the lock screen. */
  readonly preview: { readonly title: string; readonly body: string }
}

export const notifyKinds: ReadonlyArray<KindDef> = [
  {
    id: "agent_question",
    label: "Agent questions",
    blurb: "An agent asks you something (AskUserQuestion).",
    byDefault: true,
    preview: {
      title: "throne · Per-tab host for the file viewer",
      body: "Which host should a tab with none follow? · 2 questions",
    },
  },
  {
    id: "agent_permission",
    label: "Permission requests",
    blurb: "An agent asks to run a tool.",
    byDefault: true,
    preview: {
      title: "gate · Coverage for the gate tests",
      body: "Allow: bun test packages/gate --coverage && rm -rf .cache/gate-test?",
    },
  },
  {
    id: "bot_ask",
    label: "Bot asks",
    blurb: "A bot asks you in its inbox.",
    byDefault: true,
    preview: {
      title: "jessica · Cloudflare invoice",
      body: "Pay the $240 Cloudflare invoice from the business card?",
    },
  },
  {
    id: "bot_down",
    label: "Bot down",
    blurb:
      "A bot that should be running is gone, stuck, or not hearing its channel. It is in the Inbox until it is back.",
    byDefault: true,
    preview: { title: "olivia is deaf", body: "throne-chat last reached its terminal 3m ago" },
  },
  {
    id: "bot_recovered",
    label: "Bot recovered",
    blurb:
      "A bot that was down is back. Sent only when Settings › Notifications pushes recoveries; otherwise the down notification just goes.",
    byDefault: true,
    preview: { title: "olivia recovered", body: "Back after 4m." },
  },
  {
    id: "agent_notify",
    label: "Agent notifications",
    blurb:
      "An agent, or Claude on claude.ai, sends you a notification with throne's notify tool: once, as it was sent.",
    byDefault: true,
    preview: {
      title: "Per-tab host for the file viewer",
      body: "The migration is green: merge it?",
    },
  },
]

export const defaultKinds = (): Record<NotifyKind, boolean> =>
  Object.fromEntries(notifyKinds.map((kind) => [kind.id, kind.byDefault])) as Record<
    NotifyKind,
    boolean
  >

/**
 * Closes the notifications showing on this device whose thing has left the
 * Inbox: throne's own tags (`inboxTagPrefixes`) not among `tags`. Throne
 * closes them with a push too, but not on Apple's service, where a push that
 * shows nothing costs the permission: there the page does it when it opens.
 */
export const closeGoneNotifications = async (tags: ReadonlyArray<string>): Promise<void> => {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined)
  if (!registration) return
  const here = new Set(tags)
  for (const one of await registration.getNotifications().catch(() => [])) {
    if (inboxTagPrefixes.some((prefix) => one.tag.startsWith(prefix)) && !here.has(one.tag)) {
      one.close()
    }
  }
}
