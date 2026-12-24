// Asking a decision model, and which there are to ask (Settings › Models ›
// Decision models): one row in `kv`, the keys references that are read when a
// request needs them.
import type { Db } from "@throne/chat-server/pg"
import { google } from "./google.ts"
import {
  badQuestions,
  checked,
  type Decided,
  DecisionError,
  type DecisionModel,
  providers,
  type Questions,
  record,
} from "./model.ts"
import { systemOne } from "./systemone.ts"

export interface DecisionSettings {
  readonly models: ReadonlyArray<DecisionModel>
  /** The one asked when none is named. */
  readonly default: string | null
}
/** The longest a key is waited for. */
const keyMs = 10_000
const none: DecisionSettings = { models: [], default: null }
const row = "decision_models"
const lastRow = "decision_models_last"
const nameRule = /^[a-z0-9][a-z0-9.-]{0,40}$/
const keyRule = /^(op:\/\/[^/\r\n]+\/[^/\r\n]+\/[^\r\n]+|(?:env|secret):[A-Za-z_][A-Za-z0-9_]*)$/

export function validModel(given: DecisionModel): DecisionModel {
  const wrong = (why: string) => new DecisionError(`${given.name || "a decision model"}: ${why}`)
  if (!nameRule.test(given.name))
    throw wrong("a name is lower-case letters, digits, dots and hyphens")
  if (!providers.includes(given.provider)) throw wrong("not a provider throne knows")
  if (!/^\S{1,200}$/.test(given.model)) throw wrong("its model is a name with no spaces")
  if (!keyRule.test(given.key))
    throw wrong("its key is a reference, op://vault/item/field, secret:NAME or env:NAME")
  if (given.provider === "cloudflare" && !/^[a-f0-9]{32}$/i.test(given.account ?? ""))
    throw wrong("Cloudflare needs an account id")
  // What is in throne's own environment goes to the providers it knows, or stays on this machine.
  if (given.provider === "systemone" && given.key.startsWith("env:")) {
    const host = URL.parse(given.url ?? "")?.hostname ?? ""
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host))
      throw wrong("its key is a secret of yours, secret:NAME or op://…")
  }
  if (given.provider === "systemone") {
    const url = URL.parse(given.url ?? "")
    const local = url && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    if (!url || url.username || url.password || (url.protocol !== "https:" && !local))
      throw wrong("its address is https, or http on this machine")
  }
  const timeout = given.timeout_ms
  if (
    timeout !== undefined &&
    (!Number.isSafeInteger(timeout) || timeout < 200 || timeout > 60_000)
  )
    throw wrong("it is given 200 to 60000 ms")
  return {
    name: given.name,
    provider: given.provider,
    model: given.model,
    key: given.key,
    ...(given.provider === "cloudflare" ? { account: given.account! } : {}),
    ...(given.provider === "systemone" ? { url: given.url! } : {}),
    ...(timeout === undefined ? {} : { timeout_ms: timeout }),
  }
}

const served = (settings: DecisionSettings, name: string | null) => {
  const one = settings.models.find((held) => held.name === name)
  return one && JSON.stringify([one.provider, one.model, one.url, one.account])
}
/** What each name last answered with, `""` the default: a model taken away and another put in its place is another. */
type Last = Readonly<Record<string, string>>
const lastOf = (settings: DecisionSettings): Last =>
  Object.fromEntries(
    ["", ...settings.models.map((one) => one.name)].flatMap((name) => {
      const by = served(settings, name === "" ? settings.default : name)
      return by === undefined ? [] : [[name, by]]
    }),
  )

export class Decisions {
  private readonly keys = new Map<string, { value: string; at: number }>()
  private readonly unread = new Map<string, { why: string; at: number }>()

  constructor(
    private readonly db: Db,
    private readonly resolve: (reference: string) => Promise<string>,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async settings(): Promise<DecisionSettings> {
    const found = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key=?", row)
    return found ? { ...none, ...(JSON.parse(found.value) as DecisionSettings) } : none
  }

  /**
   * One change to what there is now, so two made at once do not undo each
   * other. `moved` is told, in the same transaction, of the names (null for
   * the default) another model answers to than last did: numbers set for one
   * do not hold for it.
   */
  change(
    edit: (was: DecisionSettings) => DecisionSettings,
    moved: (names: ReadonlyArray<string | null>) => Promise<unknown>,
  ): Promise<DecisionSettings> {
    return this.db.tx(async () => {
      const was = await this.settings()
      const kept = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key=?", lastRow)
      const before: Last = { ...(kept ? (JSON.parse(kept.value) as Last) : {}), ...lastOf(was) }
      const now = await this.save(edit(was))
      const after = lastOf(now)
      await this.put(lastRow, { ...before, ...after })
      await moved(
        Object.entries(after)
          .filter(([name, by]) => before[name] !== undefined && before[name] !== by)
          .map(([name]) => (name === "" ? null : name)),
      )
      return now
    })
  }

  private put(key: string, value: unknown) {
    return this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(value),
    )
  }

  async save(given: DecisionSettings): Promise<DecisionSettings> {
    const models = given.models.map(validModel)
    const names = new Set(models.map((one) => one.name))
    if (names.size !== models.length) throw new DecisionError("two decision models share a name")
    if (given.default !== null && !names.has(given.default))
      throw new DecisionError(`there is no decision model ${given.default}`)
    const next = { models, default: given.default ?? models[0]?.name ?? null }
    await this.put(row, next)
    this.keys.clear()
    this.unread.clear()
    return next
  }

  /** By name, or the default. */
  async model(name?: string | null): Promise<DecisionModel> {
    const { models, default: usual } = await this.settings()
    const wanted = name ?? usual
    const found = models.find((one) => one.name === wanted)
    if (!found)
      throw new DecisionError(
        wanted === null
          ? "no decision model is set up (Settings › Models › Decision models)"
          : `there is no decision model ${wanted}`,
      )
    return found
  }

  private async key(model: DecisionModel): Promise<string> {
    const held = this.keys.get(model.key)
    if (held && Date.now() - held.at < 600_000) return held.value
    // One that cannot be read is not asked for again with every item.
    const failed = this.unread.get(model.key)
    if (failed && Date.now() - failed.at < 60_000) throw new DecisionError(failed.why)
    let value: string
    try {
      value = (
        await Promise.race([
          this.resolve(model.key),
          Bun.sleep(keyMs).then(() => Promise.reject(new Error("it took too long to read"))),
        ])
      ).trim()
      if (value === "") throw new Error("it is empty")
    } catch (error) {
      const why = `${model.name}: its key: ${error instanceof Error ? error.message : String(error)}`
      this.unread.set(model.key, { why, at: Date.now() })
      throw new DecisionError(why)
    }
    this.keys.set(model.key, { value, at: Date.now() })
    return value
  }

  /** Every question answered, or an error: never some of them. */
  async decide(input: {
    readonly state: unknown
    readonly questions: Questions
    readonly model?: string | null | undefined
  }): Promise<Decided> {
    const model = await this.model(input.model)
    const bad = badQuestions(input.questions, model.provider)
    if (bad) throw new DecisionError(bad)
    const wire = model.provider === "google" ? google : systemOne
    const key = await this.key(model)
    const { url, headers, body } = wire.request(model, key, input.state, input.questions)
    const started = performance.now()
    const deadline = started + 2 * (model.timeout_ms ?? 5000)
    for (let tried = 1; ; tried++) {
      try {
        const left = deadline - performance.now()
        const answer = await this.once(url, headers, body, Math.min(model.timeout_ms ?? 5000, left))
        const read = wire.answer(answer)
        return {
          model: read.model ?? model.model,
          answers: Object.fromEntries(
            Object.entries(input.questions).map(([id, question]) => [
              id,
              checked(id, question, read.answers[id]),
            ]),
          ),
          input_tokens: read.input_tokens,
          ms: Math.round(performance.now() - started),
        }
      } catch (error) {
        const again = error instanceof DecisionError && error.retryable && tried < 3
        const wait = 150 * 2 ** tried
        if (!again || performance.now() + wait + 200 > deadline)
          // A server may repeat what it was sent: the key is never in what is kept.
          throw new DecisionError(
            `${model.name}: ${error instanceof Error ? error.message : String(error)}`
              .replaceAll(key, "[key]")
              .replace(/\p{Surrogate}/gu, ""),
          )
        await Bun.sleep(wait)
      }
    }
  }

  private async once(
    url: string,
    headers: Record<string, string>,
    body: unknown,
    timeout: number,
  ): Promise<unknown> {
    let answer: Response
    try {
      answer = await this.fetchFn(url, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.max(1, timeout)),
      })
    } catch (error) {
      const late = error instanceof Error && error.name === "TimeoutError"
      throw new DecisionError(late ? "it took too long" : "it could not be reached", true)
    }
    const text = await answer.text()
    if (!answer.ok) {
      if (answer.status === 401 || answer.status === 403) this.keys.clear()
      throw new DecisionError(
        `HTTP ${answer.status}: ${why(text)}`,
        answer.status === 429 || answer.status >= 500,
      )
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new DecisionError("it answered with something that is not JSON")
    }
  }
}

/** A refusal in the provider's words: `{detail}`, `{error: {message}}` or `{errors: [{message}]}`. */
function why(text: string): string {
  try {
    const body = record(JSON.parse(text))
    const first = Array.isArray(body.errors) ? record(body.errors[0]) : {}
    const said = record(body.error).message ?? first.message ?? body.detail ?? text
    return (typeof said === "string" ? said : JSON.stringify(said)).slice(0, 300)
  } catch {
    return text.slice(0, 300)
  }
}
