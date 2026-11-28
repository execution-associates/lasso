import type { Html } from "@effect/ui/html"
import type { UsageLimit, UsageProvider } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"

// The usage line along the foot of the main view, ported from the current
// app's components/UsageFooter.tsx: per provider, each quota window as
// `LABEL [pace bar] nn%`. The bar's fill is usage and its notch how far
// through the window the clock is; fill past the notch is burning faster
// than the clock. Where the footer is tight (a container query) the bars go
// and the metrics join with slashes; each keeps its tooltip either way.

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

const shortNames: Record<string, string> = {
  "Claude Code": "CLAUDE",
  Codex: "CODEX",
  "Kimi Code": "KIMI",
  "Z.ai": "ZAI",
}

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

const Metric = (h: Html.H<AppMessage>, limit: UsageLimit, now: number, first: boolean) => {
  const elapsed = elapsedOf(limit, now)
  const p = Math.max(0, Math.min(100, limit.percent))
  const onPace = Math.min(p, elapsed)
  const over = Math.max(0, p - elapsed)
  const reset = resetText(limit, now)
  const pace = paceText(limit, elapsed)
  return h.span
    .key(limit.label)
    .class("metric")
    .attr("tabindex", "0")
    .attr(
      "aria-label",
      [limit.label, `${limit.percent}%`, reset, pace].filter((one) => one !== "").join(". "),
    )
    .children(
      !first && h.span.class("metric-slash").attr("aria-hidden", "true").children("/"),
      h.span.class("metric-label").children(shortLabel(limit.label)),
      h.span
        .class("pace")
        .attr("aria-hidden", "true")
        .children(
          h.span.class("pace-fill").style({ width: `${onPace}%` }),
          over > 0
            ? h.span.class("pace-over").style({ left: `${onPace}%`, width: `${over}%` })
            : false,
          h.span.class("pace-notch").style({ left: `${elapsed}%` }),
        ),
      h.span
        .class("metric-pct")
        .attr("data-level", level(limit.percent))
        .children(`${limit.percent}%`),
      h.span
        .class("tip")
        .attr("role", "tooltip")
        .attr("aria-hidden", "true")
        .children(
          h.span.class("tip-title").children(limit.label),
          reset !== "" ? h.span.children(reset) : false,
          pace !== "" ? h.span.children(pace) : false,
        ),
    )
}

const Provider = (h: Html.H<AppMessage>, provider: UsageProvider, now: number) =>
  h.span
    .key(provider.name)
    .class("usage-provider")
    .children(
      h.span
        .class("usage-name")
        .attr("title", provider.plan ? `${provider.name} · ${provider.plan}` : provider.name)
        .children(
          h.span.class("usage-name-full").children(provider.name),
          h.span
            .class("usage-name-short")
            .children(shortNames[provider.name] ?? provider.name.toUpperCase()),
        ),
      provider.err
        ? h.span.class("muted").children("—")
        : provider.limits.map((limit, index) => Metric(h, limit, now, index === 0)),
    )

/**
 * The foot of the main view at desktop widths: usage on the left, and on the
 * right, when herdr-core is down, the warning. Only Claude Code's windows
 * show; when the server cannot read them the provider shows a dash.
 */
export const UsageFooter = (h: Html.H<AppMessage>, model: AppModel) =>
  h.footer
    .class("usage")
    .attr("aria-label", "Usage")
    .children(
      h.div.class("usage-metrics").children(
        // The providers Settings › Usage picks; one picked but not signed in on titan reads as a dash.
        // Claude Code's quotas only: the one account every agent here spends.
        model.world.usage
          .filter((provider) => provider.name === "Claude Code")
          .map((provider) => Provider(h, provider, model.now)),
      ),
      h.div
        .class("usage-end")
        .children(
          model.world.fleetLoaded &&
            !model.world.connected &&
            h.span
              .class("usage-down")
              .attr("role", "status")
              .children("herdr-core is not connected"),
        ),
    )
