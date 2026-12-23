// How a route decides what becomes of an item: its rules in order, the first
// that holds. A rule looks at the item, at a decision model's answers, or at
// both; the model is asked when the first rule that needs it is reached, so an
// item a plain rule settles costs nothing.
import { badCondition, passes } from "../push/match.ts"
import { provesCaller } from "../push/store.ts"
import type { Condition, Outcome, PushItem } from "../push/model.ts"
import type { Answer, Decided, Question, Questions } from "./model.ts"

export interface AnswerTest {
  readonly question: string
  readonly at_least?: number
  readonly at_most?: number
  /** A choice's options: any of them. */
  readonly is?: ReadonlyArray<string>
  readonly confidence_at_most?: number
}
export interface Rule {
  readonly name?: string
  readonly item?: ReadonlyArray<Condition>
  readonly answers?: ReadonlyArray<AnswerTest>
  readonly outcome: Outcome
}
export interface Decision {
  /** By name; null is the default one. */
  readonly model: string | null
  readonly questions: Questions
  /** What the model should know beside the item: who people are, what matters. */
  readonly context: string
  readonly rules: ReadonlyArray<Rule>
  readonly otherwise: Outcome
}

/** What was decided and why, kept with the delivery. */
export interface Verdict {
  readonly outcome: Outcome
  /** The rule that held, or null when none did. */
  readonly rule: string | null
  readonly decided?: Decided
  /** Why the model did not answer. The item was delivered. */
  readonly unclassified?: string
}

const valueOf = (answer: Answer): number | undefined => answer.noul ?? answer.score

export function answerHolds(test: AnswerTest, answers: Decided["answers"]): boolean {
  const answer = answers[test.question]
  if (!answer) return false
  const value = valueOf(answer)
  return (
    (test.at_least === undefined || (value !== undefined && value >= test.at_least)) &&
    (test.at_most === undefined || (value !== undefined && value <= test.at_most)) &&
    (test.is === undefined || (answer.choice !== undefined && test.is.includes(answer.choice))) &&
    (test.confidence_at_most === undefined ||
      (answer.confidence !== undefined && answer.confidence <= test.confidence_at_most))
  )
}

const nameOf = (rule: Rule, at: number) => rule.name ?? `rule ${at + 1}`

export async function decideItem(
  item: PushItem,
  decision: Decision,
  ask: () => Promise<Decided>,
): Promise<Verdict> {
  let decided: Decided | undefined
  for (const [at, rule] of decision.rules.entries()) {
    if (!passes(item, rule.item ?? [])) continue
    if (rule.answers?.length) {
      if (!decided) {
        try {
          decided = await ask()
        } catch (error) {
          // What could not be judged is delivered, never put where nobody looks.
          return {
            outcome: "deliver",
            rule: null,
            unclassified: error instanceof Error ? error.message : String(error),
          }
        }
      }
      const { answers } = decided
      // Asked how sure it was, and not told: that is no answer.
      const unsure = rule.answers.find(
        (test) =>
          test.confidence_at_most !== undefined && answers[test.question]?.confidence === undefined,
      )
      if (unsure)
        return {
          outcome: "deliver",
          rule: null,
          decided,
          unclassified: `it did not say how sure it is of ${unsure.question}`,
        }
      if (!rule.answers.every((test) => answerHolds(test, answers))) continue
    }
    return {
      outcome: rule.outcome,
      rule: nameOf(rule, at),
      ...(decided === undefined ? {} : { decided }),
    }
  }
  return {
    outcome: decision.otherwise,
    rule: null,
    ...(decided === undefined ? {} : { decided }),
  }
}

/** Whether any rule looks at a model's answers. */
export const asksModel = (decision: Decision): boolean =>
  decision.rules.some((rule) => (rule.answers?.length ?? 0) > 0)

/** Why a decision cannot be kept, or undefined. */
export function badDecision(decision: Decision): string | undefined {
  const { questions, rules } = decision
  if (rules.length === 0) return "a decision has at least one rule"
  if (rules.length > 50) return "a decision has at most 50 rules"
  if (decision.context.length > 60_000) return "its context is at most 60000 characters"
  for (const [at, rule] of rules.entries()) {
    const name = nameOf(rule, at)
    if (!rule.item?.length && !rule.answers?.length) return `${name} looks at nothing`
    for (const condition of rule.item ?? []) {
      const bad = badCondition(condition)
      if (bad) return `${name}: ${bad}`
      if (
        condition.field.startsWith("header:") &&
        provesCaller.test(condition.field.slice(7).toLowerCase())
      )
        return `${name}: ${condition.field} proves the caller and is not kept: put it in the route's filter`
    }
    for (const test of rule.answers ?? []) {
      const question: Question | undefined = questions[test.question]
      if (!question) return `${name}: there is no question ${test.question}`
      if (question.type === "choice") {
        if (test.at_least !== undefined || test.at_most !== undefined)
          return `${name}: ${test.question} is a choice, tested with is`
        const odd = test.is?.find((one) => !Object.hasOwn(question.criteria, one))
        if (odd !== undefined) return `${name}: ${odd} is not an option of ${test.question}`
      } else if (question.type === "noul" && test.confidence_at_most !== undefined) {
        return `${name}: ${test.question} is yes or no, unsure when it is near 0.5: test it with at_least and at_most`
      } else if (test.is !== undefined) {
        return `${name}: ${test.question} is a number, tested with at_least and at_most`
      }
      if (
        test.at_least === undefined &&
        test.at_most === undefined &&
        !test.is?.length &&
        test.confidence_at_most === undefined
      )
        return `${name}: ${test.question} is tested against nothing`
    }
  }
  return undefined
}

/** What a decision model reads of an item. */
export const stateOf = (item: PushItem, context: string) => ({
  item: {
    title: item.title ?? null,
    from: item.from ?? null,
    at: item.at === undefined ? null : new Date(item.at).toISOString(),
    text: item.text.slice(0, 12_000),
    facts: item.facts ?? {},
  },
  ...(context.trim() === "" ? {} : { context }),
  now: new Date().toISOString(),
})
