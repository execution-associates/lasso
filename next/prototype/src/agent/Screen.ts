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
  out: "  └",
  dim: "",
  ok: "  └",
  err: "  └",
}

const LineView = (h: Html.H<AppMessage>, line: Line, index: number) =>
  h.div
    .key(String(index))
    .class("tl", `tl-${line.kind}`)
    .children(
      marks[line.kind] !== "" ? h.span.class("tl-mark").attr("aria-hidden", "true").children(marks[line.kind]) : false,
      h.span.class("tl-text").children(line.text),
    )

/** A dialog drawn as Claude Code draws it; each option is a button. */
const Dialog = (
  h: Html.H<AppMessage>,
  title: string,
  body: ReadonlyArray<string>,
  options: ReadonlyArray<{ readonly label: string; readonly message: AppMessage }>,
) =>
  h.div.class("td").attr("role", "group").attr("aria-label", title).children(
    h.div.class("td-title").children(title),
    body.map((text) => h.div.class("td-body").children(text)),
    h.ol.class("td-options").children(
      options.map((option, index) =>
        h.li.children(
          h.button
            .class("td-option", index === 0 && "td-option-first")
            .attr("type", "button")
            .on("click", option.message)
            .children(
              h.span.class("td-cursor").attr("aria-hidden", "true").children(index === 0 ? "❯" : " "),
              `${index + 1}. ${option.label}`,
            ),
        ),
      ),
    ),
  )

/** The input bar of an agent's terminal, which "Type something." focuses. */
export const TermInput = Html.ref("Screen.input", "input")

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
  return h.div.class("td").attr("role", "group").attr("aria-label", questions[0]?.text ?? "Question").children(
    questions.length > 1 &&
      h.div.class("td-tabs").children(
        questions.map((question, q) =>
          h.span.class("td-tab", (model.picks[`${id}:${q}`]?.length ?? 0) > 0 && "td-tab-done").children(
            `${(model.picks[`${id}:${q}`]?.length ?? 0) > 0 || draftOf(model, `answer:${id}:${q}`).trim() !== "" ? "[x]" : "[ ]"} ${question.header}`,
          ),
        ),
        h.span.class("td-tab").children("Submit"),
      ),
    questions.map((question, q) => {
      const picked = model.picks[`${id}:${q}`] ?? []
      const words = draftOf(model, `answer:${id}:${q}`).trim()
      return h.div.key(String(q)).class("td-question").children(
        h.div.class("td-title").children(question.text),
        question.multi ? h.div.class("td-body td-note").children("Pick any, then submit.") : false,
        h.ol.class("td-options").children(
          question.options.map((label, index) => {
            const on = picked.includes(label)
            return h.li.key(label).children(
              h.button
                .class("td-option", (single ? index === 0 : on) && "td-option-first")
                .attr("type", "button")
                .attr("aria-pressed", single ? undefined : on ? "true" : "false")
                .on(
                  "click",
                  single
                    ? AppMessage.AnsweredQuestion({ id, choice: index + 1 })
                    : AppMessage.PickedOption({ id, q, option: label }),
                )
                .children(
                  h.span.class("td-cursor").attr("aria-hidden", "true").children(single ? (index === 0 ? "❯" : " ") : on ? "❯" : " "),
                  `${index + 1}. ${question.multi ? (on ? "[x] " : "[ ] ") : ""}${label}`,
                ),
            )
          }),
          h.li.children(
            h.button
              .class("td-option", words !== "" && "td-option-first")
              .attr("type", "button")
              .on("click", AppMessage.ChoseTypeSomething({ id, q }))
              .children(
                h.span.class("td-cursor").attr("aria-hidden", "true").children(words !== "" ? "❯" : " "),
                `${question.options.length + 1}. ${words !== "" ? `Type something: ${words}` : "Type something."}`,
              ),
          ),
        ),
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

const verbs = ["Percolating", "Reticulating", "Considering", "Brewing", "Pondering"]

/**
 * A terminal, drawn as text: Claude Code's banner, the conversation so far,
 * the dialog it is blocked on, and its status line. It wraps inside its
 * pane and never pushes the page sideways. The real app mounts xterm here
 * (terminal/TerminalPane.ts); the mock keeps the same frame and input bar.
 */
export const Screen = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  detail: AgentDetail | undefined,
) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  const question = questionOf(terminal)
  const permission = permissionOf(terminal)
  const trust = asksTrust(terminal)
  const shell = terminal.program !== "claude"
  const since = terminal.statusMs ?? model.now
  const draftKey = `agent:${id}`
  const asked = model.answering?.id === id ? questionsOf(model.world, terminal)[model.answering.q] : undefined
  /** The question the input bar answers after "Type something.", if any. */
  const answering = asked?.text
  const draft = draftOf(model, draftKey)
  const branch = terminal.labels["lasso.branch"]
  const verb = verbs[Math.floor((model.now - since) / 11000) % verbs.length] ?? "Working"
  return h.div.class("term-wrap").children(
    h.div
      .class("term")
      .attr("role", "log")
      .attr("aria-label", `Terminal of ${terminal.title}`)
      .attr("tabindex", "0")
      .children(
        // The box scrolls from its foot, as a terminal does: column-reverse
        // over one inner block keeps the newest line in view.
        h.div.class("term-inner").children(
        shell
          ? [
              h.div.class("tl tl-dim").children("Last login: Fri Nov 28 08:02:11 2026 from 100.79.171.47"),
              h.div.class("tl").children(h.span.class("tl-shell").children("stephan@titan:~$ "), "uptime"),
              h.div.class("tl").children(" 21:14:03 up 23 days,  4:51,  3 users,  load average: 2.14, 1.88, 1.73"),
              h.div.class("tl").children(h.span.class("tl-shell").children("stephan@titan:~$ "), "systemctl --user is-active herdr lasso-desktop-tunnel"),
              h.div.class("tl").children("active"),
              h.div.class("tl").children("active"),
              ...(detail?.screen ?? []).map((line, index) => LineView(h, line, index)),
              h.div.class("tl").children(h.span.class("tl-shell").children("stephan@titan:~$ "), h.span.class("tl-caret").attr("aria-hidden", "true")),
            ]
          : [
              h.div.class("tb").children(
                h.div.class("tb-title").children(h.span.class("tb-star").attr("aria-hidden", "true").children("✻"), " Welcome to Claude Code"),
                h.div.class("tb-line").children("/help for help, /status for your current setup"),
                h.div.class("tb-line").children(`cwd: ${terminal.cwd ?? "~"}`),
              ),
              ...(detail?.screen ?? []).map((line, index) => LineView(h, line, index)),
              question && QuestionDialog(h, model, terminal),
              permission &&
                Dialog(
                  h,
                  "Bash command",
                  [permission.replace(/^Bash\((.*)\)$/, "$1"), "Do you want to proceed?"],
                  [
                    { label: "Yes", message: AppMessage.AllowedPermission({ id }) },
                    {
                      label: "No, and tell Claude what to do differently",
                      message: AppMessage.DeniedPermission({ id }),
                    },
                  ],
                ),
              trust &&
                Dialog(
                  h,
                  "Do you trust the files in this folder?",
                  [
                    terminal.cwd ?? "",
                    "Claude Code may read, write or run files here. Only trust folders you know.",
                  ],
                  [
                    { label: "Yes, proceed", message: AppMessage.TrustedFolder({ id }) },
                    { label: "No, exit", message: AppMessage.DeclinedTrust({ id }) },
                  ],
                ),
              kind === "working" &&
                h.div.class("tl tl-spin").children(
                  h.span.class("tl-mark tl-star").attr("aria-hidden", "true").children("✻"),
                  h.span.class("tl-text").children(
                    `${verb}… `,
                    h.span.class("tl-faint").children(`(${elapsed(model.now - since)} · esc to interrupt)`),
                  ),
                ),
              kind !== "needs-you" &&
                h.div.class("tp").children(h.span.class("tp-mark").children(">"), h.span.class("tl-caret").attr("aria-hidden", "true")),
              h.div.class("ts").children(
                h.span.children(detail?.model ?? "claude"),
                branch ? h.span.children(branch) : false,
                h.span.children(kind === "working" ? "esc to interrupt" : "? for shortcuts"),
              ),
            ],
        ),
      ),
    answering &&
      h.div.class("term-answering").children(
        h.span.class("label").children("Answering"),
        h.span.children(answering),
      ),
    h.form
      .class("term-input")
      .on("submit", AppMessage.SentToAgent({ id }), { preventDefault: true })
      .children(
        h.input
          .class("term-field")
          .attr("type", "text")
          .attr("aria-label", `Type to ${terminal.title}`)
          .ref(TermInput)
          .attr("placeholder", shell ? "Type a command…" : answering ? `Answering: ${answering}` : "Type to the agent…")
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .value(draft)
          .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: draftKey, value })),
        h.button
          .class("button button-small")
          .attr("type", "submit")
          .disabled(draft.trim() === "")
          .children("Send"),
      ),
  )
}
