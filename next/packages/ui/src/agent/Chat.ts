import { Html, Markdown, MarkdownParser } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import { asksTrust, attention, botOf, idOf, permissionOf, questionOf } from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import type { ChatEvent, Todo } from "../domain/transcript.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { AgentCard } from "../now/Cards.ts"
import { agentRoute, href } from "../routes.ts"
import { Icon } from "../icons.ts"
import { Plus } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { fieldClass } from "../ui/Field.ts"

// An agent's session as a chat, after Orca's terminal-backed chat: the
// session is still Claude Code's TUI in a herdr-core terminal; this view is
// read from its transcript JSONL, message by message (not token by token),
// and what the person sends is typed into that terminal (a bracketed paste,
// then Enter). The terminal is one toggle away.

/** The chat an agent shows: its transcript as the server last paged it. */
export const chatOf = (model: AppModel, terminal: Terminal): ReadonlyArray<ChatEvent> =>
  model.world.transcripts[terminal.address]?.events ?? []

const parsed = new Map<string, Markdown.Document>()

/** A reply as light Markdown, parsed once per text. */
const Rich = (h: Html.H<AppMessage>, text: string) => {
  let document = parsed.get(text)
  if (!document) {
    document = MarkdownParser.parseMarkdown(text)
    if (parsed.size > 500) parsed.clear()
    parsed.set(text, document)
  }
  return Markdown.view(h, document, {
    views: {
      Link: (h, link, content) =>
        h.a
          .attr("href", link.url)
          .attr("target", "_blank")
          .attr("rel", "noreferrer")
          .children(content),
    },
  }).class("prose")
}

/** The slash commands the composer offers: Claude Code's own. */
export const slashCommands: ReadonlyArray<{ readonly name: string; readonly what: string }> = [
  { name: "/compact", what: "Summarize the conversation to free context" },
  { name: "/clear", what: "Start a new conversation in this terminal" },
  { name: "/model", what: "Switch the model for this session" },
  { name: "/review", what: "Review the changes on this branch" },
]

const chatInputs = new Map<string, ReturnType<typeof makeInput>>()
const makeInput = (id: string) => Html.ref(`Chat.input.${id}`, "textarea")
export const chatInput = (id: string) => {
  const held = chatInputs.get(id)
  if (held) return held
  const made = makeInput(id)
  chatInputs.set(id, made)
  return made
}

/** A tool call's line: mono, the verb bright, the target cut to the line, the summary and counts after it. */
const toolClass = "chat-tool flex min-w-0 items-baseline gap-2 font-mono text-12"
const verbClass = "chat-verb flex-none font-medium text-strong"
const targetClass = "chat-target truncate-1 text-ink"
const summaryClass = "chat-summary flex-none whitespace-nowrap text-muted"
const ioLabelClass = "chat-io-label text-11 text-muted"
const preClass =
  "chat-pre mt-px overflow-y-auto border border-line bg-fill px-3 py-2 font-mono text-12 whitespace-pre-wrap wrap-anywhere"
/** One of the three working dots. */
const dotClass = "size-1 animate-pulse bg-working"

const verbs: Record<string, string> = {
  Read: "Read",
  Bash: "Bash",
  Edit: "Edit",
  Write: "Write",
  Grep: "Grep",
  Glob: "Glob",
  TodoWrite: "Todos",
  WebFetch: "Fetch",
}

/** A diff's lines as a table: each row tinted by its kind, its gutter saying + or − so hue is never the only cue. */
export const DiffTable = (h: Html.H<AppMessage>, diff: string, minus: string) =>
  h.table.class("diff-table min-w-full border-collapse font-mono text-12").children(
    h.tbody.children(
      diff.split("\n").map((line, index) => {
        const kind = line.startsWith("@@")
          ? "hunk"
          : line.startsWith("+")
            ? "add"
            : line.startsWith("-")
              ? "del"
              : "ctx"
        return h.tr
          .key(String(index))
          .class(
            "diff-line",
            `diff-${kind}`,
            kind === "add" && "bg-diff-add/15",
            kind === "del" && "bg-diff-del/15",
          )
          .children(
            h.td
              .class(
                "diff-gutter w-6 text-center align-top select-none",
                kind === "add" ? "text-diff-add" : kind === "del" ? "text-diff-del" : "text-muted",
              )
              .attr("aria-hidden", "true")
              .children(kind === "add" ? "+" : kind === "del" ? minus : ""),
            h.td
              .class(
                "diff-code pr-4 pl-1 whitespace-pre",
                kind === "hunk" ? "bg-fill text-muted" : "text-ink",
              )
              .children(kind === "add" || kind === "del" ? line.slice(1) : line),
          )
      }),
    ),
  )

/** Lines added and removed, in the diff's colours; `skipZero` leaves out a count of nothing. */
export const Counts = (
  h: Html.H<AppMessage>,
  added: number,
  removed: number,
  minus: string,
  skipZero = false,
) => [
  skipZero && !added
    ? (false as const)
    : h.span.class("count-add font-mono text-12 text-diff-add").children(`+${added}`),
  skipZero && !removed
    ? (false as const)
    : h.span.class("count-del font-mono text-12 text-diff-del").children(`${minus}${removed}`),
]

/** A diff as the Changes tab draws it, small, under its edit's line. */
const DiffCard = (h: Html.H<AppMessage>, diff: string) =>
  h.div
    .class("chat-diff mt-px mb-2 ml-4 overflow-x-auto border border-line bg-stage")
    .children(DiffTable(h, diff, "-"))

/** A folded body under its line: indented to the line's text, a hairline at its left. */
const nestClass = "mt-px mb-2 ml-1 border-l border-line pl-3"

/** A one-line disclosure: the summary as a button, the body under it when open. */
const Disclosure = (
  h: Html.H<AppMessage>,
  model: AppModel,
  key: string,
  summary: Html.Element<AppMessage, never, any, any, any>,
  body: () => Html.Element<AppMessage, never, any, any, any>,
  extra?: string,
) => {
  const open = model.chatOpen[key] === true
  return h.div
    .key(key)
    .class("chat-fold min-w-0", extra, open && "chat-fold-open")
    .children(
      h.button
        .class(
          "chat-fold-head flex min-h-child w-full cursor-pointer items-center gap-1 pr-1 text-left text-13 text-muted hover:text-strong",
        )
        .attr("type", "button")
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", AppMessage.ToggledChatItem({ key }))
        .children(
          h.span
            .class(
              "caret grid size-3 flex-none place-items-center transition-transform",
              open && "caret-open rotate-90",
            )
            .attr("aria-hidden", "true")
            .children(Icon(h, "chevron").class("size-3")),
          summary,
        ),
      open ? body() : false,
    )
}

const ToolLine = (h: Html.H<AppMessage>, model: AppModel, key: string, event: ChatEvent) => {
  const counts =
    event.added !== undefined || event.removed !== undefined
      ? h.span
          .class("chat-counts inline-flex flex-none gap-2")
          .children(Counts(h, event.added ?? 0, event.removed ?? 0, "-", true))
      : false
  const line = Disclosure(
    h,
    model,
    key,
    h.span.class(toolClass).children(
      h.span.class(verbClass).children(verbs[event.name ?? ""] ?? event.name ?? "Tool"),
      h.span
        .class(targetClass)
        .attr("title", event.target ?? "")
        .children(event.target ?? ""),
      event.summary && !(event.name === "Edit" || event.name === "Write")
        ? h.span.class(summaryClass).children(`· ${event.summary}`)
        : false,
      counts,
    ),
    () =>
      h.div
        .class("chat-io mt-1 mb-2 ml-4 grid gap-2")
        .children(
          event.input
            ? h.div.children(
                h.span.class(ioLabelClass).children("Input"),
                h.pre.class(preClass).children(event.input),
              )
            : false,
          event.output
            ? h.div.children(
                h.span.class(ioLabelClass).children("Output"),
                h.pre.class(preClass).children(event.output),
              )
            : false,
          event.diff && !event.output
            ? h.span.class(ioLabelClass).children("The diff is below.")
            : false,
        ),
    "chat-tool-fold",
  )
  // An edit carries its diff as a small card under its line.
  return event.diff
    ? h.div.key(`${key}-edit`).class("chat-edit min-w-0").children(line, DiffCard(h, event.diff))
    : line
}

const TodoList = (h: Html.H<AppMessage>, todos: ReadonlyArray<Todo>) =>
  h.ul.class("todos mt-px mb-2 ml-4 grid gap-1 text-13").children(
    todos.map((todo, index) =>
      h.li
        .key(String(index))
        .class(
          "todo flex items-baseline gap-2",
          `todo-${todo.state}`,
          todo.state === "done"
            ? "text-muted line-through decoration-faint"
            : todo.state === "active"
              ? "font-medium text-strong"
              : "text-ink",
        )
        .children(
          // The box: empty, filled when done, an accent square inside it while in progress.
          h.span
            .class(
              "todo-box grid size-3 flex-none translate-y-px place-items-center border",
              todo.state === "done"
                ? "border-muted bg-muted"
                : todo.state === "active"
                  ? "border-accent"
                  : "border-outline",
            )
            .attr("aria-hidden", "true")
            .children(todo.state === "active" ? h.span.class("size-1 bg-accent") : false),
          h.span
            .class("visually-hidden")
            .children(
              todo.state === "done"
                ? "done: "
                : todo.state === "active"
                  ? "in progress: "
                  : "to do: ",
            ),
          todo.text,
        ),
    ),
  )

/**
 * The events of one session, drawn as a chat. Tool calls that come three or
 * more together fold into one run; the latest todo list docks above the
 * composer rather than repeating in the stream.
 */
const Stream = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  events: ReadonlyArray<ChatEvent>,
) => {
  const id = idOf(terminal)
  const out: Array<Html.Element<AppMessage, never, any, any, any>> = []
  let run: Array<{ event: ChatEvent; index: number }> = []
  const flush = () => {
    if (run.length === 0) return
    if (run.length < 3) {
      for (const { event, index } of run) out.push(ToolLine(h, model, `${id}:${index}`, event))
    } else {
      const first = run[0]!.index
      const edits = run.filter(
        ({ event }) => event.name === "Edit" || event.name === "Write",
      ).length
      const items = run
      out.push(
        Disclosure(
          h,
          model,
          `${id}:run${first}`,
          h.span
            .class(toolClass)
            .children(
              h.span.class(verbClass).children(`${items.length} tool calls`),
              h.span
                .class(summaryClass)
                .children(
                  [
                    ...new Set(items.map(({ event }) => verbs[event.name ?? ""] ?? event.name)),
                  ].join(", "),
                  edits > 0 ? ` · ${edits} edits` : "",
                ),
            ),
          () =>
            h.div
              .class("chat-run", nestClass)
              .children(
                items.map(({ event, index }) => ToolLine(h, model, `${id}:${index}`, event)),
              ),
          "chat-run-fold",
        ),
      )
    }
    run = []
  }
  events.forEach((event, index) => {
    if (event.kind === "tool") {
      run.push({ event, index })
      return
    }
    if (event.kind === "todos") return
    flush()
    switch (event.kind) {
      case "user":
        out.push(
          h.div
            .key(`u${index}`)
            .class(
              "chat-user mt-2 max-w-4/5 self-end border border-line bg-here px-3 py-2 text-14 text-strong whitespace-pre-wrap wrap-anywhere max-md:max-w-11/12",
            )
            .children(h.p.children(event.text ?? "")),
        )
        return
      case "text":
        out.push(
          h.div
            .key(`t${index}`)
            .class("chat-text max-w-prose text-14 text-ink")
            .children(Rich(h, event.text ?? "")),
        )
        return
      case "thinking":
        out.push(
          Disclosure(
            h,
            model,
            `${id}:${index}`,
            h.span
              .class("chat-thought italic")
              .children(event.seconds !== undefined ? `Thought for ${event.seconds}s` : "Thought"),
            () =>
              h.p
                .class("chat-thinking max-w-prose text-13 text-muted italic", nestClass)
                .children(event.text ?? ""),
          ),
        )
        return
      case "task":
        out.push(
          Disclosure(
            h,
            model,
            `${id}:${index}`,
            h.span
              .class(toolClass)
              .children(
                h.span.class(verbClass).children("Task"),
                h.span.class(targetClass).children(event.text ?? ""),
                h.span.class(summaryClass).children(`· ${event.summary ?? ""}`),
              ),
            () =>
              h.ul.class("chat-task grid gap-1", nestClass).children(
                (event.tools ?? []).map((tool, i) =>
                  h.li
                    .key(String(i))
                    .class(toolClass)
                    .children(
                      h.span.class(verbClass).children(tool.name),
                      h.span.class(targetClass).children(tool.target),
                      h.span.class(summaryClass).children(`· ${tool.summary}`),
                    ),
                ),
              ),
            "chat-task-fold",
          ),
        )
        return
      case "spawn":
        out.push(
          h.div
            .key(`s${index}`)
            .class("chat-spawn flex flex-wrap items-baseline gap-2 py-1 text-12")
            .children(
              h.span.class(verbClass, "font-mono").children("Started"),
              h.span.class("mono font-mono text-strong").children(event.text ?? ""),
              h.span.class("muted text-muted").children("in a terminal beside it"),
            ),
        )
        return
      case "turnEnd": {
        const files = event.files ?? []
        const added = files.reduce((sum, f) => sum + f.added, 0)
        const removed = files.reduce((sum, f) => sum + f.removed, 0)
        out.push(
          h.a
            .key(`e${index}`)
            .class(
              "chat-rollup my-1 inline-flex items-baseline gap-3 self-start border border-faint bg-plate-deep px-3 py-2 text-13 text-ink no-underline hover:border-accent",
            )
            .attr("href", href(agentRoute(id, "changes")))
            .children(
              h.span.children(`${files.length} ${files.length === 1 ? "file" : "files"} changed`),
              Counts(h, added, removed, "-"),
              h.span.class("chat-rollup-open text-12 text-accent").children("Changes"),
            ),
        )
        return
      }
      case "interrupted":
        out.push(
          h.p
            .key(`i${index}`)
            .class("chat-interrupted self-center text-12 text-bad")
            .children("Interrupted"),
        )
        return
      case "note":
        out.push(
          h.p
            .key(`n${index}`)
            .class("chat-note self-center text-12 text-muted")
            .children(event.text ?? ""),
        )
        return
    }
  })
  flush()
  return out
}

/**
 * An agent's page as a chat: the stream, the open question or permission as
 * the same card Now shows, a live working line while it works, the todo list
 * docked above the composer, and the composer, which types into the terminal.
 */
/**
 * An Agent SDK agent's reply as it streams: text in as it is written, its
 * thinking folded under a line, a tool call with its input building up. The
 * transcript takes over once each message is whole.
 */
const LiveTurn = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const live = model.sdkLive[terminal.address]
  if (!live) return false
  return h.div.class("chat-live flex flex-col gap-2").children(
    live.blocks.map((block, index) =>
      block.kind === "text"
        ? h.div.key(`live-${index}`).class("chat-live-text text-ink").children(Rich(h, block.text))
        : block.kind === "thinking"
          ? h.details
              .key(`live-${index}`)
              .class("chat-live-thinking text-13 text-muted")
              .children(h.summary.class("cursor-pointer italic").children("Thinking…"), block.text)
          : h.div
              .key(`live-${index}`)
              .class("chat-live-tool flex min-w-0 flex-col gap-1 border-l border-line pl-3 text-13")
              .children(
                h.span.class("font-medium text-strong").children(block.name ?? "tool"),
                block.text !== "" &&
                  h.code.class("mono truncate-1 font-mono text-12 text-muted").children(block.text),
              ),
    ),
    live.busy &&
      live.blocks.length === 0 &&
      h.p
        .class("chat-live-waiting flex items-center gap-2 text-13 text-muted")
        .attr("role", "status")
        .children(
          h.span
            .class("typing-dots inline-flex gap-1")
            .attr("aria-hidden", "true")
            .children(h.span.class(dotClass), h.span.class(dotClass), h.span.class(dotClass)),
          "Working",
        ),
    live.error !== null &&
      h.p.class("chat-live-error text-13 text-bad").attr("role", "alert").children(live.error),
  )
}

export const ChatView = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const transcript = model.world.transcripts[terminal.address]
  const events = chatOf(model, terminal)
  const todos = events.filter((event) => event.kind === "todos").at(-1)?.todos
  const kind = attention(terminal)
  const blocked =
    kind === "needs-you" &&
    (questionOf(terminal) !== undefined ||
      permissionOf(terminal) !== undefined ||
      asksTrust(terminal))
  const key = `chat:${id}`
  const draft = draftOf(model, key)
  const slash = /^\/\S*$/.test(draft)
    ? slashCommands.filter((command) => command.name.startsWith(draft))
    : []
  const attaching = model.chatOpen[`${id}:attach`] === true
  const allDone = todos?.every((todo) => todo.state === "done") ?? false
  return h.section
    .class("chat-view flex min-h-0 min-w-0 flex-1 flex-col bg-plate")
    .attr("aria-label", `Chat with ${terminal.title}`)
    .children(
      h.div.class("chat-scroll flex min-h-0 flex-1 flex-col-reverse overflow-y-auto").children(
        h.div
          .class("chat-stream flex w-full max-w-chat flex-col gap-2 px-4 pt-4 pb-3")
          .attr("aria-live", "polite")
          .children(
            transcript?.state === "absent"
              ? h.div
                  .class("chat-absent flex flex-col items-start gap-3 py-6")
                  .children(
                    h.p
                      .class("empty text-13 text-muted")
                      .children(
                        "The chat is not available yet: the server cannot read a session's transcript. Its terminal works as always.",
                      ),
                    Button(h, { label: "Show the terminal" }).on(
                      "click",
                      AppMessage.ToggledAgentView({ id, view: "terminal" }),
                    ),
                  )
              : transcript === undefined
                ? h.p.class("empty text-13 text-muted").children("Reading the session…")
                : events.length === 0
                  ? h.p.class("empty text-13 text-muted").children("Nothing said yet.")
                  : false,
            Stream(h, model, terminal, events),
            LiveTurn(h, model, terminal),
            blocked
              ? h.div
                  .class("chat-card mt-2 max-w-dialog")
                  .children(AgentCard(h, model, terminal, false))
              : false,
            kind === "working"
              ? h.p
                  .class("chat-working mt-2 flex flex-wrap items-center gap-3 text-13 text-ink")
                  .attr("role", "status")
                  .children(
                    h.span
                      .class("typing-dots inline-flex gap-1")
                      .attr("aria-hidden", "true")
                      .children(
                        h.span.class(dotClass),
                        h.span.class(dotClass),
                        h.span.class(dotClass),
                      ),
                    h.span
                      .class("chat-working-text min-w-0")
                      .children(terminal.status?.msg ?? "Working"),
                    h.span
                      .class("mono muted font-mono text-12 text-muted")
                      .children(elapsed(model.now - (terminal.statusMs ?? model.now))),
                    Button(h, { kind: "link", hook: "link-button", label: "Terminal" }).on(
                      "click",
                      AppMessage.ToggledAgentView({ id, view: "terminal" }),
                    ),
                    h.span.class("muted small text-12 text-muted").children("Esc interrupts"),
                  )
              : false,
          ),
      ),
      todos && todos.length > 0
        ? Disclosure(
            h,
            model,
            `${id}:todos`,
            h.span
              .class("todos-head flex items-baseline gap-3 text-ink")
              .children(
                h.span.children(allDone ? "Todos, all done" : "Todos"),
                h.span
                  .class("mono muted small font-mono text-11 text-muted")
                  .children(
                    `${todos.filter((todo) => todo.state === "done").length} of ${todos.length}`,
                  ),
              ),
            () => TodoList(h, todos),
            "todos-dock mx-4 max-w-chat flex-none border-t border-line pt-1",
          )
        : false,
      h.form
        .class("compose chat-compose relative max-w-chat flex-none px-4 pt-2 pb-3")
        .on("submit", AppMessage.SentChat({ id }), { preventDefault: true })
        .children(
          slash.length > 0 &&
            h.ul
              .class(
                "slash-list absolute right-4 bottom-full left-4 z-10 border border-faint bg-surface-deep py-1 shadow-float",
              )
              .attr("role", "listbox")
              .attr("aria-label", "Slash commands")
              .children(
                slash.map((command) =>
                  h.li.key(command.name).children(
                    h.button
                      .class(
                        "slash-item flex h-menu-item w-full cursor-pointer items-center gap-3 px-3 text-left text-13 text-strong",
                        "hover:bg-accent-tint focus-visible:bg-accent-tint focus-visible:outline-none",
                      )
                      .attr("type", "button")
                      .attr("role", "option")
                      .on("click", AppMessage.UpdatedDraft({ key, value: `${command.name} ` }))
                      .children(
                        h.span.class("mono flex-none font-mono text-12").children(command.name),
                        h.span.class("muted truncate-1 text-muted").children(command.what),
                      ),
                  ),
                ),
              ),
          attaching &&
            h.div.class("attach-row mb-2 flex gap-2").children(
              h.input
                .class(fieldClass("mono field-small attach-field flex-1 font-mono"))
                .attr("aria-label", "A file path to paste into the message")
                .attr("placeholder", `${terminal.cwd ?? "~"}/`)
                .value(draftOf(model, `attach:${id}`))
                .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: `attach:${id}`, value }))
                .on(
                  "keydown",
                  ({ key: pressed }) =>
                    pressed === "Enter" ? AppMessage.AttachedPath({ id }) : undefined,
                  { preventDefault: true },
                ),
              Button(h, { hook: "button button-small", label: "Add path" }).on(
                "click",
                AppMessage.AttachedPath({ id }),
              ),
            ),
          // One field: the attach square, the message, Send, each on the 28px family, 4px inside the box.
          h.div
            .class(
              "compose-box flex items-end gap-2 rounded-input border border-input bg-fill p-1 hover:border-input-hover focus-within:border-accent",
            )
            .children(
              Button(h, {
                kind: "icon",
                hook: "icon attach",
                ariaLabel: "Attach a file by its path",
                label: Plus(h),
              })
                .attr("aria-expanded", attaching ? "true" : "false")
                .disabled(blocked)
                .on("click", AppMessage.ToggledChatItem({ key: `${id}:attach` })),
              h.textarea
                .ref(chatInput(id))
                .class(
                  "compose-field min-h-child min-w-0 flex-1 resize-none border-0 bg-transparent py-1 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("rows", String(Math.min(8, Math.max(1, draft.split("\n").length))))
                .attr("aria-label", `Message ${terminal.title}`)
                .attr(
                  "placeholder",
                  blocked
                    ? "Answer the card above first"
                    : kind === "working"
                      ? "Queue a message · Esc interrupts"
                      : terminal.address.startsWith("parked:")
                        ? "Message it to resume it · Enter sends"
                        : `Message ${botOf(terminal) ?? "the agent"} · / for commands · Enter sends`,
                )
                .disabled(blocked)
                .value(draft)
                .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value }))
                .on(
                  "keydown",
                  ({ key: pressed, shift }) =>
                    pressed === "Enter" && !shift
                      ? AppMessage.SentChat({ id })
                      : pressed === "Escape" && kind === "working"
                        ? AppMessage.InterruptedAgent({ id })
                        : undefined,
                  { preventDefault: true },
                ),
              Button(h, {
                kind: draft.trim() !== "" && !blocked ? "primary" : "secondary",
                hook: cx(
                  "button button-small compose-send",
                  draft.trim() !== "" && !blocked && "button-primary",
                ),
                type: "submit",
                label: "Send",
              }).disabled(draft.trim() === "" || blocked),
            ),
        ),
    )
}
