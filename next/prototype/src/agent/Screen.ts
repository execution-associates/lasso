import { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import { asksTrust, attention, idOf, permissionOf, questionOf, questionsOf } from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import type { AgentDetail, Line } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { allAnswered } from "../now/Cards.ts"

const marks: Record<Line["kind"], string> = {
  prompt: ">",
  say: "●",
  tool: "●",
  out: "└",
  dim: "",
  ok: "└",
  err: "└",
}

const LineView = (h: Html.H<AppMessage>, line: Line, index: number) =>
  marks[line.kind] === ""
    ? h.div.key(String(index)).class("tl-plain", `tl-${line.kind}`).children(line.text)
    : h.div
        .key(String(index))
        .class("tl", `tl-${line.kind}`)
        .children(
          h.span.class("tl-mark").attr("aria-hidden", "true").children(marks[line.kind]),
          h.span.class("tl-text").children(line.text),
        )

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

type Option = { readonly label: string; readonly message: AppMessage; readonly on?: boolean; readonly note?: string }

/** A dialog drawn as Claude Code draws it; each option is a focusable button. */
const Dialog = (h: Html.H<AppMessage>, title: string, body: ReadonlyArray<string>, options: ReadonlyArray<Option>) =>
  h.div.class("td-question").children(
    h.div.class("td-title").children(title),
    body.map((text, index) => h.div.key(String(index)).class("td-body").children(text)),
    h.ol.class("td-options").attr("aria-label", title).children(
      options.map((option, index) =>
        h.li.key(String(index)).children(
          h.button
            .class("td-option", option.on && "td-option-on")
            .attr("type", "button")
            .attr("aria-pressed", option.on === undefined ? undefined : option.on ? "true" : "false")
            .on("click", option.message)
            .children(
              h.span.class("td-cursor").attr("aria-hidden", "true").children(option.on ? "❯" : " "),
              `${index + 1}. ${option.label}`,
              option.note ? h.span.class("td-note").children(` ${option.note}`) : false,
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
  return h.div.class("td").attr("role", "group").attr("aria-label", "Claude Code asks").children(
    questions.length > 1 &&
      h.div.class("td-tabs").children(
        questions.map((question, q) =>
          h.span
            .key(String(q))
            .class("td-tab", (model.picks[`${id}:${q}`]?.length ?? 0) > 0 && "td-tab-done")
            .children(`${(model.picks[`${id}:${q}`]?.length ?? 0) > 0 ? "[x]" : "[ ]"} ${question.header}`),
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
        .class("td-option td-submit")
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
export const Screen = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, detail: AgentDetail | undefined) => {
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
  const asked = model.answering?.id === id ? questionsOf(model.world, terminal)[model.answering.q] : undefined
  const verb = verbs[Math.floor((model.now - since) / 11000) % verbs.length] ?? "Working"
  const prompt = h.form
    .class("tp", shell && "tp-shell")
    .on("submit", AppMessage.SentToAgent({ id }), { preventDefault: true })
    .children(
      asked ? h.div.class("tp-answering").children(`Answering: ${asked.text}`) : false,
      h.div.class("tp-row").children(
        h.span
          .class("tp-mark")
          .attr("aria-hidden", "true")
          .children(shell ? `stephan@titan:${shortPath(terminal.cwd)}$` : ">"),
        h.input
          .ref(termInput(terminal.address))
          .class("tp-field")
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
    .class("term")
    .attr("role", "region")
    .attr("aria-label", `Terminal of ${terminal.title}`)
    .on("click", AppMessage.FocusedTerminal({ address: terminal.address }))
    .children(
      h.div.class("term-scroll").attr("role", "log").children(
        // column-reverse over one block: the box opens at its foot.
        h.div.class("term-inner").children(
          shell
            ? [
                ...(detail?.screen ?? []).map((line, index) => LineView(h, line, index)),
                command
                  ? h.div.class("tl-plain tl-faint").children(
                      `Watching for changes · last run ${elapsed((model.now - (terminal.createdMs ?? model.now)) % 47000)} ago`,
                    )
                  : prompt,
              ]
            : [
                h.div.class("tb").children(
                  h.div.class("tb-title").children(h.span.attr("aria-hidden", "true").children("✻ "), "Welcome to Claude Code"),
                  h.div.class("tb-line").children(`cwd: ${terminal.cwd ?? "~"}`),
                ),
                ...(detail?.screen ?? []).map((line, index) => LineView(h, line, index)),
                question && QuestionDialog(h, model, terminal),
                permission &&
                  h.div.class("td").attr("role", "group").attr("aria-label", "Claude Code asks").children(
                    Dialog(h, "Bash command", [permission.replace(/^Bash\((.*)\)$/s, "$1"), "Do you want to proceed?"], [
                      { label: "Yes", message: AppMessage.AllowedPermission({ id }), on: true },
                      { label: "No, and tell Claude what to do differently", message: AppMessage.DeniedPermission({ id }) },
                    ]),
                  ),
                trust &&
                  h.div.class("td").attr("role", "group").attr("aria-label", "Claude Code asks").children(
                    Dialog(
                      h,
                      "Do you trust the files in this folder?",
                      [terminal.cwd ?? "", "Claude Code may read, write or run files here."],
                      [
                        { label: "Yes, proceed", message: AppMessage.TrustedFolder({ id }), on: true },
                        { label: "No, exit", message: AppMessage.DeclinedTrust({ id }) },
                      ],
                    ),
                  ),
                kind === "working" &&
                  h.div.class("tl tl-spin").children(
                    h.span.class("tl-mark tl-star").attr("aria-hidden", "true").children("✻"),
                    h.span.class("tl-text").children(
                      `${verb}… `,
                      h.span.class("tl-faint").children(`(${elapsed(model.now - since)} · esc to interrupt)`),
                    ),
                  ),
                prompt,
                h.div.class("ts").children(
                  h.span.children(detail?.model ?? "claude"),
                  branch ? h.span.children(branch) : false,
                  h.span.children(kind === "working" ? "esc to interrupt" : "? for shortcuts"),
                ),
              ],
        ),
      ),
    )
}
