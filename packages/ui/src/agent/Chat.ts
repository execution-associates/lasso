import { Mount } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { isOmpAgent, type Terminal } from "@throne/protocol"
import { Effect, Queue, Schema, Stream as EffectStream } from "effect"
import {
  answeredHere,
  asksTrust,
  attention,
  botOf,
  idOf,
  machineOf,
  permissionOf,
  questionOf,
} from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import { bracketedLabel, bracketedOf, bracketedPreview } from "../domain/bracketed.ts"
import { sentMessage } from "../domain/sentMessage.ts"
import { type ChatEvent, shouldQueueChat, type Todo } from "../domain/transcript.ts"
import {
  partialInput,
  pendingPlan,
  planOf,
  runLine,
  type ToolKind,
  toolLabel,
  type Turn,
  turnsOf,
  workLine,
} from "../domain/turns.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, type ChatFile, draftOf } from "../model.ts"
import { loadHarnesses, loadOmpModels } from "../client.ts"
import { AgentCard, AskCard } from "../now/Cards.ts"
import { PromptSlots } from "./ModPanes.ts"
import { ModelPicker } from "../ui/ModelPicker.ts"
import {
  agentAsks,
  type InboxLine,
  inboxLines,
  inboxSummary,
  isPlanAsk,
  withWholePlan,
} from "../domain/agentAsks.ts"
import { type AppRoute, agentRoute, href } from "../routes.ts"
import { Icon, type IconName } from "../icons.ts"
import { Plus } from "../ui.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { livePrompt, onScreen, type ShownBlock, type SdkLive } from "../domain/sdk.ts"
import {
  effortLevels,
  modelAliases,
  modelName,
  type OmpCatalog,
  ompEffortLevels,
  sessionSettingsOf,
  tokenCount,
} from "../domain/session.ts"
import { Prose } from "../ui/Prose.ts"
import { pastedFile, uploadPasteWithProgress } from "../terminal/clipboard.ts"
import { Orb } from "../ui/Orb.ts"
import { filePicker, uploadable, uploadFailure } from "../ui/filePicker.ts"
import { ChatSkeleton } from "./ChatSkeleton.ts"
import { paneShowsAsks } from "./Pane.ts"
import { pageOf } from "../domain/pane.ts"
import { imagePaths, withoutImagePaths } from "../domain/images.ts"
import { enterKeyHint, sends, withSendHint } from "../domain/sendKey.ts"

// An agent's session as a chat, after Orca's terminal-backed chat: the
// session is still Claude Code's TUI in a herdr-core terminal; this view is
// read from its transcript JSONL, message by message, with the reply under
// way streamed in beside it from throne's tap (LiveTurn, domain/sdk.ts), and
// what the person sends is typed into that terminal (a bracketed paste, then
// Enter). The terminal is one toggle away.

/** The chat an agent shows: its transcript as the server last paged it. */
export const chatOf = (model: AppModel, terminal: Terminal): ReadonlyArray<ChatEvent> =>
  model.world.transcripts[terminal.address]?.events ?? []

/**
 * The chat scrolled to within a screen's reach of its top: time for the page
 * before. Its scroller is its own, or a bot session's whole column (app.css),
 * and runs bottom up, so the top is where scrollTop reaches -(height - view).
 */
/**
 * Keeps what a chat's reader is looking at where it is when content is added
 * above it: `mark` notes the row at the view's top and where it sits, `hold`
 * scrolls by exactly as far as that row moved, then notes it again. A reader at
 * the bottom is kept at the bottom, following the newest: the chat does it
 * itself, since WebKit (every browser on an iPhone) does not hold a reversed
 * scroller's bottom as content grows, and the chat drifted up page by page.
 */
export const chatAnchor = (scroller: HTMLElement, stream: HTMLElement) => {
  type Anchor = {
    el: Element
    top: number
    /** The content's and the view's heights when marked: unchanged, nothing was added, so nothing moves. */
    height: number
    view: number
    /** Where the scroller was when marked: a scroll since then is the reader's, and stays. */
    scrolled: number
    turn?: { start: string; end: string; path: ReadonlyArray<number> }
  }
  let anchor: Anchor | null = null
  /** The content's height when the reader was last seen at the bottom, or null when they were not. */
  let atBottom: number | null = null
  const mark = () => {
    const box = scroller.getBoundingClientRect()
    if (Math.abs(scroller.scrollTop) < 40) {
      anchor = null
      atBottom = scroller.scrollHeight
      return
    }
    atBottom = null
    // The very thing on screen near the view's top (a paragraph, a tool row),
    // not the turn around it: a turn can grow above the view while what the
    // reader sees stays put, and holding the turn would move them.
    const y = box.top + Math.min(120, box.height / 3)
    const seen =
      typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(box.left + box.width / 2, y)
        : null
    const el =
      seen && stream.contains(seen) && seen !== stream
        ? seen
        : [...stream.children].find((row) => row.getBoundingClientRect().bottom > box.top + 1)
    const turn = el && placeIn(el)
    anchor = el
      ? {
          el,
          top: el.getBoundingClientRect().top,
          height: scroller.scrollHeight,
          view: scroller.clientHeight,
          scrolled: scroller.scrollTop,
          ...(turn ? { turn } : {}),
        }
      : null
  }
  const placeIn = (el: Element) => {
    const turn = el.closest(".chat-turn")
    if (!turn || !stream.contains(turn)) return undefined
    const path: Array<number> = []
    for (let at: Element = el; at !== turn && at.parentElement; at = at.parentElement)
      path.unshift([...at.parentElement.children].indexOf(at))
    return {
      start: turn.getAttribute("data-start") ?? "",
      end: turn.getAttribute("data-end") ?? "",
      path,
    }
  }
  const hold = () => {
    // A reversed scroller's bottom is where scrollTop is 0. Only when the content
    // changed height, so a scroll under way while nothing grew is left alone.
    if (atBottom !== null) {
      if (scroller.scrollHeight !== atBottom && scroller.scrollTop !== 0) scroller.scrollTop = 0
      mark()
      return
    }
    // A smooth scroll (Scroll to latest) is under way while nothing grew:
    // setting scrollTop would stop it short.
    const grew =
      anchor !== null &&
      (scroller.scrollHeight !== anchor.height || scroller.clientHeight !== anchor.view)
    const el = grew && anchor && (anchor.el.isConnected ? anchor.el : redrawn(anchor))
    if (anchor && el) {
      // Less however far the reader scrolled since the mark: a flick can move
      // the view before its scroll event, and undoing that would pull them back.
      const scrolled = scroller.scrollTop - anchor.scrolled
      const moved = el.getBoundingClientRect().top + scrolled - anchor.top
      if (Math.abs(moved) >= 1) scroller.scrollTop += moved
    }
    mark()
  }
  // A turn is drawn anew when its key changes (the last turn once another
  // follows it): the same place in the turn that took its place.
  const redrawn = (was: Anchor) => {
    if (!was.turn) return null
    const turn = stream.querySelector(
      `.chat-turn[data-start="${was.turn.start}"], .chat-turn[data-end="${was.turn.end || "-"}"]`,
    )
    let el: Element | null = turn
    for (const at of was.turn.path) el = el?.children[at] ?? null
    return el
  }
  return { mark, hold }
}

export const NearTop = Mount.makeStream("ChatNearTop", {}, (node: HTMLElement) =>
  EffectStream.callback<true>(
    Effect.fnUntraced(function* (near) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const scroller = node
          const stream = node.querySelector<HTMLElement>(".chat-stream") ?? node
          // Asked early, within a screen and a half of the top, so the page is
          // usually here before the reader is; the app ignores an ask while one
          // is on its way or none is left.
          // Also asked whenever the Load earlier row itself is that close to
          // the view, measured on screen: that holds in every browser, however
          // it counts a bottom-up scroller's scrollTop.
          // `asked` is how tall the chat was when last looked at: a page that
          // made it no taller (it only lengthened a long turn's folded work)
          // asks for no other by itself, or a bot's day-long turn would be
          // read back to its start, page after page, with nothing to show.
          let asked = -1
          const check = () => {
            asked = stream.scrollHeight
            const reach = scroller.clientHeight * 1.5
            const left =
              scroller.scrollHeight - scroller.clientHeight - Math.abs(scroller.scrollTop)
            const row = stream.querySelector(".chat-earlier")
            const rowNear =
              row !== null &&
              row.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top - reach
            if (left < reach || rowNear) Queue.offerUnsafe(near, true)
          }
          // What the reader is looking at: the row at the view's top and where it
          // sits. Content added above it (an earlier page, the loading row) moves
          // the view back by exactly as far, before the browser paints, in every
          // browser (Safari has no scroll anchoring of its own). Only by the
          // difference, so a flick's momentum carries on. At the bottom the chat
          // follows its newest instead.
          const { mark, hold } = chatAnchor(scroller, stream)
          const scrolled = () => {
            mark()
            check()
          }
          scroller.addEventListener("scroll", scrolled, { passive: true })
          // A mutation observer runs after the DOM changes and before the frame
          // is painted: the anchor is held there. A page too short to fill the
          // view never scrolls, so the top is looked at again after it too.
          let frame = 0
          const changed = new MutationObserver(() => {
            hold()
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
              if (stream.scrollHeight !== asked) check()
            })
          })
          // A chat too short to scroll says nothing when the reader tries to:
          // the wheel turned up there asks, as a scroll to the top would.
          const wheeled = (event: WheelEvent) => {
            if (event.deltaY < 0 && scroller.scrollHeight <= scroller.clientHeight) check()
          }
          scroller.addEventListener("wheel", wheeled, { passive: true })
          changed.observe(node, { childList: true, subtree: true, characterData: true })
          // A height can change with no DOM change (an image loading, a font):
          // a resize observer runs after layout, before paint, too.
          const resized =
            typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => hold())
          for (const box of new Set([stream, scroller])) resized?.observe(box)
          mark()
          // A chat can open on a newest page shorter than that reach, or too
          // short to scroll at all (a phone): nothing would ever scroll it to
          // ask, so it is looked at once as it opens.
          frame = requestAnimationFrame(check)
          return () => {
            scroller.removeEventListener("scroll", scrolled)
            scroller.removeEventListener("wheel", wheeled)
            changed.disconnect()
            resized?.disconnect()
            cancelAnimationFrame(frame)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)

/**
 * Whether the reader is more than a screen (at least 600px) above the chat's
 * newest message: said once each time it changes, for the Scroll to latest button.
 */
export const AwayFromLatest = Mount.makeStream(
  "ChatAwayFromLatest",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    EffectStream.callback<boolean>(
      Effect.fnUntraced(function* (away) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const scroller = node.closest<HTMLElement>(".chat-scroll") ?? node
            let was = false
            // Where this tab left the chat, kept for the tab's session: back at the
            // same place on return; at the bottom it follows the bottom.
            const key = `throne.chat-scroll:${address}`
            const check = () => {
              const now = Math.abs(scroller.scrollTop) > Math.max(600, scroller.clientHeight)
              if (now !== was) Queue.offerUnsafe(away, now)
              was = now
              try {
                if (Math.abs(scroller.scrollTop) < 40) sessionStorage.removeItem(key)
                else sessionStorage.setItem(key, String(Math.round(scroller.scrollTop)))
              } catch {
                // No session storage (a private window's limits): nothing to keep.
              }
            }
            let left: number | null = null
            try {
              const kept = sessionStorage.getItem(key)
              left = kept === null ? null : Number(kept)
            } catch {
              left = null
            }
            const frame =
              left !== null && Number.isFinite(left)
                ? requestAnimationFrame(() => {
                    scroller.scrollTop = left!
                    check()
                  })
                : 0
            scroller.addEventListener("scroll", check, { passive: true })
            return () => {
              cancelAnimationFrame(frame)
              scroller.removeEventListener("scroll", check)
            }
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

let chatFileCount = 0

/**
 * The composer's files, as today's throne takes them (src/web ChatView): the +
 * opens the system's picker (any number of files), and a file pasted into the
 * message or dropped on the composer comes the same way. Each goes at once to
 * the agent's machine (/api/paste-file, under ~/.throne/uploads/dropped-files)
 * and is said as it goes, then landed with the path it has there, or refused.
 * Pasted text stays the textarea's own.
 */
export const ChatAttach = Mount.makeStream(
  "ChatAttach",
  { args: { machine: Schema.String } },
  (node: HTMLElement, { machine }) =>
    EffectStream.callback<ChatFile>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const send = (files: ReadonlyArray<File>) => {
              for (const file of files) {
                chatFileCount += 1
                const base: ChatFile = {
                  key: `f${Date.now().toString(36)}-${chatFileCount}`,
                  name: file.name || "pasted file",
                  image: file.type.startsWith("image/"),
                  state: "sending",
                  sent: 0,
                  size: file.size,
                  path: null,
                  error: null,
                }
                Queue.offerUnsafe(queue, base)
                let said = 0
                uploadable(file)
                  .then((ready) =>
                    uploadPasteWithProgress(ready, machine, (sent, total) => {
                      // A tenth at a time is enough to watch it go.
                      if (sent < total && sent - said < total / 10) return
                      said = sent
                      Queue.offerUnsafe(queue, { ...base, sent, size: total })
                    }),
                  )
                  .then(
                    (path) =>
                      Queue.offerUnsafe(queue, {
                        ...base,
                        state: "landed",
                        sent: base.size,
                        path,
                        name: file.name || (path.split("/").at(-1) ?? "file"),
                      }),
                    (error: unknown) =>
                      Queue.offerUnsafe(queue, {
                        ...base,
                        state: "failed",
                        error: uploadFailure(error),
                      }),
                  )
              }
            }
            const picker = filePicker(send)
            const onClick = (event: MouseEvent) => {
              const target = event.target as Element | null
              if (target?.closest("[data-chat-attach]")) picker.open()
            }
            const onPaste = (event: ClipboardEvent) => {
              const file = pastedFile(event.clipboardData)
              if (!file) return
              event.preventDefault()
              send([file])
            }
            const onDragOver = (event: DragEvent) => {
              if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
            }
            const onDrop = (event: DragEvent) => {
              const files = Array.from(event.dataTransfer?.files ?? [])
              if (files.length === 0) return
              event.preventDefault()
              send(files)
            }
            node.addEventListener("click", onClick)
            node.addEventListener("paste", onPaste)
            node.addEventListener("dragover", onDragOver)
            node.addEventListener("drop", onDrop)
            return () => {
              picker.dispose()
              node.removeEventListener("click", onClick)
              node.removeEventListener("paste", onPaste)
              node.removeEventListener("dragover", onDragOver)
              node.removeEventListener("drop", onDrop)
            }
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

/** The bytes of a file on `machine` (null: this one), as the Files viewer reads them. */
const fileSrc = (machine: string | null, path: string) =>
  `/api/file/raw?path=${encodeURIComponent(path)}${machine === null ? "" : `&host=${encodeURIComponent(machine)}`}`

const sizeOf = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MB`

/** The files a message will carry, each a chip: a thumbnail for an image, how far it got, why it failed. */
const ChatFiles = (
  h: Html.H<AppMessage>,
  id: string,
  machine: string | null,
  files: ReadonlyArray<ChatFile>,
) =>
  h.ul
    .class("chat-files mb-2 flex flex-wrap gap-2")
    .attr("aria-label", "Attached files")
    .children(
      files.map((file) =>
        h.li
          .key(file.key)
          .class(
            cx(
              "chat-file flex max-w-full min-w-0 items-center gap-2 rounded-input border bg-surface-deep py-1 pr-1 pl-1 text-12",
              file.state === "failed" ? "border-bad" : "border-line",
            ),
          )
          .attr("title", file.path ?? file.name)
          .children(
            file.image && file.path !== null
              ? h.img
                  .class("chat-file-thumb size-6 flex-none rounded-sm object-cover")
                  .attr("src", fileSrc(machine, file.path))
                  .attr("alt", "")
              : h.span
                  .class(
                    "chat-file-icon flex size-6 flex-none items-center justify-center text-muted",
                  )
                  .children(Icon(h, "file")),
            h.span.class("flex min-w-0 flex-col").children(
              h.span.class("chat-file-name min-w-0 truncate-1 text-strong").children(file.name),
              file.state === "sending"
                ? h.span
                    .class("chat-file-progress font-mono text-11 text-muted")
                    .attr("role", "status")
                    .children(
                      file.size > 0
                        ? `Uploading ${Math.min(100, Math.round((file.sent / file.size) * 100))}% of ${sizeOf(file.size)}`
                        : "Uploading…",
                    )
                : file.state === "failed"
                  ? h.span
                      .class("chat-file-error text-11 text-bad")
                      .attr("role", "alert")
                      .children(`Not attached: ${file.error ?? "it did not upload"}`)
                  : false,
            ),
            Button(h, {
              kind: "icon",
              icon: "close",
              ariaLabel: `Remove ${file.name}`,
            }).on("click", AppMessage.RemovedChatFile({ id, key: file.key })),
          ),
      ),
    )

/** A reply as Markdown, in claude.ai's chat layout. */
const Rich = (h: Html.H<AppMessage>, text: string) => Prose(h, text, { figures: true })

/** The slash commands the composer offers: Claude Code's own. */
export const slashCommands: ReadonlyArray<{ readonly name: string; readonly what: string }> = [
  { name: "/compact", what: "Summarize the conversation to free context" },
  { name: "/clear", what: "Start a new conversation in this terminal" },
  { name: "/model", what: "Switch the model for this session" },
  { name: "/review", what: "Review the changes on this branch" },
]

/** What the composer offers: the session's own commands, plugins' first; the few every session has until it says. */
export const commandsOffered = (
  model: AppModel,
  address: string,
): ReadonlyArray<{ readonly name: string; readonly what: string }> => {
  const own = model.sessionCommands[address] ?? []
  if (own.length === 0) return slashCommands
  const usual = new Set(slashCommands.map((command) => command.name))
  const rest = own
    .map((command) => ({ ...command, name: `/${command.name}` }))
    .filter((command) => !usual.has(command.name))
    .toSorted(
      (a, b) =>
        Number(b.source === "plugin" && !b.name.includes(":")) -
          Number(a.source === "plugin" && !a.name.includes(":")) || a.name.localeCompare(b.name),
    )
  return [...slashCommands, ...rest.map(({ name, description }) => ({ name, what: description }))]
}

/** Whether a message is one of the session's slash commands, which its prompt runs. */
export const isSessionCommand = (model: AppModel, terminal: Terminal, text: string): boolean => {
  const name = /^\/(\S+)/.exec(text)?.[1]
  return (
    name !== undefined &&
    !isOmpAgent(terminal) &&
    (model.sessionCommands[terminal.address] ?? []).some((command) => command.name === name)
  )
}

const chatInputs = new Map<string, ReturnType<typeof makeInput>>()
const makeInput = (id: string) => Html.ref(`Chat.input.${id}`, "textarea")
export const chatInput = (id: string) => {
  const held = chatInputs.get(id)
  if (held) return held
  const made = makeInput(id)
  chatInputs.set(id, made)
  return made
}

const preClass =
  "chat-pre mt-px overflow-y-auto rounded-control border border-line bg-fill px-3 py-2 font-mono text-12 whitespace-pre-wrap wrap-anywhere"
/** One of the three working dots. */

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
    .class("chat-diff mt-px mb-2 ml-4 overflow-x-auto rounded-surface border border-line bg-stage")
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
  initiallyOpen = false,
) => {
  const open = initiallyOpen !== (model.chatOpen[key] === true)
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

/** Each tool kind's glyph. */
export const toolIcon: Record<ToolKind, IconName> = {
  command: "tool-command",
  read: "tool-read",
  edit: "tool-edit",
  write: "tool-write",
  search: "search",
  list: "tool-list",
  fetch: "tool-web",
  web: "tool-web",
  subagent: "tool-subagent",
  todos: "tool-todos",
  mcp: "tool-mcp",
  skill: "tool-other",
  other: "tool-other",
}

/** Kinds whose target is code (a command, a pattern): set in mono. */
export const monoKinds = new Set<ToolKind>(["command", "search", "list", "mcp"])

/** How many lines of a tool's output show before "Show all". */
const clipLines = 12

/** A tool's output, its first lines and a way to the rest. */
const Output = (h: Html.H<AppMessage>, model: AppModel, key: string, output: string) => {
  const all = output.replace(/\n+$/, "").split("\n")
  const whole = model.chatOpen[`${key}:all`] === true || all.length <= clipLines
  return h.div.class("chat-output flex min-w-0 flex-col gap-1").children(
    h.pre.class(preClass).children(whole ? all.join("\n") : all.slice(0, clipLines).join("\n")),
    all.length > clipLines
      ? h.button
          .class("chat-output-more self-start text-12 text-muted underline hover:text-strong")
          .attr("type", "button")
          .on("click", AppMessage.ToggledChatItem({ key: `${key}:all` }))
          .children(whole ? "Show less" : `Show all ${all.length} lines`)
      : false,
  )
}

/** What a tool row shows when opened: the command, the diff, the range, then the output. */
const ToolDetail = (h: Html.H<AppMessage>, model: AppModel, key: string, event: ChatEvent) => {
  const label = toolLabel(event)
  const parts: Array<Html.Element<AppMessage, never, any, any, any>> = []
  const plan = planOf(event)
  if (plan !== undefined) parts.push(h.div.class("chat-plan text-ink").children(Prose(h, plan)))
  else if (label.kind === "command" && label.detail !== "")
    parts.push(h.pre.class(preClass, "chat-command text-strong").children(`$ ${label.detail}`))
  else if (
    (label.kind === "read" || label.kind === "edit" || label.kind === "write") &&
    event.target
  )
    parts.push(
      h.p
        .class("chat-path font-mono text-12 text-muted wrap-anywhere")
        .children(label.detail ? `${event.target} · ${label.detail}` : event.target),
    )
  else if (label.detail !== "")
    parts.push(
      h.p.class("chat-path font-mono text-12 text-muted wrap-anywhere").children(label.detail),
    )
  if (event.diff) parts.push(DiffCard(h, event.diff))
  // A plan's result repeats it, unless the person sent it back with their words.
  if (
    event.output &&
    (plan === undefined || label.failed) &&
    !(label.kind === "edit" && !label.failed)
  )
    parts.push(Output(h, model, key, event.output))
  const shots = Thumbs(h, event.images)
  if (shots) parts.push(shots)
  if (parts.length === 0 && event.input) parts.push(h.pre.class(preClass).children(event.input))
  return h.div.class("chat-io mt-1 mb-2 ml-5 flex min-w-0 flex-col gap-2").children(parts)
}

/** A tool call as one row: its glyph, the verb by state, what it acted on, quieter context after. */
const ToolLine = (h: Html.H<AppMessage>, model: AppModel, key: string, event: ChatEvent) => {
  const label = toolLabel(event)
  const edits =
    event.added !== undefined || event.removed !== undefined
      ? h.span
          .class("chat-counts inline-flex flex-none gap-2")
          .children(Counts(h, event.added ?? 0, event.removed ?? 0, "-", true))
      : false
  return Disclosure(
    h,
    model,
    key,
    h.span
      .class("chat-tool flex min-w-0 flex-1 items-center gap-2 text-13")
      .attr("data-tool", label.kind)
      .children(
        Icon(h, toolIcon[label.kind]).class(
          "size-3 flex-none",
          label.failed ? "text-bad" : label.running ? "text-working" : "text-muted",
        ),
        h.span
          .class(
            "chat-verb flex-none",
            label.failed ? "text-bad" : label.running ? "text-strong" : "text-muted",
          )
          .children(label.verb),
        h.span
          .class(
            "chat-target min-w-0 truncate-1 text-ink",
            monoKinds.has(label.kind) && "font-mono text-12",
          )
          .attr("title", label.kind === "command" ? label.detail : (event.target ?? ""))
          .children(label.target),
        label.context !== ""
          ? h.span
              .class("chat-context min-w-0 shrink truncate-1 text-12 text-faint")
              .children(label.context)
          : false,
        edits,
      ),
    () => ToolDetail(h, model, key, event),
    cx("chat-tool-fold", label.failed && "chat-tool-failed"),
  )
}

/** A subagent's task as its own row: who it is and what it was asked, its result when it ends. */
const SubagentLine = (h: Html.H<AppMessage>, model: AppModel, key: string, event: ChatEvent) =>
  Disclosure(
    h,
    model,
    key,
    h.span
      .class("chat-subagent flex min-w-0 flex-1 items-center gap-2 text-13")
      .children(
        Icon(h, "tool-subagent").class("size-3 flex-none text-accent"),
        h.span.class("chat-verb flex-none text-strong").children(event.name ?? "Subagent"),
        event.model
          ? h.span.class("chat-model flex-none text-12 text-muted").children(modelName(event.model))
          : false,
        h.span.class("chat-target min-w-0 truncate-1 text-ink").children(event.text ?? ""),
        event.done
          ? false
          : h.span.class("chat-context flex-none text-12 text-working").children("working"),
      ),
    () =>
      h.div
        .class("chat-subagent-body", nestClass)
        .children(
          event.done
            ? h.p
                .class("text-13 text-ink whitespace-pre-wrap wrap-anywhere")
                .children(event.summary ?? "Finished.")
            : h.p.class("text-13 text-muted").children("Still working."),
          (event.tools ?? []).length > 0
            ? h.ul
                .class("mt-1 grid gap-1")
                .children(
                  (event.tools ?? []).map((tool, i) =>
                    h.li
                      .key(String(i))
                      .class("flex min-w-0 gap-2 font-mono text-12 text-muted")
                      .children(
                        h.span.class("text-ink").children(tool.name),
                        h.span.class("truncate-1").children(tool.target),
                      ),
                  ),
                )
            : false,
        ),
    "chat-subagent-fold",
  )

const TodoList = (h: Html.H<AppMessage>, todos: ReadonlyArray<Todo>) =>
  h.ul
    .class("todos chat-progress-list mt-px mb-2 ml-4 grid gap-1 overflow-y-auto text-13")
    .children(
      todos.flatMap(
        (todo, index) =>
          [
            todo.phase && todo.phase !== todos[index - 1]?.phase
              ? h.li
                  .key(`phase${index}`)
                  .class("mt-1 text-12 font-medium text-muted wrap-anywhere")
                  .children(todo.phase)
              : false,
            h.li
              .key(String(index))
              .class(
                "todo flex min-w-0 items-baseline gap-2 wrap-anywhere",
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
                    "todo-box grid size-3 flex-none translate-y-px place-items-center rounded-input border",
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
          ] as const,
      ),
    )

const ProgressDock = (
  h: Html.H<AppMessage>,
  model: AppModel,
  id: string,
  events: ReadonlyArray<ChatEvent>,
  terminal: Terminal,
) => {
  const todos = events.findLast((event) => event.kind === "todos")?.todos
  const agents = terminal.live ? events.filter((event) => event.kind === "task" && !event.done) : []
  const dock = "chat-column w-full flex-none border-t border-line pt-1"
  const omp = isOmpAgent(terminal)
  return [
    todos && todos.length > 0
      ? Disclosure(
          h,
          model,
          `${id}:todos`,
          h.span
            .class("todos-head flex items-baseline gap-2")
            .children(
              h.span.class("font-medium text-ink").children(omp ? "Tasks" : "Todos"),
              h.span
                .class("text-12 tabular-nums")
                .children(
                  `${todos.filter((todo) => todo.state === "done").length} of ${todos.length} done`,
                ),
            ),
          () => TodoList(h, todos),
          `todos-dock ${dock}`,
          omp,
        )
      : false,
    agents.length > 0
      ? Disclosure(
          h,
          model,
          `${id}:subagents`,
          h.span
            .class("flex items-baseline gap-2")
            .children(
              h.span.class("font-medium text-ink").children("Subagents"),
              h.span
                .class("text-12 text-working tabular-nums")
                .children(`${agents.length} running`),
            ),
          () =>
            h.ul
              .class("chat-progress-list mb-2 ml-4 grid gap-1 overflow-y-auto text-13")
              .attr("aria-label", "Running subagents")
              .children(
                agents.map((agent, index) =>
                  h.li
                    .key(`${agent.id}:${index}`)
                    .class("flex min-w-0 items-center gap-2")
                    .attr("title", agent.text ?? "")
                    .children(
                      Icon(h, "tool-subagent").class("size-3 flex-none text-working"),
                      agent.name
                        ? h.span
                            .class("max-w-1/2 flex-none truncate-1 font-medium text-strong")
                            .children(agent.name)
                        : false,
                      agent.model
                        ? h.span
                            .class("chat-model flex-none text-12 text-muted")
                            .children(modelName(agent.model))
                        : false,
                      h.span.class("min-w-0 truncate-1 text-ink").children(agent.text ?? ""),
                    ),
                ),
              ),
          `subagents-dock ${dock}`,
          true,
        )
      : false,
  ] as const
}

/**
 * The session as turns, as orca's native chat draws it: each turn headed by
 * what the person asked, its work folded into one line even while it runs,
 * and its answer in full under it, the files it changed after.
 */
const Stream = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  events: ReadonlyArray<ChatEvent>,
  /** Earlier records are still to load: a first turn without its prompt is only partly here. */
  cut = false,
  /** Events added in front by earlier pages: indices less this are each row's lasting key. */
  base = 0,
) => {
  const id = idOf(terminal)
  const working = attention(terminal) === "working"
  const turns = turnsOf(events, cut).map((turn) => fromBase(turn, base))
  return turns.map((turn, at) => {
    const live = working && at === turns.length - 1
    const answer = turn.answer.filter(({ event }) => (event.text ?? "").trim() !== "")
    // A turn with nothing to show draws nothing: no empty block, no stray gap.
    if (!turn.prompt && turn.work.length === 0 && answer.length === 0 && turn.after.length === 0)
      return false
    // A turn's key is where it ends, which an earlier page never moves: the
    // first turn grows at its start as its earlier work arrives. The last turn
    // grows at its end instead, so it is known by its start until another follows.
    const next = turns[at + 1]
    return h.section
      .key(next ? `turn-to${next.index}` : `turn${turn.index}`)
      .attr("data-start", String(turn.index))
      .attr("data-end", next ? String(next.index) : "")
      .class("chat-turn flex min-w-0 flex-col gap-3", at > 0 && "mt-8", live && "chat-turn-live")
      .children(
        turn.prompt
          ? Prompt(h, model, id, turn.prompt, turn.index, machineOf(terminal.address))
          : false,
        turn.lead.map(({ event, index }) =>
          h.div
            .key(`l${index}`)
            .class("chat-text chat-answer text-ink")
            .children(Rich(h, event.text ?? "")),
        ),
        turn.work.length > 0
          ? Work(h, model, id, turn, live, cut && at === 0 && turn.prompt === undefined)
          : false,
        answer.map(({ event, index }) =>
          h.div
            .key(`a${index}`)
            .class("chat-text chat-answer text-ink")
            .children(Rich(h, event.text ?? "")),
        ),
        turn.after.map(({ event, index }) => After(h, id, event, index)),
      )
  })
}

/** Images in a chat as thumbnails, each opening full size. */
const Thumbs = (h: Html.H<AppMessage>, images: ReadonlyArray<string> | undefined) =>
  images && images.length > 0
    ? h.div.class("chat-images flex flex-wrap gap-2").children(
        images.map((src, at) =>
          h.button
            .key(src)
            .class(
              "chat-image overflow-hidden rounded-input border border-line hover:border-input-hover focus-visible:outline-2 focus-visible:outline-accent",
            )
            .attr("type", "button")
            .attr("aria-label", `Open image ${at + 1} full size`)
            .on("click", AppMessage.OpenedChatImage({ src }))
            .children(
              h.img
                .class("block h-auto max-h-[240px] w-auto max-w-full object-contain")
                .attr("src", src)
                .attr("alt", `Image ${at + 1}`)
                .attr("loading", "lazy")
                .attr("decoding", "async"),
            ),
        ),
      )
    : false

/** A turn's indices counted from the first event read, not the first loaded: stable keys. */
const fromBase = (turn: Turn, base: number): Turn =>
  base === 0
    ? turn
    : {
        ...turn,
        index: turn.index - base,
        lead: turn.lead.map((one) => ({ ...one, index: one.index - base })),
        work: turn.work.map((one) => ({ ...one, index: one.index - base })),
        answer: turn.answer.map((one) => ({ ...one, index: one.index - base })),
        after: turn.after.map((one) => ({ ...one, index: one.index - base })),
      }

/** The question an ask put, while throne still holds the ask. */
const askQuestion = (model: AppModel, id: string): string | undefined =>
  (
    model.world.asks.find((ask) => ask.id === id) ??
    model.world.closedAsks.find((ask) => ask.id === id)
  )?.question

/**
 * An answer from throne's Inbox, heading the turn it started: not a bubble of
 * the person's words but a quiet line, what they chose first and the question
 * under it. The agent reads the raw line; the person reads this.
 */
const InboxAnswers = (
  h: Html.H<AppMessage>,
  model: AppModel,
  lines: ReadonlyArray<InboxLine>,
  index: number,
) =>
  h.div
    .key(`p${index}`)
    .class("chat-prompt chat-user chat-inbox flex flex-col gap-2")
    .children(
      lines.map((line) => {
        const question = askQuestion(model, line.id)
        const summary = inboxSummary(line)
        const colon = summary.indexOf(": ")
        return h.div
          .key(line.id)
          .class("flex min-w-0 items-start gap-2")
          .attr("title", line.id)
          .children(
            Icon(h, "inbox").class("mt-1 size-3.5 flex-none text-accent"),
            h.div
              .class("flex min-w-0 flex-col gap-0.5")
              .children(
                h.p
                  .class("min-w-0 text-muted wrap-anywhere")
                  .children(
                    colon < 0
                      ? summary
                      : [
                          `${summary.slice(0, colon)} `,
                          h.span
                            .class("font-medium text-strong")
                            .children(summary.slice(colon + 2)),
                        ],
                  ),
                question !== undefined
                  ? h.p
                      .class("min-w-0 line-clamp-2 text-12 text-muted wrap-anywhere")
                      .children(question)
                  : false,
              ),
          )
      }),
    )

/** What the person asked, heading its turn. */
const Prompt = (
  h: Html.H<AppMessage>,
  model: AppModel,
  id: string,
  event: ChatEvent,
  index: number,
  machine: string | null,
) => {
  // A dropped or pasted picture reaches Claude Code as its path in the text:
  // the bubble shows the picture in its place.
  const paths = event.kind === "user" ? imagePaths(event.text ?? "") : []
  const images = [...(event.images ?? []), ...paths.map((path) => fileSrc(machine, path))]
  const text = paths.length > 0 ? withoutImagePaths(event.text ?? "") : (event.text ?? "")
  const inbox =
    event.kind === "user" && images.length === 0 ? inboxLines(event.text ?? "") : undefined
  if (inbox) return InboxAnswers(h, model, inbox, index)
  // Blocks a harness wrapped in tags (a job's post, a peer's message, a
  // reminder) and throne's own sent messages are metadata: each folds into
  // one line. Only the person's own words read as their bubble.
  const bracketed = event.kind === "user" ? bracketedOf(text) : undefined
  const own = bracketed ? bracketed.rest : text
  const sent = event.kind === "user" ? sentMessage(own) : undefined
  const folds = [
    ...(bracketed?.blocks ?? []).map((block) => {
      const inner = sentMessage(block.body)
      return { label: bracketedLabel(block), text: inner ? inner.text : block.body }
    }),
    ...(sent
      ? [
          {
            label: sent.from !== "" ? `Message from ${sent.from}` : "Message",
            text: sent.text,
          },
        ]
      : []),
  ]
  const words = sent ? "" : own
  if (event.kind === "note")
    return h.p
      .key(`p${index}`)
      .class("chat-prompt chat-note font-mono text-12 whitespace-pre-wrap wrap-anywhere text-muted")
      .children(event.text ?? "")
  const bubble =
    words !== "" || (images.length > 0 && folds.length === 0)
      ? h.div
          .class("chat-prompt chat-user flex flex-col gap-1 rounded-surface bg-here px-4 py-3")
          .children(
            Thumbs(h, images),
            words !== ""
              ? h.p
                  .class("chat-user-text font-medium text-strong whitespace-pre-wrap wrap-anywhere")
                  .children(words)
              : false,
          )
      : false
  if (folds.length === 0) return bubble ? bubble.key(`p${index}`) : false
  return h.div
    .key(`p${index}`)
    .class("chat-prompt-group flex min-w-0 flex-col gap-1")
    .children(
      bubble,
      folds.map((fold, at) =>
        Folded(h, model, `${id}:meta${index}:${at}`, fold.label, fold.text, bubble ? [] : images),
      ),
    )
}

/**
 * Metadata handed the agent as a prompt (a job's post, a peer session's or
 * throne's message, a reminder): one folded line, what it is and its first
 * words, that opens onto the whole of it.
 */
const Folded = (
  h: Html.H<AppMessage>,
  model: AppModel,
  key: string,
  label: string,
  text: string,
  images: ReadonlyArray<string>,
) =>
  Disclosure(
    h,
    model,
    key,
    h.span.class("chat-meta-line flex min-w-0 flex-1 items-baseline gap-2").children(
      h.span.class("flex-none").children(label),
      h.span.class("min-w-0 truncate-1 text-12").children(
        text
          .split("\n")
          .map((line) => line.replace(/<[^>]+>/g, "").trim())
          .find((line) => line !== "") ?? "",
      ),
    ),
    () =>
      h.div
        .class("chat-meta-body flex min-w-0 flex-col gap-2", nestClass)
        .children(
          Thumbs(h, images),
          text !== ""
            ? h.p.class("text-13 text-ink whitespace-pre-wrap wrap-anywhere").children(text)
            : false,
        ),
    "chat-prompt chat-meta",
  )

/** How much of the last prompt the pinned strip carries: a long one is cut, then clamped to two lines. */
const pinnedChars = 280

/**
 * What a prompt says, metadata aside: the person's own words, else what its
 * first folded block is ("Job exa-mail: New email…", "Jessica: STOP…").
 */
const spokenOf = (text: string): string => {
  const bracketed = bracketedOf(text)
  const own = bracketed ? bracketed.rest : text
  const sent = sentMessage(own)
  if (sent) return sent.from !== "" ? `${sent.from}: ${sent.text}` : sent.text
  if (own !== "") return own
  const first = bracketed?.blocks[0]
  return first ? `${bracketedLabel(first)}: ${bracketedPreview(first)}` : ""
}

/** The last thing the person sent, as the pinned strip shows it: its start, its images counted. */
export const lastPrompt = (events: ReadonlyArray<ChatEvent>) => {
  const last = events.findLast((event) => event.kind === "user")
  if (!last) return undefined
  const paths = imagePaths(last.text ?? "")
  const images = (last.images?.length ?? 0) + paths.length
  const inbox = images > 0 ? undefined : inboxLines(last.text ?? "")
  const text = (
    inbox ? inbox.map(inboxSummary).join(" · ") : spokenOf(withoutImagePaths(last.text ?? ""))
  )
    .replace(/\s+/g, " ")
    .trim()
  const cut = text.length > pinnedChars ? `${text.slice(0, pinnedChars).trimEnd()}…` : text
  if (cut !== "") return cut
  return images > 0 ? (images === 1 ? "An image" : `${images} images`) : undefined
}

/**
 * The last prompt, pinned over the chat's top while it is scrolled out of view,
 * so the reader knows what they last asked. A sticky line of no height holds it
 * (an agent's chat and a bot's scrolling session alike): showing it never moves
 * the chat. Opaque, the theme's ink, since the chat scrolls under it.
 */
const PinnedPrompt = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  events: ReadonlyArray<ChatEvent>,
) => {
  const text = lastPrompt(events)
  const shown = text !== undefined && model.promptOutOfView[terminal.address] === true
  // The holder is always drawn, only its bar comes and goes: a child appearing
  // in front of the scroller would draw the scroller anew, and the view's
  // mounts would be left watching the one that was taken away.
  return h.div.class("chat-pinned sticky top-0 z-10 h-0 flex-none").children(
    !shown
      ? false
      : h.div
          .class("chat-pinned-bar absolute inset-x-0 top-0 border-b border-line bg-surface")
          .children(
            h.button
              .class(
                "chat-column flex w-full cursor-pointer items-baseline gap-2 py-2 text-left hover:bg-here focus-visible:outline-2 focus-visible:outline-accent",
              )
              .attr("type", "button")
              .attr("aria-label", `Your last message: ${text} (scroll to it)`)
              .on("click", AppMessage.ClickedPinnedPrompt({ address: terminal.address }))
              .children(
                h.span.class("flex-none text-12 text-muted").children("You"),
                h.p
                  .class("chat-pinned-text min-w-0 line-clamp-2 text-13 text-strong wrap-anywhere")
                  .children(text),
              ),
          ),
  )
}

/**
 * Whether the chat's last prompt is in view: said once each time it changes.
 * In view is any of it below the pinned bar's reach at the scroller's top.
 */
export const LastPromptSeen = Mount.makeStream("ChatLastPromptSeen", {}, (node: HTMLElement) =>
  EffectStream.callback<boolean>(
    Effect.fnUntraced(function* (seen) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          // Mounted on the chat view: its scroller is inside it.
          const scroller = node.querySelector<HTMLElement>(".chat-scroll") ?? node
          let was = true
          let frame = 0
          const check = () => {
            frame = 0
            const prompts = node.querySelectorAll(".chat-user")
            const last = prompts[prompts.length - 1]
            let now = true
            if (last) {
              const box = scroller.getBoundingClientRect()
              const at = last.getBoundingClientRect()
              now = at.bottom > box.top + 24 && at.top < box.bottom
            }
            if (now !== was) Queue.offerUnsafe(seen, now)
            was = now
          }
          const soon = () => {
            if (frame === 0) frame = requestAnimationFrame(check)
          }
          scroller.addEventListener("scroll", soon, { passive: true })
          const changed = new MutationObserver(soon)
          changed.observe(node, { childList: true, subtree: true })
          const resized = new ResizeObserver(soon)
          resized.observe(scroller)
          soon()
          return () => {
            cancelAnimationFrame(frame)
            scroller.removeEventListener("scroll", soon)
            changed.disconnect()
            resized.disconnect()
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)

/** A turn's duration and activity, opening on demand to show narration and tool runs. */
const Work = (
  h: Html.H<AppMessage>,
  model: AppModel,
  id: string,
  turn: Turn,
  live: boolean,
  partial = false,
) => {
  const key = `${id}:work${turn.index}`
  const open = model.chatOpen[key] === true
  return h.div
    .key(key)
    .class("chat-work min-w-0", open && "chat-work-open", live && "chat-work-live")
    .children(
      h.button
        .class(
          "chat-work-head flex min-h-child w-full cursor-pointer items-center gap-2 text-left text-13 text-muted hover:text-strong",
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
          h.span
            .class("chat-work-line min-w-0 truncate-1", live && "text-ink")
            .children(
              partial && "Earlier work (scroll up for the rest) · ",
              workLine(turn, live, model.now),
            ),
        ),
      open
        ? h.div
            .class("chat-work-body flex min-w-0 flex-col gap-2", nestClass)
            .children(WorkBody(h, model, id, turn))
        : false,
    )
}

/** A turn's work in order: what the agent wrote, in full, and its tool calls grouped into runs. */
const WorkBody = (h: Html.H<AppMessage>, model: AppModel, id: string, turn: Turn) => {
  const out: Array<Html.Element<AppMessage, never, any, any, any>> = []
  let run: Array<{ event: ChatEvent; index: number }> = []
  const flush = () => {
    if (run.length === 0) return
    if (run.length === 1) {
      const { event, index } = run[0]!
      out.push(ToolLine(h, model, `${id}:${index}`, event))
    } else {
      const items = run
      const first = items[0]!.index
      const failed = items.filter(({ event }) => toolLabel(event).failed).length
      out.push(
        Disclosure(
          h,
          model,
          `${id}:run${first}`,
          h.span
            .class("chat-run-line flex min-w-0 flex-1 items-center gap-2 text-13")
            .children(
              h.span
                .class("chat-run-glyphs inline-flex flex-none gap-1 text-muted")
                .children(
                  [...new Set(items.map(({ event }) => toolLabel(event).kind))]
                    .slice(0, 3)
                    .map((kind) => Icon(h, toolIcon[kind]).class("size-3")),
                ),
              h.span
                .class("chat-verb min-w-0 truncate-1 text-ink")
                .children(runLine(items.map(({ event }) => event))),
              failed > 0
                ? h.span.class("flex-none text-12 text-bad").children(`· ${failed} failed`)
                : false,
            ),
          () =>
            h.div
              .class("chat-run flex min-w-0 flex-col", nestClass)
              .children(
                items.map(({ event, index }) => ToolLine(h, model, `${id}:${index}`, event)),
              ),
          "chat-run-fold",
        ),
      )
    }
    run = []
  }
  for (const { event, index } of turn.work) {
    if (event.kind === "tool") {
      run.push({ event, index })
      continue
    }
    if (event.kind === "todos") continue
    flush()
    switch (event.kind) {
      case "text":
        out.push(
          h.div
            .key(`n${index}`)
            .class("chat-text chat-narration text-ink")
            .children(Rich(h, event.text ?? "")),
        )
        break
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
                .class("chat-thinking text-13 text-muted italic", nestClass)
                .children(event.text ?? ""),
          ),
        )
        break
      case "task":
        out.push(SubagentLine(h, model, `${id}:${index}`, event))
        break
      case "spawn":
        out.push(
          h.div
            .key(`s${index}`)
            .class("chat-spawn flex flex-wrap items-baseline gap-2 py-1 text-12")
            .children(
              h.span.class("text-muted").children("Started"),
              h.span.class("mono font-mono text-strong").children(event.text ?? ""),
              h.span.class("muted text-muted").children("in a terminal beside it"),
            ),
        )
        break
      case "note":
        out.push(
          h.p
            .key(`o${index}`)
            .class("chat-note text-12 text-muted")
            .children(event.text ?? ""),
        )
        break
      default:
        break
    }
  }
  flush()
  return out
}

/** What ends a turn after its answer: the files it changed, an interruption. */
const After = (h: Html.H<AppMessage>, id: string, event: ChatEvent, index: number) => {
  if (event.kind === "interrupted")
    return h.p
      .key(`i${index}`)
      .class("chat-interrupted self-center text-12 text-bad")
      .children("Interrupted")
  // A command the session ran itself, then its answer, whose lines keep their columns.
  if (event.kind === "note")
    return h.p
      .key(`n${index}`)
      .class(
        "chat-note chat-command overflow-x-auto font-mono text-12 whitespace-pre-wrap text-muted",
      )
      .children(event.text ?? "")
  const files = event.files ?? []
  const added = files.reduce((sum, f) => sum + f.added, 0)
  const removed = files.reduce((sum, f) => sum + f.removed, 0)
  return (
    h.a
      .key(`e${index}`)
      .class(
        "chat-rollup my-1 inline-flex items-baseline gap-3 self-start rounded-control border border-faint bg-plate-deep px-3 py-2 text-13 text-ink no-underline hover:border-accent",
      )
      .attr("href", href(agentRoute(id, "changes")))
      // Opens the Changes tab beside it (an old link's route does the same).
      .on("click", AppMessage.OpenedPaneView({ page: id, view: "changes" }), {
        preventDefault: true,
      })
      .children(
        h.span.children(`${files.length} ${files.length === 1 ? "file" : "files"} changed`),
        Counts(h, added, removed, "-"),
        h.span.class("chat-rollup-open text-12 text-accent").children("Changes"),
      )
  )
}

/**
 * An agent's page as a chat: the stream, the open question or permission as
 * the same card Now shows, a live working line while it works, the todo list
 * docked above the composer, and the composer, which types into the terminal.
 */
/**
 * An agent's reply as it streams: text as it is written, its
 * thinking folded under a line, a tool call with its input building up. The
 * transcript takes over once each message is whole.
 */
const LiveTurn = (
  h: Html.H<AppMessage>,
  live: SdkLive | undefined,
  shown: ReadonlyArray<ShownBlock>,
  /** An omp agent's status can lag its stream's first words: what it drew shows anyway. */
  early: boolean,
) => {
  if (!live || (shown.length === 0 && live.error === null)) return false
  // A turn that ended without an end event leaves no draft: once herdr-core says
  // it is over, it stays gone until the transcript takes it. omp's first words
  // may come before its status does, so its stream is trusted from the start.
  if (!early && !live.busy && !live.done && live.error === null) return false
  return h.div.class("chat-live flex flex-col gap-2").children(
    shown.map(({ index, block, text }) =>
      block.kind === "text"
        ? // As the answer the transcript will show, each new word fading in.
          h.div
            .key(`live-${live.message ?? ""}-${index}`)
            .class("chat-text chat-answer chat-live-text text-ink")
            .children(Prose(h, text, { words: "live-word" }))
        : block.kind === "thinking"
          ? h.details
              .key(`live-${live.message ?? ""}-${index}`)
              .class("chat-live-thinking text-13 text-muted")
              .children(h.summary.class("cursor-pointer italic").children("Thinking…"), text)
          : LiveTool(h, `live-${live.message ?? ""}-${index}`, block.name ?? "Tool", text),
    ),
    // While it works, the chat's own working line says so, from herdr-core's status
    // (the runner reports it there); the stream adds only what it has written.
    live.error !== null &&
      h.p.class("chat-live-error text-13 text-bad").attr("role", "alert").children(live.error),
  )
}

/** A tool call still being written: its row as it will read once called, its input as far as it has come. */
const LiveTool = (h: Html.H<AppMessage>, key: string, name: string, input: string) => {
  const label = toolLabel({ kind: "tool", name, input: partialInput(input) } as ChatEvent)
  return h.div
    .key(key)
    .class("chat-live-tool flex min-w-0 items-baseline gap-2 text-13")
    .children(
      h.span.class("chat-verb flex-none text-muted").children(label.verb),
      h.span
        .class("mono min-w-0 truncate-1 font-mono text-12 text-ink")
        .children(label.target === name && label.kind !== "other" ? "" : label.target),
      label.context !== "" &&
        h.span.class("min-w-0 truncate-1 text-12 text-muted").children(label.context),
    )
}

/** One quiet select under the composer: the session's model or effort, switched with its slash command. */
const SettingSelect = (
  h: Html.H<AppMessage>,
  id: string,
  setting: "model" | "effort",
  current: string | undefined,
  choices: ReadonlyArray<string>,
  name: (value: string) => string,
  hint: string,
  className: string,
) =>
  h.select
    .class(
      cx(
        `chat-${setting} h-6 cursor-pointer truncate rounded-control border-0 bg-transparent px-1 text-12 text-muted hover:bg-fill hover:text-strong focus-visible:bg-fill focus-visible:text-strong focus-visible:outline-none`,
        className,
      ),
    )
    .attr("aria-label", setting === "model" ? "Model" : "Thinking effort")
    .attr("title", current === undefined ? hint : `${hint} · ${current}`)
    .value(current ?? "")
    .on("change", ({ value }) =>
      value === "" || value === current
        ? undefined
        : AppMessage.PickedSessionSetting({ id, setting, value }),
    )
    .children(
      current === undefined
        ? h.option
            .key("")
            .attr("value", "")
            .disabled(true)
            .selected(true)
            .children(setting === "model" ? "Model" : "Effort")
        : false,
      current !== undefined && !choices.includes(current)
        ? h.option.key(current).attr("value", current).selected(true).children(name(current))
        : false,
      choices.map((one) =>
        h.option
          .key(one)
          .attr("value", one)
          .selected(one === current)
          .children(name(one)),
      ),
    )

/**
 * What an omp agent's machine names for its model picker: its roles (`@slow`)
 * and the models its config lists, with its thinking levels. The picker reads
 * the full catalog itself, so it is not held here.
 */
export const ChatOmpCatalog = Mount.makeStream(
  "ChatOmpCatalog",
  { args: { machine: Schema.String } },
  (_node: HTMLElement, { machine }) =>
    EffectStream.callback<OmpCatalog>(
      Effect.fnUntraced(function* (queue) {
        const harness = yield* Effect.promise(() => loadHarnesses(machine))
        const omp = harness.ok ? harness.value.find((one) => one.id === "omp") : undefined
        if (!omp) return
        Queue.offerUnsafe(queue, {
          models: omp.models,
          aliases: omp.aliases,
          efforts: omp.effortLevels.length > 0 ? omp.effortLevels : ompEffortLevels,
        })
      }),
    ),
)

// Without live metadata, use the model list from the machine running omp.
const OmpWindows = Mount.makeStream(
  "OmpWindows",
  { args: { machine: Schema.String } },
  (_node: HTMLElement, { machine }) =>
    EffectStream.callback<Record<string, number>>(
      Effect.fnUntraced(function* (queue) {
        const read = yield* Effect.promise(() => loadOmpModels(machine, false))
        const windows: Record<string, number> = {}
        if (read.ok) {
          for (const row of read.value.models)
            if (row.contextWindow > 0) windows[row.selector] = row.contextWindow
        }
        Queue.offerUnsafe(queue, windows)
      }),
    ),
)

/** A session's model and effort, each switchable, and how full its context is. */
const SessionBar = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, id: string) => {
  const omp = isOmpAgent(terminal)
  const machine = machineOf(terminal.address) ?? ""
  const catalog = omp ? model.ompCatalogs?.[machine] : undefined
  const settings = sessionSettingsOf(
    model.world.transcripts[terminal.address]?.records ?? [],
    model.sdkLive[terminal.address]?.meta,
    terminal.labels,
    model.sdkLive[terminal.address]?.efforts,
    model.world.providers,
    omp ? (catalog ?? null) : undefined,
  )
  const used = settings.window > 0 ? settings.used : undefined
  const percent = used === undefined ? 0 : Math.min(100, Math.round((used / settings.window) * 100))
  const tone = percent >= 85 ? "bg-bad" : percent >= 60 ? "bg-ansi-yellow" : "bg-accent"
  const bar = h.div.class("chat-session mt-1 flex min-w-0 items-center gap-1 px-1").children(
    omp
      ? ModelPicker(h, {
          key: `chat-model:${id}`,
          props: {
            id: `chat-model-${terminal.address.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`,
            label: "Model",
            value: settings.model ?? "",
            source: {
              kind: "omp",
              machine,
              configured: catalog?.models ?? [],
              aliases: catalog?.aliases ?? {},
            },
            allowDefault: false,
            variant: "quiet",
          },
          onEmit: {
            Chose: ({ value }) => AppMessage.PickedSessionSetting({ id, setting: "model", value }),
          },
        })
      : SettingSelect(
          h,
          id,
          "model",
          settings.model,
          modelAliases,
          modelName,
          "Switch the model (/model)",
          "max-w-40",
        ),
    SettingSelect(
      h,
      id,
      "effort",
      settings.effort,
      omp ? (catalog?.efforts ?? ompEffortLevels) : effortLevels,
      (one) => one,
      omp ? "Switch the thinking effort (/effort)" : "Switch the effort (/effort)",
      omp ? "max-w-40 flex-none shrink-0" : "max-w-40",
    ),
    used !== undefined &&
      h.span
        .class(
          "chat-context-use ml-auto flex flex-none items-center gap-2 font-mono text-11 text-muted",
        )
        .attr(
          "aria-label",
          `Context: ${tokenCount(used)} of ${tokenCount(settings.window)} tokens, ${percent}%`,
        )
        .attr("title", `${used.toLocaleString()} of ${settings.window.toLocaleString()} tokens`)
        .children(
          h.span
            .class("relative inline-block h-1 w-12 overflow-hidden rounded-full bg-badge")
            .attr("aria-hidden", "true")
            .children(
              h.span.class("absolute inset-y-0 left-0", tone).style({ width: `${percent}%` }),
            ),
          h.span
            .attr("aria-hidden", "true")
            .children(`${tokenCount(used)} / ${tokenCount(settings.window)}`),
        ),
  )
  if (catalog && !catalog.windows && settings.used !== undefined && !settings.window)
    return bar.onMount(
      OmpWindows({ machine }).pipe(
        Mount.map((windows) =>
          AppMessage.LoadedOmpCatalog({ machine, catalog: { ...catalog, windows } }),
        ),
      ),
    )
  return omp && catalog === undefined
    ? bar.onMount(
        ChatOmpCatalog({ machine }).pipe(
          Mount.map((loaded) => AppMessage.LoadedOmpCatalog({ machine, catalog: loaded })),
        ),
      )
    : bar
}

export const ChatView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  name: string = terminal.title,
  /** Where its terminal is, when not beside the chat in the same view (a bot's own tab). */
  terminalAt?: AppRoute,
  /** What the stream says while the session is read: the composer works meanwhile. */
  reading: string = `Loading ${name}'s session…`,
  /** Drawn as its page's pane's main side: its asks can be left to the pane's Asks tab. */
  inPane: boolean = false,
) => {
  const id = idOf(terminal)
  const transcript = model.world.transcripts[terminal.address]
  const events = chatOf(model, terminal)
  const live = model.sdkLive[terminal.address]
  const ompAgent = isOmpAgent(terminal)
  const liveWords = live && livePrompt(live, events)
  const reply = LiveTurn(h, live, live ? onScreen(live, events) : [], ompAgent)
  const liveHere = liveWords !== undefined || reply !== false
  // An omp agent works before its session exists: its first reply is still to be written.
  const waiting = ompAgent && terminal.status?.state === "working"
  // Before its first turn ends: launched, before herdr-core's status says anything, or working.
  const ompFirst =
    ompAgent && terminal.live && terminal.turn === 0 && terminal.status?.state !== "error"
  const kind = attention(terminal)
  const openAsks = agentAsks(model.world, terminal).open
  const asksBeside = inPane && paneShowsAsks(model, pageOf(terminal))
  const blocked =
    kind === "needs-you" &&
    !answeredHere(model.world, terminal) &&
    (ompAgent ||
      questionOf(terminal) !== undefined ||
      permissionOf(terminal) !== undefined ||
      asksTrust(terminal))
  const showDialog = blocked && !(ompAgent && openAsks.some((ask) => ask.agent?.source === "hook"))
  // Plan mode's dialog, when the mod mirrored it: that ask carries the plan, read
  // from its file when the call holds none, and takes the person's words for what
  // to change. It stands in the dialog's card here, Asks tab beside or not, but
  // only when it can approve: without the dialog's option it takes changes only,
  // and the dialog's own card keeps Approve.
  const mirrored = openAsks.find(isPlanAsk)
  const planAsk = ompAgent
    ? mirrored
    : showDialog &&
        permissionOf(terminal)?.trim().toLowerCase() === "approve plan" &&
        mirrored?.options.length
      ? withWholePlan(mirrored, pendingPlan(events))
      : undefined
  const key = `chat:${id}`
  const draft = draftOf(model, key)
  const slash = /^\/\S*$/.test(draft)
    ? commandsOffered(model, terminal.address)
        .filter((command) => command.name.startsWith(draft))
        .slice(0, 50)
    : []
  const files = model.chatFiles[id] ?? []
  const machine = machineOf(terminal.address)
  const uploading = files.some((file) => file.state === "sending")
  const landed = files.some((file) => file.state === "landed")
  const transfer = model.draftTransfers[id]
  const sending = model.chatSending[id]
  const sendable =
    (draft.trim() !== "" || landed) && !blocked && !uploading && !transfer && !sending
  const missing = () =>
    h.div
      .class("chat-missing flex flex-col items-start gap-3 py-6")
      .children(
        h.p
          .class("empty text-13 text-muted")
          .attr("role", "status")
          .children(`Can't find ${name}'s session — open the terminal.`),
        terminalAt
          ? h.a.class(buttonClass()).attr("href", href(terminalAt)).children("Open the terminal")
          : Button(h, { label: "Open the terminal" }).on(
              "click",
              AppMessage.ToggledAgentView({ id, view: "terminal" }),
            ),
      )
  const pendingStatus = waiting ? `Waiting for ${name}'s reply…` : reading
  const busy =
    !liveHere &&
    (transcript === undefined ||
      (transcript.state === "unknown" && (waiting || ompFirst)) ||
      (transcript.state === "present" && events.length === 0 && waiting))
  return h.section
    .class("chat-view flex min-h-0 min-w-0 flex-1 flex-col bg-plate")
    .attr("aria-label", `Chat with ${terminal.title}`)
    .attr("aria-busy", busy ? "true" : "false")
    .onMount(
      LastPromptSeen().pipe(
        Mount.map((seen) => AppMessage.SawLastPrompt({ address: terminal.address, seen })),
      ),
    )
    .children(
      PinnedPrompt(h, model, terminal, events),
      h.div
        .class("chat-scroll flex min-h-0 flex-1 flex-col-reverse overflow-y-auto")
        .attr("data-chat", terminal.address)
        .onMount(
          NearTop().pipe(Mount.map(() => AppMessage.ReachedChatTop({ address: terminal.address }))),
        )
        .children(
          h.div
            .class("chat-stream chat-column flex w-full flex-col gap-2 pt-6 pb-4")
            .attr("aria-live", "polite")
            .onMount(
              AwayFromLatest({ address: terminal.address }).pipe(
                Mount.map((away) => AppMessage.ScrolledChat({ address: terminal.address, away })),
              ),
            )
            .children(
              // The chat opens on its newest page; scrolled to the top it reads the one before.
              transcript?.older
                ? h.div
                    .key("earlier")
                    .class(
                      // One height whether it loads or offers to: the chat under it never shifts.
                      "chat-earlier flex h-8 flex-none items-center justify-center gap-2 self-center text-12 text-muted",
                    )
                    .children(
                      transcript.loadingOlder === true
                        ? [
                            h.span
                              .class(
                                "chat-earlier-spin size-3 animate-spin rounded-full border-2 border-muted border-t-transparent",
                              )
                              .attr("aria-hidden", "true"),
                            h.span.attr("role", "status").children("Loading earlier…"),
                          ]
                        : Button(h, {
                            kind: "link",
                            label: "Load earlier",
                            hook: "chat-load-earlier",
                          }).on("click", AppMessage.ReachedChatTop({ address: terminal.address })),
                    )
                : transcript?.state === "present" && transcript.records.length > 0
                  ? h.p
                      .key("earlier")
                      .class(
                        "chat-start flex h-8 flex-none items-center self-center text-12 text-muted",
                      )
                      .children("Start of conversation")
                  : false,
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
                : false,
              // Nothing to show yet, its session not written: its shape while waiting.
              busy ? ChatSkeleton(h, pendingStatus) : false,
              // The read failed or found no session: said so once nothing is on its way.
              transcript?.state === "unknown" && !liveHere && !busy ? missing() : false,
              // A session with nothing in it says so, unless a reply is under way.
              transcript?.state === "present" && events.length === 0 && !liveHere && !waiting
                ? h.p.class("empty text-13 text-muted").children("Nothing said yet.")
                : false,
              Stream(h, model, terminal, events, Boolean(transcript?.older), transcript?.base ?? 0),
              liveWords !== undefined
                ? Prompt(
                    h,
                    model,
                    id,
                    { kind: "user", text: liveWords },
                    events.length,
                    machineOf(terminal.address),
                  )
                : false,
              reply,
              planAsk !== undefined
                ? h.div
                    .key(`ask-${planAsk.id}`)
                    .class("chat-card chat-ask chat-plan mt-2")
                    .attr("data-ask", planAsk.id)
                    .children(AskCard(h, model, planAsk, false))
                : showDialog
                  ? h.div.class("chat-card mt-2").children(AgentCard(h, model, terminal, false))
                  : false,
              // What it asked with ask_user, answerable here as in the Inbox. A
              // Claude Code hook's ask mirrors the dialog its status card above
              // draws; omp has no such card, so its hook's asks are drawn here.
              // While the pane beside shows its Asks tab, they are there instead.
              ...(asksBeside ? [] : openAsks)
                .filter((ask) => ask !== planAsk && (ask.agent?.source !== "hook" || ompAgent))
                .map((ask) =>
                  h.div
                    .key(`ask-${ask.id}`)
                    .class("chat-card chat-ask mt-2")
                    .attr("data-ask", ask.id)
                    .children(AskCard(h, model, ask, false, false, null, true)),
                ),
              kind === "working"
                ? h.p
                    .class("chat-working mt-2 flex flex-wrap items-center gap-3 text-13 text-ink")
                    .attr("role", "status")
                    .children(
                      Orb(h),
                      h.span
                        .class("chat-working-text min-w-0")
                        .children(terminal.status?.msg ?? "Working"),
                      h.span
                        .class("mono muted font-mono text-12 text-muted")
                        .children(elapsed(model.now - (terminal.statusMs ?? model.now))),
                      // A phone shows no terminal and has no Esc: neither is offered there.
                      !model.narrow &&
                        Button(h, { kind: "link", hook: "link-button", label: "Terminal" }).on(
                          "click",
                          AppMessage.ToggledAgentView({ id, view: "terminal" }),
                        ),
                      !model.narrow &&
                        h.span.class("muted small text-12 text-muted").children("Esc interrupts"),
                    )
                : false,
            ),
        ),
      ProgressDock(h, model, id, events, terminal),
      // What mods draw at Claude Code's prompt (a companion), above the composer that stands for it.
      h.div
        .key(`prompt-slots-${terminal.address}`)
        .class(
          "prompt-slots chat-column relative flex w-full flex-none items-end justify-end gap-3 pt-1",
        )
        .attr("role", "group")
        .attr("aria-label", "Drawn by mods at the prompt")
        .onMount(
          PromptSlots({ address: terminal.address }).pipe(
            Mount.map((commands) =>
              AppMessage.LoadedSessionCommands({ address: terminal.address, commands }),
            ),
          ),
        ),
      h.form
        .class("compose chat-compose chat-column relative w-full flex-none")
        .on("submit", AppMessage.SentChat({ id }), { preventDefault: true })
        .onMount(
          ChatAttach({ machine: machine ?? "" }).pipe(
            Mount.map((file) => AppMessage.ChangedChatFile({ id, file })),
          ),
        )
        .children(
          sending &&
            h.p
              .class("mb-2 truncate text-13 text-muted")
              .attr("role", "status")
              .children(`Sending… ${sending.text}`),
          transfer === "conflict" &&
            h.p
              .class("mb-2 text-13 text-strong")
              .attr("role", "alert")
              .children(
                "Review the draft in Terminal. Clear it there, then return to Chat to send.",
              ),
          // Scrolled up a screen or more: a way back to the newest, saying what is new since.
          terminal.address in model.chatAway &&
            (() => {
              const fresh = events.length - (model.chatAway[terminal.address] ?? events.length)
              return h.button
                .key("latest")
                .class(
                  "chat-latest absolute bottom-full left-1/2 mb-2 flex h-8 min-w-8 -translate-x-1/2 cursor-pointer items-center justify-center gap-1 rounded-full border bg-surface-deep px-2 text-12 text-strong hover:text-accent",
                )
                .attr("type", "button")
                .attr("aria-label", "Scroll to latest")
                .attr("title", "Scroll to latest")
                .on("click", AppMessage.ClickedLatest({ address: terminal.address }))
                .children(
                  Icon(h, "down"),
                  fresh > 0 && h.span.class("chat-latest-new font-medium").children(`${fresh} new`),
                )
            })(),
          slash.length > 0 &&
            h.ul
              .class(
                "slash-list absolute right-4 bottom-full left-4 z-20 max-h-80 overflow-y-auto rounded-surface border border-faint bg-surface-deep py-1 shadow-float",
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
          files.length > 0 && ChatFiles(h, id, machine, files),
          // What is queued for the agent and not yet taken: each can be pulled
          // back into the box to edit, or removed, until the agent's next step.
          (terminal.queued ?? []).length > 0 &&
            h.ul
              .class("chat-queued mb-2 flex flex-col gap-1")
              .attr("aria-label", "Queued")
              .children(
                (terminal.queued ?? []).map((one) =>
                  h.li
                    .key(one.id)
                    .class(
                      "chat-queued-item flex min-w-0 items-start gap-3 rounded-control border border-faint bg-fill px-3 py-2 text-13",
                    )
                    .children(
                      h.span
                        .class("flex-none font-mono text-11 uppercase tracking-label text-muted")
                        .children("Queued"),
                      h.span
                        .class(
                          "chat-queued-text min-w-0 flex-1 line-clamp-2 whitespace-pre-wrap wrap-anywhere text-ink",
                        )
                        .children(one.text),
                      Button(h, {
                        kind: "link",
                        hook: "link-button queued-edit",
                        label: "Edit",
                      }).on("click", AppMessage.ClickedUnqueue({ id, queued: one.id, edit: true })),
                      Button(h, {
                        kind: "link",
                        hook: "link-button queued-remove",
                        label: "Remove",
                      }).on(
                        "click",
                        AppMessage.ClickedUnqueue({ id, queued: one.id, edit: false }),
                      ),
                    ),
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
                ariaLabel: "Attach files",
                label: Plus(h),
              })
                .attr("title", "Attach files")
                // ChatAttach opens the system's picker on its click.
                .attr("data-chat-attach", "")
                .disabled(blocked),
              h.textarea
                .ref(chatInput(id))
                .attr("data-chat-draft", id)
                .attr("aria-busy", transfer === "pending" ? "true" : "false")
                .class(
                  "compose-field min-h-child min-w-0 flex-1 resize-none border-0 bg-transparent py-1 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("rows", "1")
                .attr("aria-label", `Message ${terminal.title}`)
                .attr(
                  "placeholder",
                  blocked
                    ? "Answer the card above first"
                    : shouldQueueChat(terminal, transcript?.records)
                      ? "Queue a message · Esc interrupts"
                      : terminal.address.startsWith("parked:")
                        ? withSendHint("Message it to resume it")
                        : withSendHint(
                            `Message ${botOf(terminal) ?? "the agent"} · / for commands`,
                          ),
                )
                .attr("enterkeyhint", enterKeyHint())
                .disabled(blocked)
                .value(draft)
                .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value }))
                .on(
                  "keydown",
                  ({ key: pressed, shift, meta, ctrl, composing }) =>
                    sends({ key: pressed, shift, meta, ctrl, composing })
                      ? AppMessage.SentChat({ id })
                      : pressed === "Escape" && kind === "working"
                        ? AppMessage.InterruptedAgent({ id })
                        : undefined,
                  { preventDefault: true },
                ),
              Button(h, {
                kind: sendable ? "primary" : "secondary",
                hook: cx("button button-small compose-send", sendable && "button-primary"),
                type: "submit",
                label: "Send",
              }).disabled(!sendable),
            ),
          (terminal.program === "claude" && !terminal.labels["throne.sdk"]) || isOmpAgent(terminal)
            ? SessionBar(h, model, terminal, id)
            : false,
        ),
    )
}
