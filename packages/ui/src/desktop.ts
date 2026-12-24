// Throne's desktop app (desktop/ in the repository) shows this UI from the
// server in a window of its own. Web Push needs a service worker its webview
// does not have, so there the page raises the Inbox's notifications itself,
// with the app's notification plugin, in the words and under the tags the
// server's push uses (@throne/protocol's notice.ts). Which kinds interrupt it
// is chosen in Settings › Notifications and kept on this computer.
import type { InboxItem, Kinds, Notice, NoticeAsk, NoticeBot, PushKind } from "@throne/protocol"
import { defaultKinds, inboxNotice, pushKinds } from "@throne/protocol"
import { Stream } from "effect"
import { remember, remembered } from "./storage.ts"
import { openableLink } from "./terminal/links.ts"

interface Internals {
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>
}

/** The app's bridge, present only in its window. */
const internals = (): Internals | undefined =>
  (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__

/** Whether this page runs in throne's desktop app. */
export const isDesktop = (): boolean => internals() !== undefined

/**
 * The address a click on a link should open in the person's browser: a link
 * that opens a new tab (target=_blank), or any link clicked with the middle
 * button or with ⌘, Ctrl or Shift held. Null for the rest, which the page
 * handles as it would in a browser.
 */
export const newTabHref = (event: MouseEvent): string | null => {
  if (event.defaultPrevented) return null
  const modified = event.metaKey || event.ctrlKey || event.shiftKey
  if (event.button !== 0 && event.button !== 1) return null
  const anchor = (event.target as Element | null)?.closest?.("a[href]")
  // A download stays a download: the browser would not carry the app's sign-in.
  if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download")) return null
  const newTab = anchor.target.toLowerCase() === "_blank" || modified || event.button === 1
  return newTab ? openableLink(anchor.href) : null
}

/**
 * Sends links that open a new tab to the person's browser. On macOS the app's
 * webview never asks the app about a clicked target=_blank link, so such a
 * link did nothing; window.open does reach the app, which opens the address
 * in the default browser (desktop/src-tauri, on_new_window).
 */
export const linksToBrowser = (): void => {
  if (!isDesktop()) return
  const follow = (event: MouseEvent) => {
    const href = newTabHref(event)
    if (href === null) return
    event.preventDefault()
    window.open(href, "_blank", "noopener,noreferrer")
  }
  document.addEventListener("click", follow)
  document.addEventListener("auxclick", follow)
}

const kindsKey = "throne.desktop.kinds"

/** The kinds this computer takes: what was chosen here, else a new device's choice. */
export const desktopKinds = (): Kinds => {
  let chosen: Partial<Record<string, unknown>> = {}
  try {
    chosen = JSON.parse(remembered(kindsKey) ?? "{}") as Partial<Record<string, unknown>>
  } catch {}
  return Object.fromEntries(
    pushKinds.map((kind) => [
      kind,
      typeof chosen[kind] === "boolean" ? chosen[kind] : defaultKinds[kind],
    ]),
  ) as Kinds
}

export const saveDesktopKinds = (kinds: Kinds): void => remember(kindsKey, JSON.stringify(kinds))

/** One Inbox item as a notification, and when it entered the Inbox. */
export interface Noticed {
  readonly kind: PushKind
  readonly notice: Notice
  readonly at: number
}

/** Every Inbox item worth a notification, in the server's words. */
export const noticesOf = (
  items: ReadonlyArray<InboxItem<NoticeAsk, NoticeBot>>,
): ReadonlyArray<Noticed> =>
  items.flatMap((item) => {
    const found = inboxNotice(item)
    return found ? [{ ...found, at: item.at }] : []
  })

/** A notice changes when its item asks something else: a dialog's next question is new. */
export const noticeKey = (one: Noticed): string =>
  `${one.notice.tag}\u0000${one.notice.title}\u0000${one.notice.body}`

/**
 * Which notices to raise now: those not shown last time, that entered the
 * Inbox after the page opened (what was waiting then is on the screen, and
 * the phone had it), of a kind chosen here. What left the Inbox is forgotten,
 * so it is raised again if it comes back.
 */
export const toRaise = (
  before: ReadonlySet<string>,
  now: ReadonlyArray<Noticed>,
  kinds: Kinds,
  since: number,
): ReadonlyArray<Noticed> =>
  now.filter((one) => !before.has(noticeKey(one)) && one.at >= since && kinds[one.kind])

/**
 * Raises one notification through the app; a refusal is dropped (the Inbox
 * still has it). The app opens `url`, the item's page, when it is clicked, and
 * a notice under the same `tag` replaces the one before it. An app older than
 * its `notify` command gets the notification plugin's, which macOS no longer
 * shows.
 */
export const raise = (
  notice: Pick<Notice, "title" | "body"> & { readonly url?: string; readonly tag?: string },
): Promise<void> => {
  const bridge = internals()
  if (!bridge) return Promise.resolve()
  return bridge
    .invoke("notify", {
      title: notice.title,
      body: notice.body,
      url: notice.url ?? null,
      tag: notice.tag ?? null,
    })
    .catch(() =>
      bridge.invoke("plugin:notification|notify", {
        options: {
          title: notice.title,
          body: notice.body,
          ...(notice.url ? { extra: { url: notice.url } } : {}),
        },
      }),
    )
    .then(() => undefined)
    .catch(() => undefined)
}

/**
 * What the system lets the app do. "blocked" means notifications are turned
 * off in the system's settings, where no prompt can turn them back on; an
 * app older than its `notify_permission` command says "unknown".
 */
export type DesktopPermission = "allowed" | "blocked" | "unasked" | "unknown"

export const notificationPermission = async (): Promise<DesktopPermission> => {
  const bridge = internals()
  if (!bridge) return "unknown"
  try {
    const state = await bridge.invoke("notify_permission")
    return state === "allowed" || state === "blocked" || state === "unasked" ? state : "unknown"
  } catch {
    return "unknown"
  }
}

/** Opens the system's notification settings at the app; false when it cannot. */
export const openNotificationSettings = async (): Promise<boolean> => {
  const bridge = internals()
  if (!bridge) return false
  try {
    await bridge.invoke("open_notification_settings")
    return true
  } catch {
    return false
  }
}

/** Asks the system for leave to notify, once; true when it is given. */
export const allowNotifications = async (): Promise<boolean> => {
  const bridge = internals()
  if (!bridge) return false
  const state = await notificationPermission()
  if (state === "allowed") return true
  if (state === "blocked") return false
  try {
    if ((await bridge.invoke("plugin:notification|is_permission_granted")) === true) return true
    return (await bridge.invoke("plugin:notification|request_permission")) === "granted"
  } catch {
    return false
  }
}

// What was shown, so each render raises only what is new.
const opened = Date.now()
let shown: ReadonlySet<string> = new Set()
let asked = false

/**
 * Raises what entered the Inbox since the last call, unless the person is
 * looking at throne. A subscription keyed by the notices runs it each time
 * they change.
 */
export const keepDesktopNotices = (now: ReadonlyArray<Noticed>) =>
  Stream.suspend(() => {
    const fresh = toRaise(shown, now, desktopKinds(), opened)
    shown = new Set(now.map(noticeKey))
    const looking = document.visibilityState === "visible" && document.hasFocus()
    if (fresh.length > 0 && !looking) {
      void (async () => {
        if (!asked) {
          asked = true
          await allowNotifications()
        }
        for (const one of fresh) await raise(one.notice)
      })()
    }
    return Stream.never
  })
