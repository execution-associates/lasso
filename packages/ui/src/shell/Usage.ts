import type { Html } from "@effect/ui/html"
import type { UsageLimit, UsageProvider } from "../domain/world.ts"
import { needsCount } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { Tip } from "../ui/Tip.ts"
import { InboxButton } from "./Inbox.ts"
import { placeOf } from "../routes.ts"
import { Button } from "../ui/Button.ts"
import { botPage, pageOpen } from "./RightSidebar.ts"

/**
 * The right sidebar's toggle, at the footer's far right as in today's lasso:
 * one for the app, acting on the page's sidebar (an agent's or terminal's
 * Files and Changes, a bot's Threads and Files); none where a page has none.
 */
export const SidebarToggle = (h: Html.H<AppMessage>, model: AppModel) => {
  const place = placeOf(model.route)
  if (place.kind !== "agent" && place.kind !== "bot") return false
  const page = place.kind === "agent" ? place.id : botPage(place.name)
  const open = model.narrow ? model.sidebarPhone : pageOpen(model, page)
  return Button(h, {
    kind: "icon",
    icon: "threads",
    hook: "toggle sidebar-toggle",
    ariaLabel: open ? "Hide the sidebar" : "Show the sidebar",
    pressed: open,
  })
    .attr("aria-keyshortcuts", "Meta+Backslash Control+Backslash")
    .attr("title", `${open ? "Hide" : "Show"} the sidebar (⌘\\)`)
    .on("click", AppMessage.ToggledSidebar())
}

// The usage line along the foot of the main view, ported from the current
// app's components/UsageFooter.tsx: per provider, each quota window as
// `LABEL [pace bar] nn%`. The bar's fill is usage and its notch how far
// through the window the clock is; fill past the notch is burning faster
// than the clock. The bar shows at every width, since the percentage alone
// says nothing of where the limit is; where the footer is tight only the
// provider's name shortens.

/** "5-Hour Block" is 5H, "Opus Weekly" is OPUS, "Weekly Limit" is WK: as UsageFooter.tsx shortens them. */
export const shortLabel = (label: string): string => {
  const l = label.toLowerCase()
  if (l.includes("5-hour") || l === "session" || l.startsWith("5h")) return "5H"
  if (l.includes("7-day")) return "7D"
  if (l.endsWith(" limit")) {
    const base = label.slice(0, -" Limit".length)
    return /weekly/i.test(base) ? "WK" : base.toUpperCase()
  }
  if (l.endsWith(" weekly")) return label.slice(0, -" Weekly".length).toUpperCase()
  if (l === "weekly" || l === "week") return "WK"
  return label.toUpperCase()
}

const shortNames: Record<string, string> = { "Claude Code": "CLAUDE" }

/** How far through its window a limit is, read against the ticking clock. */
const elapsedOf = (limit: UsageLimit, now: number): number => {
  if (!limit.resetsAt || limit.windowMs === undefined) return limit.elapsedPct
  const left = Date.parse(limit.resetsAt) - now
  return Math.max(0, Math.min(100, Math.round(100 - (left / limit.windowMs) * 100)))
}

const pad = (n: number) => String(n).padStart(2, "0")

const resetText = (limit: UsageLimit, now: number): string => {
  if (!limit.resetsAt) return ""
  const reset = Date.parse(limit.resetsAt)
  if (limit.countdown) {
    const minutes = Math.max(0, Math.round((reset - now) / 60000))
    return minutes < 60
      ? `Resets in ${minutes}m`
      : `Resets in ${Math.floor(minutes / 60)}h ${minutes % 60}m`
  }
  const date = new Date(reset)
  const day = date.toLocaleDateString("en-US", { weekday: "short" })
  return `Resets ${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Pace in words, as the current tooltip says it: lib/usage.ts's `pace`. */
const paceText = (limit: UsageLimit, elapsed: number): string => {
  if (elapsed <= 0) return ""
  if (limit.percent > elapsed) {
    const projected =
      elapsed >= 10 ? Math.min(999, Math.round((limit.percent / elapsed) * 100)) : null
    return projected !== null
      ? `Ahead of pace: on track for ${projected}% at reset`
      : `Ahead of pace: ${limit.percent}% used at ${elapsed}% through`
  }
  return `On pace: ${elapsed}% through the window`
}

const level = (percent: number) => (percent >= 90 ? "bad" : percent >= 70 ? "warn" : "ok")

const levelTone = { bad: "text-bad", warn: "text-warn", ok: "text-ink" } as const

// Below 1200px the footer is under about 1000px wide: the bars and the full
// name go, the metrics join with slashes.
const wideOnly = "max-lg:hidden"
const narrowOnly = "hidden max-lg:inline"

/** Dollars, whole in the footer, to the cent in its tip. */
const dollars = (usd: number, cents = false) =>
  `$${cents ? usd.toFixed(2) : Math.round(usd).toString()}`

const Metric = (
  h: Html.H<AppMessage>,
  limit: UsageLimit,
  now: number,
  tip: string | null,
  where = "usage",
  /** The phone's strip: a short label, a narrow bar, dollars left only. */
  compact?: { readonly label: string },
) => {
  const elapsed = elapsedOf(limit, now)
  const p = Math.max(0, Math.min(100, limit.percent))
  const onPace = Math.min(p, elapsed)
  const over = Math.max(0, p - elapsed)
  const reset = resetText(limit, now)
  const pace = paceText(limit, elapsed)
  const tone = level(limit.percent)
  const id = `${where}:${limit.label}`
  return Tip(h, {
    id,
    shown: tip,
    onOpen: AppMessage.OpenedTip({ id }),
    onClose: AppMessage.ClosedTip({ id }),
    align: "start",
    popupClass: "flex-col items-start gap-0",
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.button.class(
            "metric inline-flex cursor-default items-center gap-2 font-mono text-11 uppercase tracking-label text-muted max-lg:gap-1",
          ),
        )
        .attr("type", "button")
        .attr(
          "aria-label",
          [limit.label, `${limit.percent}%`, reset, pace].filter((one) => one !== "").join(". "),
        )
        .children(
          h.span.class("metric-label").children(compact?.label ?? shortLabel(limit.label)),
          h.span
            .class(
              "pace relative inline-block h-2 flex-none overflow-hidden rounded-full bg-badge",
              compact ? "w-4" : "w-8",
            )
            .attr("aria-hidden", "true")
            .children(
              h.span
                // The theme's blue into its accent.
                .class(
                  "pace-fill absolute inset-y-0 left-0 bg-linear-to-r from-ansi-blue to-accent",
                )
                .style({ width: `${onPace}%` }),
              over > 0
                ? h.span
                    .class("pace-over absolute inset-y-0 bg-bad")
                    .style({ left: `${onPace}%`, width: `${over}%` })
                : false,
              h.span
                .class("pace-notch absolute inset-y-0 w-px bg-strong ring-1 ring-surface-deep")
                .style({ left: `${elapsed}%` }),
            ),
          h.span
            .class("metric-pct", levelTone[tone])
            .attr("data-level", tone)
            .children(
              limit.amount
                ? compact
                  ? dollars(limit.amount.remainingUsd)
                  : `${dollars(limit.amount.remainingUsd)} / ${dollars(limit.amount.grantUsd)}`
                : `${limit.percent}%`,
            ),
        ),
    content: limit.amount
      ? [
          h.span
            .class("tip-title font-medium text-strong")
            .children(`API credits: ${dollars(limit.amount.remainingUsd, true)} left`),
          h.span.children(`of ${dollars(limit.amount.grantUsd, true)} this month`),
          limit.resetsAt
            ? h.span.children(
                `Renews ${new Date(limit.resetsAt).toLocaleString("en-US", {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}; what is left then expires`,
              )
            : false,
          h.span.children("For the API, the Agent SDK, Batch and Managed Agents"),
          h.span.children(
            limit.amount.source === "lasso"
              ? "Computed from lasso's own SDK agents: other use of the key is not seen"
              : "Computed from the organization's spend (Admin API)",
          ),
          limit.amount.error ? h.span.class("text-bad").children(limit.amount.error) : false,
        ]
      : [
          h.span.class("tip-title font-medium text-strong").children(limit.label),
          reset !== "" ? h.span.children(reset) : false,
          pace !== "" ? h.span.children(pace) : false,
        ],
  })
}

const Provider = (
  h: Html.H<AppMessage>,
  provider: UsageProvider,
  now: number,
  tip: string | null,
  where = "usage",
) =>
  h.span
    .key(provider.name)
    .class("usage-provider inline-flex items-center gap-3 max-lg:gap-2")
    .children(
      h.span
        .class("usage-name font-medium text-strong")
        .attr("title", provider.plan ? `${provider.name} · ${provider.plan}` : provider.name)
        .children(
          h.span.class("usage-name-full", wideOnly).children(provider.name),
          h.span
            .class("usage-name-short", narrowOnly)
            .children(shortNames[provider.name] ?? provider.name.toUpperCase()),
        ),
      provider.err
        ? h.span.class("text-muted").children("—")
        : provider.limits.map((limit) => Metric(h, limit, now, tip, where)),
    )

/** What the footer and the phone's strip show: Claude Code's quotas, then the API's credits. */
const providers = (model: AppModel): ReadonlyArray<UsageProvider> => [
  model.world.usage.find((one) => one.name === "Claude Code") ?? {
    name: "Claude Code",
    limits: [],
    err: "not available yet",
  },
  ...model.world.usage.filter((one) => one.name === "API"),
]

/**
 * A phone's thin usage bar under a chat's header: the footer's meters (the
 * footer is hidden there), compact, each tappable for its details.
 */
export const UsageStrip = (h: Html.H<AppMessage>, model: AppModel) =>
  h.div
    .class(
      "usage-strip flex h-7 flex-none items-center justify-between gap-2 overflow-hidden border-b border-line bg-plate-deep px-3",
      "font-mono text-11 uppercase tracking-label whitespace-nowrap text-muted md:hidden",
    )
    .attr("aria-label", "Usage")
    .children(
      // Every meter on its own, spread across the width: Claude's windows, then the API.
      providers(model).flatMap((provider) =>
        provider.err
          ? [h.span.key(provider.name).children(`${shortNames[provider.name] ?? provider.name} —`)]
          : provider.limits.map((limit) =>
              h.span
                .key(`${provider.name}:${limit.label}`)
                .class("inline-flex")
                .children(
                  Metric(h, limit, model.now, model.tip, "strip", {
                    label: provider.name === "API" ? "API" : shortLabel(limit.label),
                  }),
                ),
            ),
      ),
    )

/**
 * The foot of the main view at desktop widths: usage on the left, and on the
 * right, when herdr-core is down, the warning. Only Claude Code's windows
 * show; when the server cannot read them the provider shows a dash.
 */
export const UsageFooter = (h: Html.H<AppMessage>, model: AppModel) =>
  h.footer
    .class(
      // Three columns, the two outer ones equal: the usage sits in the true middle
      // however wide the end's buttons are.
      "usage usage-grid grid h-footer flex-none items-center gap-6 border-t border-line bg-plate-deep px-page",
      "font-mono text-11 uppercase tracking-label whitespace-nowrap text-muted max-md:hidden",
    )
    .attr("aria-label", "Usage")
    .children(
      h.span.attr("aria-hidden", "true"),
      h.div
        .class("usage-metrics flex min-w-0 items-center justify-center gap-6 max-lg:gap-4")
        .children(
          // Claude Code's quotas, then the API's credits; a server that cannot read them shows a dash.
          ...providers(model).map((one) => Provider(h, one, model.now, model.tip)),
        ),
      h.div.class("usage-end flex items-center justify-end gap-4").children(
        model.world.fleetLoaded &&
          !model.world.connected &&
          h.span
            .class("usage-down text-bad")
            .attr("role", "status")
            .children("herdr-core is not connected"),
        // The Inbox lives in the rail's foot; a phone has no rail, so it stays here there.
        model.narrow && InboxButton(h, needsCount(model.world), model.tip, "footer"),
        SidebarToggle(h, model),
      ),
    )
