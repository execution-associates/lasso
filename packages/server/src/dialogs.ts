// Answering Claude Code's dialogs from outside the terminal: a question
// dialog (AskUserQuestion: up to four questions, each single or multi-select,
// each with a "Type something" row for the person's own words) and a
// permission dialog. Each answer is the keys a person would press, one key a
// call with a pause between: keys sent together were seen to be dropped.
//
// What was seen in Claude Code 2.1.332 (docs/spikes/dialog-keys.md):
// - Single select: an option's number picks it and moves on. The row after the
//   options ("Type something.") takes the person's words: its number focuses
//   the field, the words are pasted, Enter records them and moves on.
// - Multi select: an option's number toggles it. Typing into the "Type
//   something" row ticks it, and Enter toggles it, so after the words and
//   herdr-core's Enter the row is unticked and one more Enter ticks it. Right
//   moves to the next question from an option row; from the words row, Tab
//   reaches "Next" (or "Submit") and Enter presses it.
// - A dialog of several questions, or of one multi-select question, ends on a
//   review tab, whose first row ("Submit answers") is pressed with 1. A single
//   single-select question has no review.
// - Permission: 1 is "Yes" (once). "No" is the row whose label is No; its
//   number varies with the dialog, so it is read off the screen.
import type { DialogQuestion } from "@lasso/protocol"

export interface DialogDeps {
  readonly keys: (key: string) => Promise<void>
  /** Pastes text and presses Enter, even while the program is blocked. */
  readonly paste: (text: string) => Promise<void>
  /** The screen as text. */
  readonly screen: () => Promise<string>
  readonly sleep?: (ms: number) => Promise<void>
}

export class DialogError extends Error {}

const pause = (deps: DialogDeps, ms: number) =>
  (deps.sleep ?? ((wait) => new Promise((resolve) => setTimeout(resolve, wait))))(ms)

/** How long after each key the dialog is given to draw its next state. */
const settleMs = 450

async function press(deps: DialogDeps, key: string): Promise<void> {
  await deps.keys(key)
  await pause(deps, settleMs)
}

/**
 * Checks answers against the dialog's questions: one per question, a single
 * select gets one option or the person's words, a multi select any of its
 * options and at most one entry of the person's own.
 */
export function checkAnswers(
  questions: ReadonlyArray<DialogQuestion>,
  answers: ReadonlyArray<ReadonlyArray<string>>,
): void {
  if (answers.length !== questions.length) {
    throw new DialogError(`the dialog asks ${questions.length} question(s), not ${answers.length}`)
  }
  questions.forEach((question, q) => {
    const answer = (answers[q] ?? []).map((one) => one.trim()).filter((one) => one !== "")
    if (answer.length === 0) throw new DialogError(`question ${q + 1} has no answer`)
    const own = answer.filter((one) => !question.options.includes(one))
    if (!question.multi && answer.length !== 1) {
      throw new DialogError(`question ${q + 1} takes one answer`)
    }
    if (own.length > 1) throw new DialogError(`question ${q + 1} takes one answer in words`)
    if (own.some((one) => one.includes("\n"))) {
      throw new DialogError("an answer in words is one line")
    }
  })
}

/** Answers every question of a question dialog and submits it. */
export async function answerDialog(
  deps: DialogDeps,
  questions: ReadonlyArray<DialogQuestion>,
  answers: ReadonlyArray<ReadonlyArray<string>>,
): Promise<void> {
  checkAnswers(questions, answers)
  for (const [q, question] of questions.entries()) {
    const answer = (answers[q] ?? []).map((one) => one.trim()).filter((one) => one !== "")
    const words = answer.find((one) => !question.options.includes(one))
    const own = question.options.length + 1
    if (!question.multi) {
      if (words === undefined) {
        await press(deps, String(question.options.indexOf(answer[0] as string) + 1))
      } else {
        await press(deps, String(own))
        await deps.paste(words)
        await pause(deps, settleMs)
      }
      continue
    }
    let cursor = 1
    for (const label of answer) {
      const at = question.options.indexOf(label)
      if (at < 0) continue
      await press(deps, String(at + 1))
      cursor = at + 1
    }
    if (words === undefined) {
      await press(deps, "right")
      continue
    }
    // Moved to, not pressed: its number would tick it before the words do.
    for (; cursor < own; cursor++) await press(deps, "down")
    await deps.paste(words)
    await pause(deps, settleMs)
    if (!ownRowTicked(await deps.screen(), own)) await press(deps, "enter")
    await press(deps, "tab")
    await press(deps, "enter")
  }
  if (questions.length > 1 || questions[0]?.multi) await press(deps, "1")
}

/** Whether the screen shows the dialog's words row (`4. [✔] …`) ticked. */
export function ownRowTicked(screen: string, row: number): boolean {
  const lines = screen
    .split("\n")
    .filter((line) => new RegExp(`^\\s*❯?\\s*${row}\\. \\[`).test(line))
  return lines.at(-1)?.includes("[✔]") ?? false
}

/** The person's own words for a dialog's one single-select question. */
export async function answerInWords(
  deps: DialogDeps,
  options: number,
  words: string,
): Promise<void> {
  if (words.trim() === "" || words.includes("\n")) {
    throw new DialogError("an answer in words is one line of text")
  }
  await press(deps, String(options + 1))
  await deps.paste(words.trim())
}

/** The number of a permission dialog's "No" row, read off its screen. */
export function denyRow(screen: string): string | undefined {
  const rows = [...screen.matchAll(/^\s*❯?\s*(\d)\.\s+No\b/gm)]
  return rows.at(-1)?.[1]
}

/** Allows once ("Yes") or denies ("No", else Esc) a permission dialog. */
export async function answerPermission(deps: DialogDeps, allow: boolean): Promise<void> {
  if (allow) {
    await deps.keys("1")
    return
  }
  await deps.keys(denyRow(await deps.screen()) ?? "esc")
}
