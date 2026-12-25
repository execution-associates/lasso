// What is pushed into throne and where it goes (docs/development.md, "Pushes").
// A source is where it comes in: a webhook, which throne's jobs push to and which
// may be open to outside services too, or an MCP event.
// A route takes a source's items to a bot, an agent, Duet or a Claude project, or
// only looks at them. An item is one thing that came in, a delivery that item on one route.
import type { Decision, Verdict } from "../decisions/rules.ts"
import type { HookAuth } from "../jobs/store.ts"

export type SourceKind = "webhook" | "event"
export interface Source {
  readonly id: string
  readonly name: string
  readonly kind: SourceKind
  /** Whose it is: `you`, or `bot:<name>`, which sees and changes only its own. */
  readonly owner: string
  /** How a caller from outside proves itself; null for a webhook that is closed to the outside. */
  readonly auth: HookAuth | null
  /** An event's: its aggregate name and arguments. */
  readonly event: { readonly name: string; readonly arguments: Record<string, unknown> } | null
  readonly enabled: boolean
  readonly created: number
  readonly last: number | null
}

export type PushTarget =
  | { readonly kind: "bot"; readonly name: string; readonly id: string }
  | {
      readonly kind: "agent"
      readonly address: string
      readonly createdMs: number
      readonly program: string
      readonly owner: string
    }
  | { readonly kind: "duet"; readonly channel: string }
  /** A Claude project's coordinator, by the project's id; the name is for reading. */
  | { readonly kind: "project"; readonly id: string; readonly name: string }
  /** A job, by its id: each message is a run of it, with the items whole as its input. */
  | { readonly kind: "job"; readonly id: string; readonly name: string }

/** All of a route's conditions must hold. */
export interface Condition {
  /** `text`, `title`, `from`, `header:<name>`, `facts.<path>`, or a path in the item's data. */
  readonly field: string
  readonly op: "is" | "is_not" | "contains" | "matches" | "exists"
  /** `is` and `is_not` take several: any of them. */
  readonly value?: string | ReadonlyArray<string>
}

export type Outcome = "deliver" | "digest" | "log"
export interface Digest {
  /** `HH:MM`, each a time of day in `zone`. */
  readonly times: ReadonlyArray<string>
  readonly zone: string
}

/**
 * Items of one kind wait for each other and go together: those whose `by` field
 * is the same, once none has come for `quiet_seconds`, or `most_seconds` after
 * the first. One without the field waits for nothing.
 */
export interface Gather {
  readonly by: string
  readonly quiet_seconds: number
  readonly most_seconds: number
}

export interface Route {
  readonly id: string
  readonly source: string
  readonly name: string
  readonly target: PushTarget | null
  readonly filter: ReadonlyArray<Condition>
  readonly outcome: Outcome
  readonly digest: Digest | null
  /** A job's alone. */
  readonly gather: Gather | null
  /** What decides each item's outcome; null sends every one by `outcome`. */
  readonly decision: Decision | null
  /** `shadow` decides and records, and sends nothing. */
  readonly mode: "live" | "shadow"
  /** `pointer` sends the log id alone, never what came in. */
  readonly content: "inline" | "pointer"
  /** The person's own words on what to do with what arrives, said outside the marks around it. */
  readonly instructions: string | null
  readonly enabled: boolean
  readonly created: number
  /**
   * Set while throne holds it, another model having come behind its decision:
   * what waited up to this delivery waits on, and what comes after is only
   * watched, until the person lets it send.
   */
  readonly held_to: number | null
  /** Why throne turned it off or holds it, such as an agent that is gone. */
  readonly problem: string | null
}

/** One thing that came in. */
export interface PushItem {
  /** The source's own id for it: the same one again is taken once. */
  readonly id?: string | undefined
  readonly at?: number | undefined
  readonly from?: string | undefined
  readonly title?: string | undefined
  readonly text: string
  /** What the target is given in place of the text, which the log and a decision still have whole. */
  readonly note?: string | undefined
  readonly data?: unknown
  /** What the source knows of it, for conditions and decisions: `{"vip": true}`. */
  readonly facts?: Record<string, unknown> | undefined
  readonly headers?: Headers | undefined
}

/** What of an item a delivery keeps until it is delivered. */
export interface Payload {
  /** The source's own id for it: a job's alone, as are its data and facts once decided. */
  readonly id?: string
  readonly at: number
  readonly source: string
  readonly from?: string
  readonly title?: string
  readonly text: string
  readonly note?: string
  /** The rule its decision came to, which its target is told. */
  readonly why?: string
  /** Kept only while it is being decided. */
  readonly data?: unknown
  readonly facts?: Record<string, unknown>
  /** An exclusion of the log's matched it: no model outside is asked. */
  readonly excluded?: true
  /** Those its route's rules look at. */
  readonly headers?: Readonly<Record<string, string>>
}

export type DeliveryState =
  | "deciding"
  | "waiting"
  | "digest"
  | "delivered"
  | "logged"
  | "shadow"
  | "failed"

export interface Delivery {
  readonly id: number
  readonly route: string
  readonly entry: number | null
  readonly payload: Payload | null
  readonly state: DeliveryState
  readonly outcome: Outcome
  readonly due: number
  readonly lease_until: number
  readonly attempts: number
  readonly error: string | null
  readonly batch: string | null
  readonly created: number
  readonly settled: number | null
  readonly verdict: Verdict | null
}
