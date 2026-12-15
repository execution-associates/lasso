// What a page may send to the agent that opened it. A page only sends what
// its agent declared in open_page's `events`: a name it did not declare is
// dropped. Events are what someone did on the page, delivered as data; a page
// never asks (that is ask_user).

/** A DOM event the bridge sends without the page's own script wiring it. */
export interface ForwardRule {
  /** The DOM event: "click", "submit", "change", "input". */
  readonly on: string
  /** A CSS selector; the event counts when its target, or an ancestor, matches. */
  readonly selector: string
  /** The name the agent sees. */
  readonly name: string
  /** What to send of the matched element, as paths: "dataset.id", "value", "textContent". */
  readonly pick?: ReadonlyArray<string>
}

/** When an event reaches the session: at once, once the agent is idle, or only when it asks. */
export type Delivery = "now" | "idle" | "hold"

/** open_page's `events`, kept with the page. */
export interface PageEventsConfig {
  readonly forward?: ReadonlyArray<ForwardRule>
  /** By event name; "*" is every other name, and admits names not declared elsewhere. */
  readonly deliver?: Readonly<Record<string, Delivery>>
  /** By event name: each field's longest string. A field not listed is cut at the default. */
  readonly fields?: Readonly<Record<string, Readonly<Record<string, number>>>>
}

/** The delivery an event gets when its page says nothing for its name. */
export const defaultDelivery: Delivery = "idle"

/** One event as the UI's shell passes it on. */
export interface PageEvent {
  /** The pane's key: an agent's id, or `bot:<name>`. */
  readonly page: string
  /** The page's id in that pane. */
  readonly id: string
  readonly name: string
  readonly data: unknown
  /** Who did it: "owner" on the local listener, else the Access email. */
  readonly who: string
}

export type Refused = "undeclared" | "too-large" | "no-page"

/** Where the events route hands an event (page-events.ts). */
export interface PageEventSink {
  accept(
    event: PageEvent,
  ): Promise<{ readonly accepted: true } | { readonly accepted: false; readonly reason: Refused }>
}

/** The names a config lets through, and whether "*" admits the rest. */
export function declaredNames(config: PageEventsConfig | undefined): {
  readonly names: ReadonlySet<string>
  readonly any: boolean
} {
  const names = new Set<string>()
  for (const rule of config?.forward ?? []) names.add(rule.name)
  for (const name of Object.keys(config?.deliver ?? {})) if (name !== "*") names.add(name)
  for (const name of Object.keys(config?.fields ?? {})) names.add(name)
  return { names, any: config?.deliver?.["*"] !== undefined }
}

function trim(
  value: unknown,
  fields?: Readonly<Record<string, number>>,
  depth = 0,
  limit = 500,
): unknown {
  if (typeof value === "string") return Array.from(value).slice(0, Math.max(0, limit)).join("")
  if (!value || typeof value !== "object") return value
  if (depth >= 4) return null
  if (Array.isArray(value))
    return value.slice(0, 50).map((item) => trim(item, undefined, depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      trim(item, undefined, depth + 1, fields && Object.hasOwn(fields, key) ? fields[key] : 500),
    ]),
  )
}
export const eventName = /^[a-z][a-z0-9_.-]{0,63}$/
export function validatedEvent(config: PageEventsConfig, name: string, data: unknown) {
  const { names, any } = declaredNames(config)
  if (!any && !names.has(name)) return { accepted: false, reason: "undeclared" } as const
  if (new TextEncoder().encode(JSON.stringify(data ?? null)).length > 8192)
    return { accepted: false, reason: "too-large" } as const
  return { accepted: true, data: trim(data ?? null, config.fields?.[name]) } as const
}
