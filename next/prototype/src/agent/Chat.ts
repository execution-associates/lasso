import { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import { attention, idOf, questionOf, permissionOf, asksTrust } from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import type { AgentDetail, ChatEvent, Todo } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { AgentCard } from "../now/Cards.ts"
import { agentRoute, href } from "../routes.ts"
import { stepOf } from "../shell/Rail.ts"
import { Rich } from "../bot/Bot.ts"

// An agent's session as a chat, after Orca's terminal-backed chat: the
// session is still Claude Code's TUI in a herdr-core terminal; this view is
// read from its transcript JSONL, message by message (not token by token),
// and what the person sends is typed into that terminal (a bracketed paste,
// then Enter). The terminal is one toggle away.

/**
 * The chat an agent shows: its parsed transcript, or, for a session the mock
 * has none for, one read off its screen lines.
 */
export const chatOf = (detail: AgentDetail | undefined): ReadonlyArray<ChatEvent> => {
  if (!detail) return []
  if (detail.chat) return detail.chat
  return detail.screen.flatMap((line): Array<ChatEvent> => {
    switch (line.kind) {
      case "prompt":
        return [{ kind: "user", text: line.text }]
      case "say":
        return [{ kind: "text", text: line.text }]
      case "tool": {
        const match = /^(\w+)\((.*)\)$/.exec(line.text)
        return [{ kind: "tool", name: match?.[1] ?? "Tool", target: match?.[2] ?? line.text, input: match?.[2] ?? line.text }]
      }
      case "err":
        return line.text.startsWith("Interrupted") ? [{ kind: "interrupted" }] : [{ kind: "note", text: line.text, name: line.kind }]
      case "out":
      case "ok":
        return [{ kind: "note", text: line.text, name: line.kind }]
      default:
        return []
    }
  }).reduce<Array<ChatEvent>>((all, event) => {
    // An output line belongs to the tool call before it.
    const last = all.at(-1)
    if (event.kind === "note" && last?.kind === "tool" && event.text !== undefined) {
      all[all.length - 1] = { ...last, summary: event.text, output: event.text }
      return all
    }
    // An output line with no tool before it is dropped; an error stays as a note.
    if (event.kind === "note" && event.name !== "err") return all
    all.push(event)
    return all
  }, [])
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

const verbs: Record<string, string> = { Read: "Read", Bash: "Bash", Edit: "Edit", Write: "Write", Grep: "Grep", Glob: "Glob", TodoWrite: "Todos", WebFetch: "Fetch" }

/** A diff as the Changes tab draws it, small. */
const DiffCard = (h: Html.H<AppMessage>, diff: string) =>
  h.div.class("chat-diff").children(
    h.table.class("diff-table").children(
      h.tbody.children(
        diff.split("\n").map((line, index) => {
          const kind = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx"
          return h.tr.key(String(index)).class("diff-line", `diff-${kind}`).children(
            h.td.class("diff-gutter").attr("aria-hidden", "true").children(kind === "add" ? "+" : kind === "del" ? "-" : ""),
            h.td.class("diff-code").children(kind === "add" || kind === "del" ? line.slice(1) : line),
          )
        }),
      ),
    ),
  )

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
  return h.div.key(key).class("chat-fold", extra, open && "chat-fold-open").children(
    h.button
      .class("chat-fold-head")
      .attr("type", "button")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", AppMessage.ToggledChatItem({ key }))
      .children(h.span.class("caret", open && "caret-open").attr("aria-hidden", "true"), summary),
    open ? body() : false,
  )
}

const ToolLine = (h: Html.H<AppMessage>, model: AppModel, key: string, event: ChatEvent) => {
  const counts =
    event.added !== undefined || event.removed !== undefined
      ? h.span.class("chat-counts").children(
          event.added ? h.span.class("count-add").children(`+${event.added}`) : false,
          event.removed ? h.span.class("count-del").children(`-${event.removed}`) : false,
        )
      : false
  const line = Disclosure(
    h,
    model,
    key,
    h.span.class("chat-tool").children(
      h.span.class("chat-verb").children(verbs[event.name ?? ""] ?? event.name ?? "Tool"),
      h.span.class("chat-target").attr("title", event.target ?? "").children(event.target ?? ""),
      event.summary && !(event.name === "Edit" || event.name === "Write")
        ? h.span.class("chat-summary").children(`· ${event.summary}`)
        : false,
      counts,
    ),
    () =>
      h.div.class("chat-io").children(
        event.input ? h.div.children(h.span.class("chat-io-label").children("Input"), h.pre.class("chat-pre").children(event.input)) : false,
        event.output ? h.div.children(h.span.class("chat-io-label").children("Output"), h.pre.class("chat-pre").children(event.output)) : false,
        event.diff && !event.output ? h.span.class("chat-io-label").children("The diff is below.") : false,
      ),
    "chat-tool-fold",
  )
  // An edit carries its diff as a small card under its line.
  return event.diff ? h.div.key(`${key}-edit`).class("chat-edit").children(line, DiffCard(h, event.diff)) : line
}

const TodoList = (h: Html.H<AppMessage>, todos: ReadonlyArray<Todo>) =>
  h.ul.class("todos").children(
    todos.map((todo, index) =>
      h.li.key(String(index)).class("todo", `todo-${todo.state}`).children(
        h.span.class("todo-box").attr("aria-hidden", "true"),
        h.span.class("visually-hidden").children(todo.state === "done" ? "done: " : todo.state === "active" ? "in progress: " : "to do: "),
        todo.text,
      ),
    ),
  )

/**
 * The events of one session, drawn as a chat. Tool calls that come three or
 * more together fold into one run; the latest todo list docks above the
 * composer rather than repeating in the stream.
 */
const Stream = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, events: ReadonlyArray<ChatEvent>) => {
  const id = idOf(terminal)
  const out: Array<Html.Element<AppMessage, never, any, any, any>> = []
  let run: Array<{ event: ChatEvent; index: number }> = []
  const flush = () => {
    if (run.length === 0) return
    if (run.length < 3) {
      for (const { event, index } of run) out.push(ToolLine(h, model, `${id}:${index}`, event))
    } else {
      const first = run[0]!.index
      const edits = run.filter(({ event }) => event.name === "Edit" || event.name === "Write").length
      const items = run
      out.push(
        Disclosure(
          h,
          model,
          `${id}:run${first}`,
          h.span.class("chat-tool").children(
            h.span.class("chat-verb").children(`${items.length} tool calls`),
            h.span.class("chat-summary").children(
              [...new Set(items.map(({ event }) => verbs[event.name ?? ""] ?? event.name))].join(", "),
              edits > 0 ? ` · ${edits} edits` : "",
            ),
          ),
          () => h.div.class("chat-run").children(items.map(({ event, index }) => ToolLine(h, model, `${id}:${index}`, event))),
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
        out.push(h.div.key(`u${index}`).class("chat-user").children(h.p.children(event.text ?? "")))
        return
      case "text":
        out.push(h.div.key(`t${index}`).class("chat-text").children(Rich(h, event.text ?? "")))
        return
      case "thinking":
        out.push(
          Disclosure(
            h,
            model,
            `${id}:${index}`,
            h.span.class("chat-thought").children(`Thought for ${event.seconds ?? 0}s`),
            () => h.p.class("chat-thinking").children(event.text ?? ""),
          ),
        )
        return
      case "task":
        out.push(
          Disclosure(
            h,
            model,
            `${id}:${index}`,
            h.span.class("chat-tool").children(
              h.span.class("chat-verb").children("Task"),
              h.span.class("chat-target").children(event.text ?? ""),
              h.span.class("chat-summary").children(`· ${event.summary ?? ""}`),
            ),
            () =>
              h.ul.class("chat-task").children(
                (event.tools ?? []).map((tool, i) =>
                  h.li.key(String(i)).class("chat-tool").children(
                    h.span.class("chat-verb").children(tool.name),
                    h.span.class("chat-target").children(tool.target),
                    h.span.class("chat-summary").children(`· ${tool.summary}`),
                  ),
                ),
              ),
            "chat-task-fold",
          ),
        )
        return
      case "spawn":
        out.push(
          h.div.key(`s${index}`).class("chat-spawn").children(
            h.span.class("chat-verb").children("Started"),
            h.span.class("mono").children(event.text ?? ""),
            h.span.class("muted").children("in a terminal beside it"),
            h.button
              .class("link-button")
              .attr("type", "button")
              .on("click", AppMessage.FocusedTerminal({ address: event.address ?? "" }))
              .children("Go to it"),
          ),
        )
        return
      case "turnEnd": {
        const files = event.files ?? []
        const added = files.reduce((sum, f) => sum + f.added, 0)
        const removed = files.reduce((sum, f) => sum + f.removed, 0)
        out.push(
          h.a.key(`e${index}`).class("chat-rollup").attr("href", href(agentRoute(id, "changes"))).children(
            h.span.children(`${files.length} ${files.length === 1 ? "file" : "files"} changed`),
            h.span.class("count-add").children(`+${added}`),
            h.span.class("count-del").children(`-${removed}`),
            h.span.class("chat-rollup-open").children("Changes"),
          ),
        )
        return
      }
      case "interrupted":
        out.push(h.p.key(`i${index}`).class("chat-interrupted").children("Interrupted"))
        return
      case "note":
        out.push(h.p.key(`n${index}`).class("chat-note").children(event.text ?? ""))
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
export const ChatView = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const detail = model.world.details[terminal.address]
  const events = chatOf(detail)
  const todos = events.filter((event) => event.kind === "todos").at(-1)?.todos
  const kind = attention(terminal)
  const blocked = kind === "needs-you" && (questionOf(terminal) !== undefined || permissionOf(terminal) !== undefined || asksTrust(terminal))
  const key = `chat:${id}`
  const draft = draftOf(model, key)
  const slash = /^\/\S*$/.test(draft) ? slashCommands.filter((command) => command.name.startsWith(draft)) : []
  const attaching = model.chatOpen[`${id}:attach`] === true
  const allDone = todos?.every((todo) => todo.state === "done") ?? false
  return h.section.class("chat-view").attr("aria-label", `Chat with ${terminal.title}`).children(
    h.div.class("chat-scroll").children(
      h.div.class("chat-stream").attr("aria-live", "polite").children(
        Stream(h, model, terminal, events),
        blocked ? h.div.class("chat-card").children(AgentCard(h, model, terminal, false)) : false,
        kind === "working"
          ? h.p.class("chat-working").attr("role", "status").children(
              h.span.class("typing-dots").attr("aria-hidden", "true").children(h.span, h.span, h.span),
              h.span.class("chat-working-text").children(stepOf(model, terminal) ?? "Working"),
              h.span.class("mono muted").children(elapsed(model.now - (terminal.statusMs ?? model.now))),
              h.button
                .class("link-button")
                .attr("type", "button")
                .on("click", AppMessage.ToggledAgentView({ id, view: "terminal" }))
                .children("Terminal"),
              h.span.class("muted small").children("Esc interrupts"),
            )
          : false,
      ),
    ),
    todos && todos.length > 0
      ? Disclosure(
          h,
          model,
          `${id}:todos`,
          h.span.class("todos-head").children(
            h.span.children(allDone ? "Todos, all done" : "Todos"),
            h.span.class("mono muted small").children(`${todos.filter((todo) => todo.state === "done").length} of ${todos.length}`),
          ),
          () => TodoList(h, todos),
          "todos-dock",
        )
      : false,
    h.form
      .class("compose chat-compose")
      .on("submit", AppMessage.SentChat({ id }), { preventDefault: true })
      .children(
        slash.length > 0 &&
          h.ul.class("slash-list").attr("role", "listbox").attr("aria-label", "Slash commands").children(
            slash.map((command) =>
              h.li.key(command.name).children(
                h.button
                  .class("slash-item")
                  .attr("type", "button")
                  .attr("role", "option")
                  .on("click", AppMessage.UpdatedDraft({ key, value: `${command.name} ` }))
                  .children(h.span.class("mono").children(command.name), h.span.class("muted").children(command.what)),
              ),
            ),
          ),
        attaching &&
          h.div.class("attach-row").children(
            h.input
              .class("field mono field-small attach-field")
              .attr("aria-label", "A file path to paste into the message")
              .attr("placeholder", `${terminal.cwd ?? "~"}/`)
              .value(draftOf(model, `attach:${id}`))
              .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: `attach:${id}`, value }))
              .on("keydown", ({ key: pressed }) => (pressed === "Enter" ? AppMessage.AttachedPath({ id }) : undefined), { preventDefault: true }),
            h.button.class("button button-small").attr("type", "button").on("click", AppMessage.AttachedPath({ id })).children("Add path"),
          ),
        h.div.class("compose-box").children(
          h.button
            .class("icon attach")
            .attr("type", "button")
            .attr("aria-label", "Attach a file by its path")
            .attr("aria-expanded", attaching ? "true" : "false")
            .disabled(blocked)
            .on("click", AppMessage.ToggledChatItem({ key: `${id}:attach` }))
            .children(h.span.class("plus").attr("aria-hidden", "true")),
          h.textarea
            .ref(chatInput(id))
            .class("compose-field")
            .attr("rows", String(Math.min(8, Math.max(1, draft.split("\n").length))))
            .attr("aria-label", `Message ${terminal.title}`)
            .attr(
              "placeholder",
              blocked
                ? "Answer the card above first"
                : kind === "working"
                  ? "Queue a message · Esc interrupts"
                  : "Message the agent · / for commands · Enter sends",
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
          h.button
            .class("button button-small compose-send", draft.trim() !== "" && !blocked && "button-primary")
            .attr("type", "submit")
            .disabled(draft.trim() === "" || blocked)
            .children("Send"),
        ),
      ),
  )
}
