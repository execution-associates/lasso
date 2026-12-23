// Decision models: a state and typed questions in, a probability for every
// answer out, in a few hundred milliseconds. One shape of question and answer
// here, whoever serves it (systemone.ts, google.ts).

export type Question =
  /** Yes or no: the answer is how likely yes is. */
  | {
      readonly type: "noul"
      readonly instructions: string
      readonly criteria?: { readonly true?: string; readonly false?: string }
    }
  /** One of named options. */
  | {
      readonly type: "choice"
      readonly instructions: string
      readonly criteria: Readonly<Record<string, string>>
    }
  /** Where on an ordered scale, lowest first, counted from 0. */
  | {
      readonly type: "score"
      readonly instructions: string
      readonly criteria: ReadonlyArray<string>
    }
export type Questions = Readonly<Record<string, Question>>

export interface Answer {
  readonly type: Question["type"]
  readonly noul?: number
  readonly choice?: string
  readonly score?: number
  readonly probabilities?: Readonly<Record<string, number>>
  /** As its provider works it out: not comparable between providers. */
  readonly confidence?: number
}
export interface Decided {
  /** The version that answered, when the provider says. */
  readonly model: string
  readonly answers: Readonly<Record<string, Answer>>
  readonly input_tokens: number | null
  readonly ms: number
}

export const providers = ["typesafe", "cloudflare", "google", "systemone"] as const
export type ProviderKind = (typeof providers)[number]
export interface DecisionModel {
  /** What routes and jobs call it. */
  readonly name: string
  readonly provider: ProviderKind
  readonly model: string
  /** A reference: `op://…`, `env:NAME`, or `secret:NAME` for one in Settings › Secrets. */
  readonly key: string
  /** Cloudflare's account. */
  readonly account?: string
  /** A System One server of one's own. */
  readonly url?: string
  readonly timeout_ms?: number
}

/** What each provider takes; past it a request is refused, so a route is checked as it is saved. */
export const limits: Readonly<Record<ProviderKind, { questions: number; levels: number }>> = {
  typesafe: { questions: 256, levels: 10 },
  cloudflare: { questions: 64, levels: 10 },
  google: { questions: 1000, levels: 255 },
  systemone: { questions: 64, levels: 10 },
}

export class DecisionError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message)
  }
}

export interface Wire {
  request(
    model: DecisionModel,
    key: string,
    state: unknown,
    questions: Questions,
  ): { url: string; headers: Record<string, string>; body: unknown }
  answer(body: unknown): {
    model?: string
    answers: Record<string, unknown>
    input_tokens: number | null
  }
}

export const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
export const tokens = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

/** Why the questions cannot be asked of `provider`, or undefined. */
export function badQuestions(questions: Questions, provider: ProviderKind): string | undefined {
  const entries = Object.entries(questions)
  const most = limits[provider]
  if (entries.length === 0) return "there is no question"
  if (JSON.stringify(questions).length > 100_000) return "the questions are too long"
  if (entries.length > most.questions)
    return `${provider} takes at most ${most.questions} questions at once`
  for (const [id, one] of entries) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return `${id}: a question's id is letters, digits, _ and -, at most 64`
    if (one.instructions.trim() === "") return `${id} asks nothing`
    if (JSON.stringify(one).length > 20_000) return `${id} is longer than a question need be`
    if (one.type === "choice") {
      const options = Object.keys(one.criteria).length
      if (options < 2 || options > 255) return `${id} has 2 to 255 options`
    }
    if (one.type === "score" && (one.criteria.length < 2 || one.criteria.length > most.levels))
      return `${id} has 2 to ${most.levels} levels`
  }
  return undefined
}

const fraction = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1

/** An answer checked against its question. A missing or odd one is no answer at all. */
export function checked(id: string, question: Question, given: unknown): Answer {
  const one = record(given)
  const odd = () => new DecisionError(`it did not answer ${id}`)
  const rest = {
    ...(fraction(one.confidence) ? { confidence: one.confidence } : {}),
    ...(one.probabilities === undefined
      ? {}
      : { probabilities: record(one.probabilities) as Record<string, number> }),
  }
  switch (question.type) {
    case "noul":
      if (!fraction(one.noul)) throw odd()
      return { type: "noul", noul: one.noul, ...rest }
    case "choice":
      if (typeof one.choice !== "string" || !Object.hasOwn(question.criteria, one.choice))
        throw odd()
      return { type: "choice", choice: one.choice, ...rest }
    case "score":
      if (typeof one.score !== "number" || !Number.isFinite(one.score)) throw odd()
      return { type: "score", score: one.score, ...rest }
  }
}
