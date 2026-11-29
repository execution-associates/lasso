# Spike: answering Claude Code's dialogs with keys

Measured on 2026-11-28 in the lasso-next sandbox: Claude Code 2.1.332 in
herdr-core 0.1.15 terminals, run with `--strict-mcp-config` on DeepSeek's
Anthropic-format endpoint (a throwaway session in `~/cc-test` with no
connectors), driven with `hc keys` and `hc send --force`, then through a lasso
in the sandbox (`/api/answers`, `/api/answer`, `/api/permission`). The code is
`packages/server/src/dialogs.ts`.

## Status and transcript

- herdr-core's status while a question dialog is up is
  `{state: blocked, kind: question, msg: "answer: <first question> (<a> · <b>)"}`
  and stays the first question's while the person moves through the others.
- The AskUserQuestion `tool_use` (every question, header, option labels and
  `multiSelect`) is already in the session's JSONL while the dialog is on
  screen, so lasso reads the questions from there.
- `~/.claude/sessions/<pid>.json` holds `sessionId` and `cwd` for each Claude
  Code process; herdr-core's `foreground.pid` is that process.
- A permission's status is `{kind: permission, msg: "approve Bash: <command>"}`.

## Keys

- Keys sent in one call were dropped (`down down` moved once): one key a call,
  with a pause.
- Single select: an option's number picks it and moves to the next question.
  The row after the options, `Type something.`, takes the person's words: its
  number focuses the field; pasting the words and Enter (`terminal.send` with
  `force`) records them and moves on.
- Multi select: an option's number toggles it. Typing into the
  `Type something` row ticks it, and Enter toggles it, so after a paste and
  herdr-core's Enter the row reads `[ ] <words>`; one more Enter ticks it.
  Pressing the row's number before typing ticks it first and the paste's Enter
  unticks it, so lasso moves to the row with Down instead. Right moves to the
  next question from an option row; from the words row Tab reaches `Next` (or
  `Submit`) and Enter presses it.
- A dialog of several questions, or of one multi-select question, ends on a
  review tab (`Review your answers`) whose first row, `Submit answers`, is
  pressed with 1. One single-select question has no review: its answer submits.
- Permission: `1` is Yes (once). `No` is numbered by the dialog (4 with the
  auto-mode row, 3 without), so lasso reads it off the screen; Esc otherwise.
  Denying ends the turn ("Interrupted · What should Claude do instead?").
- A three-question dialog (single, multi with two ticks and own words, single
  in own words) took 15.7 s through `/api/answers`: herdr-core holds each key
  and paste until the terminal has been quiet.

## Sending

`terminal.send` pastes the text and presses Enter. A 41-line message arrived
as one user turn, wrapped by Claude Code in `<pasted_content>`.
