import type { Html } from "@effect/ui/html"
import type { HostStats, UsageLimit, UsageProvider } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { Tip } from "../ui/Tip.ts"

// The usage line along the foot of the main view, ported from the current
// app's components/UsageFooter.tsx: per provider, each quota window as
// `LABEL (pace ring) nn%`. The ring's fill is usage and its tick how far
// through the window the clock is; fill past the tick is burning faster
// than the clock. The ring shows at every width, since the percentage alone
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

const shortNames: Record<string, string> = { "Claude Code": "CLAUDE", Codex: "CODEX" }

/** A limit that counts one model's use ("Fable Weekly"), not the whole plan's. */
const ofOneModel = (label: string): boolean => /\S weekly$/i.test(label)

/**
 * A limit's label beside its provider's others: where one of them counts a
 * single model, the plan's own week reads ALL, so the two are told apart
 * ("ALL 70% · FABLE 35%", not "7D 70% · FABLE 35%").
 */
export const labelAmong = (limit: UsageLimit, limits: ReadonlyArray<UsageLimit>): string => {
  const short = shortLabel(limit.label)
  const whole = short === "7D" || short === "WK"
  return whole && limits.some((one) => ofOneModel(one.label)) ? "ALL" : short
}

/** Figures older than this are marked: the server reads them every five minutes. */
const staleMs = 15 * 60_000

/** How old a provider's figures are ("4h old"), or "" while they are current. */
export const ageText = (provider: UsageProvider, now: number): string => {
  const age = provider.asOf === undefined ? 0 : now - Date.parse(provider.asOf)
  if (!(age > staleMs)) return ""
  const minutes = Math.floor(age / 60_000)
  if (minutes < 60) return `${minutes}m old`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h old` : `${Math.floor(hours / 24)}d old`
}

/** Beside a provider's meters when its figures are old, since they look current otherwise. */
const Age = (h: Html.H<AppMessage>, provider: UsageProvider, now: number) => {
  const age = ageText(provider, now)
  return (
    age !== "" &&
    h.span
      .class("usage-age text-warn")
      .attr("title", `Usage could not be read since; these are ${provider.name}'s last figures`)
      .children(age)
  )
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
      ? `Ahead of pace: ${elapsed}% through, on track for ${projected}% at reset`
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

const Metric = (
  h: Html.H<AppMessage>,
  /** Its provider's name: Claude Code and Codex both have a 5-Hour Block. */
  provider: string,
  limit: UsageLimit,
  now: number,
  tip: string | null,
  /** Its short label, as it reads beside its provider's others. */
  label: string,
  where = "usage",
  /** The phone's strip: a size up, and a tap opens the details. */
  compact = false,
) => {
  const elapsed = elapsedOf(limit, now)
  const p = Math.max(0, Math.min(100, limit.percent))
  const onPace = Math.min(p, elapsed)
  const reset = resetText(limit, now)
  const pace = paceText(limit, elapsed)
  const tone = level(limit.percent)
  const id = `${where}:${provider}:${limit.label}`
  return Tip(h, {
    id,
    shown: tip,
    onOpen: AppMessage.OpenedTip({ id }),
    onClose: AppMessage.ClosedTip({ id }),
    align: "start",
    popupClass: "flex-col items-start gap-0",
    tap: compact,
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.button.class(
            "metric inline-flex cursor-default items-center gap-2 font-mono uppercase tracking-label text-muted max-lg:gap-1",
            // The phone's strip reads a size up: it is the only place a phone shows usage.
            compact ? "text-12" : "text-11",
          ),
        )
        .attr("type", "button")
        .attr(
          "aria-label",
          [`${provider}, ${limit.label}`, `${limit.percent}%`, reset, pace]
            .filter((one) => one !== "")
            .join(". "),
        )
        .children(
          h.span.class("metric-label").children(label),
          h.span
            .class("pace relative inline-block size-4 flex-none")
            .attr("aria-hidden", "true")
            .children(
              h.span
                .class("gauge gauge-pace block size-4 rounded-full")
                .style({ "--on": `${onPace}%`, "--gauge": `${p}%` }),
              // The clock: a tick across the ring, turned to how far through the window it is.
              h.span
                .class("pace-notch absolute inset-0")
                .style({ rotate: `${elapsed * 3.6}deg` })
                .children(
                  h.span.class(
                    "absolute -top-0.5 left-1/2 h-2 w-px -translate-x-1/2 bg-strong ring-1 ring-surface-deep",
                  ),
                ),
            ),
          h.span
            .class("metric-pct", levelTone[tone])
            .attr("data-level", tone)
            .children(`${limit.percent}%`),
        ),
    content: [
      h.span
        .class("tip-title font-medium text-strong")
        .children(
          `${provider} · ${limit.label}${label === "ALL" ? ", all models" : ofOneModel(limit.label) ? " only" : ""}`,
        ),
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
        : provider.limits.map((limit) =>
            Metric(h, provider.name, limit, now, tip, labelAmong(limit, provider.limits), where),
          ),
      Age(h, provider, now),
    )

/** One provider's reading, or a dash until the server has one. */
const reading = (model: AppModel, name: string): UsageProvider =>
  model.world.usage.find((one) => one.name === name) ?? {
    name,
    limits: [],
    err: "not available yet",
  }

/** What the footer and the phone's strip show: Claude Code's quotas, and Codex's when it is on. */
const providers = (model: AppModel): ReadonlyArray<UsageProvider> => [
  reading(model, "Claude Code"),
  ...(model.appearance.codexUsage === true ? [reading(model, "Codex")] : []),
]

/**
 * A phone's thin usage bar above its tab bar, on every page: the footer's meters (the
 * footer is hidden there), compact, each tappable for its details. Each
 * provider is a group led by its name, a rule between groups; where they do
 * not all fit, the bar scrolls sideways.
 */
export const UsageStrip = (h: Html.H<AppMessage>, model: AppModel) =>
  h.div
    .class(
      "usage-strip flex h-8 flex-none items-center justify-between gap-2 overflow-x-auto scrollbar-none border-t border-line bg-plate-deep px-page",
      // No letter spacing here: two providers' meters fit a 390px phone without it.
      "font-mono text-12 uppercase whitespace-nowrap text-muted md:hidden",
    )
    .attr("aria-label", "Usage")
    .children(
      providers(model).map((provider, at) =>
        h.span
          .key(provider.name)
          .class(
            "usage-group inline-flex flex-none items-center gap-2",
            at > 0 && "border-l border-line pl-2",
          )
          .attr("role", "group")
          .attr("aria-label", provider.name)
          .children(
            h.span
              .class("usage-name font-medium text-strong")
              .children(shortNames[provider.name] ?? provider.name.toUpperCase()),
            provider.err
              ? h.span.children("—")
              : provider.limits.map((limit) =>
                  Metric(
                    h,
                    provider.name,
                    limit,
                    model.now,
                    model.tip,
                    labelAmong(limit, provider.limits),
                    "strip",
                    true,
                  ),
                ),
            Age(h, provider, model.now),
          ),
      ),
    )

const hostReadings: ReadonlyArray<readonly [keyof HostStats, string]> = [
  ["cpu", "CPU"],
  ["ram", "RAM"],
  ["disk", "Disk"],
]

/** A ring filled clockwise from the top to `percent`, in its level's colour. */
const Gauge = (h: Html.H<AppMessage>, percent: number) =>
  h.span
    .class("gauge size-4 flex-none rounded-full")
    .style({ "--gauge": `${percent}%` })
    .attr("data-level", level(percent))
    .attr("aria-hidden", "true")

/** The server machine's CPU, RAM and disk in use, toned as the quotas are. */
const Host = (h: Html.H<AppMessage>, host: HostStats) =>
  h.div
    .class("usage-host inline-flex items-center gap-4 max-lg:gap-2")
    .attr("role", "group")
    .attr("aria-label", "This server")
    .children(
      hostReadings.map(([key, label]) => {
        const tone = level(host[key])
        return h.span
          .key(key)
          .class("host-reading inline-flex items-center gap-2 max-lg:gap-1")
          .children(
            h.span.class("metric-label").children(label),
            Gauge(h, host[key]),
            h.span.class("metric-pct", levelTone[tone]).children(`${host[key]}%`),
          )
      }),
    )

/** Desktop footer: AI usage on the left, the server's CPU, RAM and disk on the right. */
export const UsageFooter = (h: Html.H<AppMessage>, model: AppModel) =>
  h.footer
    .class(
      "usage flex h-footer flex-none items-center justify-between gap-6 border-t border-line bg-plate-deep px-page",
      "font-mono text-11 uppercase tracking-label whitespace-nowrap text-muted max-md:hidden",
    )
    .attr("aria-label", "Usage")
    .children(
      h.div
        // Where the two sides do not both fit, the quotas scroll and the server's figures stay.
        .class(
          "usage-metrics flex min-w-0 items-center gap-6 self-stretch overflow-x-auto px-1 scrollbar-none max-lg:gap-4",
        )
        .children(
          // Claude Code's quotas, and Codex's when on; one the server cannot read shows a dash.
          ...providers(model).map((one) => Provider(h, one, model.now, model.tip)),
        ),
      h.div
        .class("usage-end flex flex-none items-center justify-end gap-4")
        .children(
          model.world.fleetLoaded &&
            !model.world.connected &&
            h.span
              .class("usage-down text-bad")
              .attr("role", "status")
              .children("herdr-core is not connected"),
          model.world.host !== null && Host(h, model.world.host),
        ),
    )
