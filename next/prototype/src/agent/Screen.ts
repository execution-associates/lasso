import { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import {
  asksTrust,
  attention,
  idOf,
  permissionOf,
  questionOf,
  questionsOf,
} from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import type { AgentDetail, Line } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { allAnswered } from "../now/Cards.ts"
import { cx } from "../ui/cx.ts"

const marks: Record<Line["kind"], string> = {
  prompt: ">",
  say: "●",
  tool: "●",
  out: "└",
  dim: "",
  ok: "└",
  err: "└",
}

/** Each kind's colours, in the theme's ANSI roles: the line, its mark, its text. */
const lineStyle: Record<
  Line["kind"],
  { readonly line: string; readonly mark: string; readonly text: string }
> = {
  prompt: { line: "mt-3 bg-hover py-1 pr-2", mark: "pl-2 text-muted", text: "text-strong" },
  say: { line: "mt-3", mark: "text-strong", text: "text-strong" },
  tool: { line: "mt-3", mark: "text-ansi-dim", text: "font-medium text-strong" },
  out: { line: "", mark: "pl-4 text-muted", text: "text-muted" },
  dim: { line: "text-muted", mark: "", text: "" },
  ok: { line: "", mark: "pl-4 text-ansi-green", text: "text-ansi-green" },
  err: { line: "", mark: "pl-4 text-muted", text: "text-ansi-red" },
}

/** A line with a mark: the mark in its own column, the text wrapping beside it. */
const lineClass = "tl flex gap-2"
const textClass = "tl-text min-w-0 flex-1"

const LineView = (h: Html.H<AppMessage>, line: Line, index: number) => {
  const style = lineStyle[line.kind]
  return marks[line.kind] === ""
    ? h.div
        .key(String(index))
        .class("tl-plain", `tl-${line.kind}`, "block", style.line)
        .children(line.text)
    : h.div
        .key(String(index))
        .class(lineClass, `tl-${line.kind}`, style.line)
        .children(
          h.span
            .class("tl-mark flex-none", style.mark)
            .attr("aria-hidden", "true")
            .children(marks[line.kind]),
          h.span.class(textClass, style.text).children(line.text),
        )
}

const inputs = new Map<string, ReturnType<typeof makeInput>>()
const makeInput = (address: string) => Html.ref(`Screen.input.${address}`, "input")

/**
 * A terminal's own prompt line, one per terminal, since an agent and its
 * splits are on screen together. "Type something.", a click on the terminal
 * and Split focus it.
 */
export const termInput = (address: string) => {
  const held = inputs.get(address)
  if (held) return held
  const made = makeInput(address)
  inputs.set(address, made)
  return made
}

type Option = {
  readonly label: string
  readonly message: AppMessage
  readonly on?: boolean
  readonly note?: string
}

/**
 * A dialog's option: one terminal line, inheriting the terminal's type. Its
 * 8px side padding is drawn outside the dialog's text column (the list sits
 * 8px out), so an option's text lines up with the title above it.
 */
const optionClass = (on: boolean) =>
  cx(
    "td-option block cursor-pointer px-2 py-px text-left whitespace-pre-wrap",
    "enabled:hover:bg-accent-tint enabled:hover:text-accent focus-visible:bg-accent-tint focus-visible:text-accent focus-visible:outline-offset-0",
    "disabled:cursor-default disabled:text-muted",
    on ? "td-option-on text-accent" : "text-ink",
  )

/** The dialog's box: the accent border Claude Code draws, 12px inside it, 8px between its parts. */
const dialogClass = "td mt-3 flex max-w-dialog flex-col gap-2 border border-accent px-3 pt-2 pb-3"

/** A dialog drawn as Claude Code draws it; each option is a focusable button. */
const Dialog = (
  h: Html.H<AppMessage>,
  title: string,
  body: ReadonlyArray<string>,
  options: ReadonlyArray<Option>,
) =>
  h.div.class("td-question flex flex-col").children(
    h.div.class("td-title font-medium text-strong").children(title),
    body.map((text, index) =>
      // With more than one line, the first is the thing asked about (a command, a folder): set on a fill.
      h.div
        .key(String(index))
        .class(
          "td-body text-ink",
          index === 0 && body.length > 1 ? "my-1 bg-fill px-2 py-px" : "mt-px",
        )
        .children(text),
    ),
    h.ol
      .class("td-options -mx-2 mt-1")
      .attr("aria-label", title)
      .children(
        options.map((option, index) =>
          h.li.key(String(index)).children(
            h.button
              .class(optionClass(option.on === true), "w-full")
              .attr("type", "button")
              .attr(
                "aria-pressed",
                option.on === undefined ? undefined : option.on ? "true" : "false",
              )
              .on("click", option.message)
              .children(
                h.span
                  .class("td-cursor inline-block w-4")
                  .attr("aria-hidden", "true")
                  .children(option.on ? "❯" : " "),
                `${index + 1}. ${option.label}`,
                option.note
                  ? h.span.class("td-note text-muted").children(` ${option.note}`)
                  : false,
              ),
          ),
        ),
      ),
  )

/**
 * AskUserQuestion as Claude Code draws it: each question's numbered options,
 * then "Type something." for an answer in words. One question answers on the
 * first pick; several are picked and sent with "Submit answers".
 */
const QuestionDialog = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const questions = questionsOf(model.world, terminal)
  const single = questions.length === 1 && !questions[0]!.multi
  const ready = allAnswered(model, id, questions.length)
  return h.div
    .class(dialogClass)
    .attr("role", "group")
    .attr("aria-label", "Claude Code asks")
    .children(
      questions.length > 1 &&
        h.div
          .class("td-tabs flex flex-wrap gap-x-4 gap-y-px border-b border-line pb-2 text-muted")
          .children(
            questions.map((question, q) =>
              h.span
                .key(String(q))
                .class(
                  "td-tab",
                  (model.picks[`${id}:${q}`]?.length ?? 0) > 0 && "td-tab-done text-strong",
                )
                .children(
                  `${(model.picks[`${id}:${q}`]?.length ?? 0) > 0 ? "[x]" : "[ ]"} ${question.header}`,
                ),
            ),
            h.span.class("td-tab").children("Submit"),
          ),
      questions.map((question, q) => {
        const picked = model.picks[`${id}:${q}`] ?? []
        const words = picked.filter((one) => !question.options.includes(one)).join(", ")
        return h.div.key(String(q)).children(
          Dialog(h, question.text, question.multi ? ["Pick any, then submit."] : [], [
            ...question.options.map((label, index) => ({
              label: question.multi ? `${picked.includes(label) ? "[x]" : "[ ]"} ${label}` : label,
              message: single
                ? AppMessage.AnsweredQuestion({ id, choice: index + 1 })
                : AppMessage.PickedOption({ id, q, option: label }),
              on: single ? index === 0 : picked.includes(label),
            })),
            {
              label: words !== "" ? `Type something: ${words}` : "Type something.",
              message: AppMessage.ChoseTypeSomething({ id, q }),
              on: words !== "",
            },
          ]),
        )
      }),
      !single &&
        h.button
          .class(optionClass(false), "td-submit -mx-2 border-t border-line pt-2")
          .attr("type", "button")
          .disabled(!ready)
          .on("click", AppMessage.SubmittedAnswers({ id }))
          .children(ready ? "Submit answers" : "Submit answers (answer each question first)"),
    )
}

/** A folder as a shell prompt shows it: home as ~, and only the last part of a deep path. */
const shortPath = (cwd: string | null): string => {
  const path = (cwd ?? "~").replace(/^\/home\/stephan/, "~")
  const parts = path.split("/")
  return parts.length > 3 ? `~/…/${parts.at(-1)}` : path
}

const verbs = ["Percolating", "Reticulating", "Considering", "Brewing", "Pondering"]

/**
 * A terminal, drawn as text: Claude Code's banner, the conversation, the
 * dialog it is blocked on, and its own prompt line at the foot, which is
 * where the person types. It scrolls from its foot, so the newest line and
 * an open dialog are in view on open, and it wraps inside its box. The real
 * app mounts xterm here (terminal/TerminalPane.ts).
 */
export const Screen = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  detail: AgentDetail | undefined,
  /** A child's pane: a step smaller, nearer its strip. */
  pane = false,
) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  const question = questionOf(terminal)
  const permission = permissionOf(terminal)
  const trust = asksTrust(terminal)
  const shell = terminal.program !== "claude"
  /** A command such as a test watcher takes no prompt line; a shell does. */
  const command = shell && terminal.program !== "bash"
  const since = terminal.statusMs ?? model.now
  const draftKey = `agent:${id}`
  const draft = draftOf(model, draftKey)
  const branch = terminal.labels["lasso.branch"]
  const asked =
    model.answering?.id === id ? questionsOf(model.world, terminal)[model.answering.q] : undefined
  const verb = verbs[Math.floor((model.now - since) / 11000) % verbs.length] ?? "Working"
  const prompt = h.form
    .class(
      "tp",
      shell
        ? "tp-shell border-b border-transparent focus-within:border-accent"
        : "mt-3 border-y border-line py-1 focus-within:border-accent",
    )
    .on("submit", AppMessage.SentToAgent({ id }), { preventDefault: true })
    .children(
      asked
        ? h.div.class("tp-answering pb-px text-12 text-accent").children(`Answering: ${asked.text}`)
        : false,
      h.div.class("tp-row flex items-baseline gap-2").children(
        h.span
          .class("tp-mark flex-none", shell ? "text-strong" : "text-muted")
          .attr("aria-hidden", "true")
          .children(shell ? `stephan@titan:${shortPath(terminal.cwd)}$` : ">"),
        h.input
          .ref(termInput(terminal.address))
          .class(
            "tp-field min-w-0 flex-1 border-0 bg-transparent py-px text-strong placeholder:text-muted focus:outline-none",
          )
          .attr("type", "text")
          .attr("aria-label", asked ? `Answer: ${asked.text}` : `Type to ${terminal.title}`)
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .attr("placeholder", asked ? "Your answer, then Enter" : shell ? "" : "Type, then Enter")
          .value(draft)
          .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: draftKey, value })),
      ),
    )
  return h.div
    .class("term flex min-h-0 min-w-0 flex-1 cursor-text flex-col bg-stage")
    .attr("role", "region")
    .attr("aria-label", `Terminal of ${terminal.title}`)
    .on("click", AppMessage.FocusedTerminal({ address: terminal.address }))
    .children(
      h.div
        .class(
          "term-scroll flex min-h-0 flex-1 flex-col-reverse overflow-x-hidden overflow-y-auto px-page pb-2 font-mono text-ink whitespace-pre-wrap wrap-anywhere",
          pane ? "pt-2 text-12" : "pt-3 text-13",
        )
        .attr("role", "log")
        .children(
          // column-reverse over one block: the box opens at its foot.
          h.div.class("term-inner min-w-0").children(
            shell
              ? [
                  ...(detail?.screen ?? []).map((line, index) => LineView(h, line, index)),
                  command
                    ? h.div
                        .class("tl-plain tl-faint block text-muted")
                        .children(
                          `Watching for changes · last run ${elapsed((model.now - (terminal.createdMs ?? model.now)) % 47000)} ago`,
                        )
                    : prompt,
                ]
              : [
                  h.div
                    .class("tb mb-3 max-w-prose border border-input px-3 py-1")
                    .children(
                      h.div
                        .class("tb-title text-strong")
                        .children(
                          h.span.attr("aria-hidden", "true").children("✻ "),
                          "Welcome to Claude Code",
                        ),
                      h.div
                        .class("tb-line text-12 text-muted")
                        .children(`cwd: ${terminal.cwd ?? "~"}`),
                    ),
                  ...(detail?.screen ?? []).map((line, index) => LineView(h, line, index)),
                  question && QuestionDialog(h, model, terminal),
                  permission &&
                    h.div
                      .class(dialogClass)
                      .attr("role", "group")
                      .attr("aria-label", "Claude Code asks")
                      .children(
                        Dialog(
                          h,
                          "Bash command",
                          [permission.replace(/^Bash\((.*)\)$/s, "$1"), "Do you want to proceed?"],
                          [
                            {
                              label: "Yes",
                              message: AppMessage.AllowedPermission({ id }),
                              on: true,
                            },
                            {
                              label: "No, and tell Claude what to do differently",
                              message: AppMessage.DeniedPermission({ id }),
                            },
                          ],
                        ),
                      ),
                  trust &&
                    h.div
                      .class(dialogClass)
                      .attr("role", "group")
                      .attr("aria-label", "Claude Code asks")
                      .children(
                        Dialog(
                          h,
                          "Do you trust the files in this folder?",
                          [terminal.cwd ?? "", "Claude Code may read, write or run files here."],
                          [
                            {
                              label: "Yes, proceed",
                              message: AppMessage.TrustedFolder({ id }),
                              on: true,
                            },
                            { label: "No, exit", message: AppMessage.DeclinedTrust({ id }) },
                          ],
                        ),
                      ),
                  kind === "working" &&
                    h.div
                      .class(lineClass, "tl-spin mt-3")
                      .children(
                        h.span
                          .class("tl-mark tl-star flex-none text-ansi-magenta")
                          .attr("aria-hidden", "true")
                          .children("✻"),
                        h.span
                          .class(textClass)
                          .children(
                            `${verb}… `,
                            h.span
                              .class("tl-faint text-muted")
                              .children(`(${elapsed(model.now - since)} · esc to interrupt)`),
                          ),
                      ),
                  prompt,
                  h.div
                    .class("ts flex flex-wrap gap-x-6 gap-y-px pt-1 text-11 text-muted")
                    .children(
                      h.span.children(detail?.model ?? "claude"),
                      branch ? h.span.children(branch) : false,
                      h.span.children(kind === "working" ? "esc to interrupt" : "? for shortcuts"),
                    ),
                ],
          ),
        ),
    )
}
