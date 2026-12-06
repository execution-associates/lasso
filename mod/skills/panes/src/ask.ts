// Questions asked inline, the tui/prompt way: an agent writes <pane>/questions.json, this asks each
// question below the cursor, appends the answers to <pane>/answers.jsonl, and waits for the next
// set. The answers stay in the terminal's scrollback as a record.
import { appendFileSync, readFileSync, statSync } from "node:fs"
import {
  confirm,
  confirmPrompt,
  multiselect,
  multiselectPrompt,
  progress,
  select,
  selectPrompt,
  spinner,
  text,
  textPrompt,
} from "../vendor/tui/dist/prompt/prompt.js"
import { files } from "./paths.ts"

export interface Question {
  id: string
  type: "text" | "select" | "multiselect" | "confirm"
  message: string
  items?: (string | { value: string; label?: string })[]
  placeholder?: string
  default?: string | boolean | string[]
  /** A regex a text answer must match, and what to say when it doesn't. */
  pattern?: string
  hint?: string
  required?: boolean
}
export interface Questions {
  id: string
  questions: Question[]
  /** Shown once the answers are sent: a bar that fills over `seconds`, then `done`. */
  then?: { message: string; seconds?: number; done?: string }
}
export interface AnswerSet {
  set: string
  values: Record<string, unknown>
  cancelled: boolean
  at: string
}
export type Answer = string | readonly string[] | boolean | null

const itemsOf = (question: Question) =>
  (question.items ?? []).map((item) =>
    typeof item === "string"
      ? { value: item, label: item }
      : { value: item.value, label: item.label ?? item.value },
  )

/** The tui/prompt options for a question, the same for the live prompt and a test's. */
export function promptOptions(question: Question) {
  const pattern = question.pattern ? new RegExp(question.pattern) : null
  const given = typeof question.default === "string" ? question.default : undefined
  switch (question.type) {
    case "text":
      return {
        type: "text" as const,
        options: {
          message: question.message,
          placeholder: question.placeholder,
          defaultValue: given,
          validate: (value: string) =>
            pattern && !pattern.test(value) ? (question.hint ?? `Must match ${pattern}`) : null,
        },
      }
    case "select":
      return {
        type: "select" as const,
        options: { message: question.message, items: itemsOf(question), defaultValue: given },
      }
    case "multiselect":
      return {
        type: "multiselect" as const,
        options: {
          message: question.message,
          items: itemsOf(question),
          defaultValues: Array.isArray(question.default) ? question.default : [],
          required: question.required,
        },
      }
    case "confirm":
      return {
        type: "confirm" as const,
        options: {
          message: question.message,
          defaultValue: typeof question.default === "boolean" ? question.default : undefined,
        },
      }
    default:
      throw new Error(`unknown question type: ${String((question as { type: unknown }).type)}`)
  }
}

/** A question as a tui app: what `createTestApp` runs in the tests. */
export function promptApp(question: Question, done: (answer: Answer) => void) {
  const built = promptOptions(question)
  switch (built.type) {
    case "text":
      return textPrompt(built.options, done)
    case "select":
      return selectPrompt(built.options, done)
    case "multiselect":
      return multiselectPrompt(built.options, done)
    case "confirm":
      return confirmPrompt(built.options, done)
  }
}

/** Asks one question in the terminal; null when the person cancels (Esc, Ctrl+C). */
function ask(question: Question): Promise<Answer> {
  const built = promptOptions(question)
  switch (built.type) {
    case "text":
      return text(built.options)
    case "select":
      return select(built.options)
    case "multiselect":
      return multiselect(built.options)
    case "confirm":
      return confirm(built.options)
  }
}

/** Reads a questions file; throws on a file that is half written or not a question set. */
export function readQuestions(path: string): Questions {
  const set = JSON.parse(readFileSync(path, "utf8")) as Questions
  if (typeof set?.id !== "string" || !Array.isArray(set.questions)) {
    throw new Error("questions.json is {id, questions: [...]}")
  }
  for (const question of set.questions) {
    promptOptions(question)
  }
  return set
}

export function recordAnswers(path: string, answers: AnswerSet) {
  appendFileSync(path, `${JSON.stringify(answers)}\n`)
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Runs the ask pane for good: wait for a newer questions.json, ask it, record, repeat. */
export async function runAsk(dir: string) {
  const paths = files(dir)
  const mtime = () => {
    try {
      return statSync(paths.questions).mtimeMs
    } catch {
      return 0
    }
  }
  // A questions file already there when the pane starts is asked, unless it was answered.
  let seen = 0
  for (;;) {
    if (mtime() <= seen) {
      const waiting = spinner({ message: "Waiting for the agent's next question" })
      while (mtime() <= seen) {
        // oxlint-disable-next-line no-await-in-loop -- polling the file
        await pause(300)
      }
      waiting.stop("The agent asks:")
    }
    seen = mtime()
    let set: Questions
    try {
      set = readQuestions(paths.questions)
    } catch (error) {
      process.stdout.write(
        `questions.json: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      continue
    }
    const values: Record<string, unknown> = {}
    let cancelled = false
    for (const question of set.questions) {
      // oxlint-disable-next-line no-await-in-loop -- one question after another
      const answer = await ask(question)
      if (answer === null) {
        cancelled = true
        break
      }
      values[question.id] = answer
    }
    recordAnswers(paths.answers, { set: set.id, values, cancelled, at: new Date().toISOString() })
    if (cancelled) {
      process.stdout.write("Cancelled; the agent sees that.\n")
      continue
    }
    if (set.then) {
      const steps = Math.max(1, Math.round((set.then.seconds ?? 3) * 10))
      const bar = progress({ message: set.then.message, max: steps })
      for (let done = 1; done <= steps; done++) {
        // oxlint-disable-next-line no-await-in-loop -- the bar fills over its seconds
        await pause(100)
        bar.update(done)
      }
      bar.stop(set.then.done ?? "Done")
    }
  }
}
