import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileIcon,
  MessageSquare,
  Paperclip,
  Plus,
  SquareTerminal,
  X,
} from "lucide-react"
import * as React from "react"
import { toast } from "sonner"
import { AskCard } from "@/components/AsksTab"
import { BotAvatar } from "@/components/BotParts"
import { Markdown } from "@/components/Markdown"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Orb } from "@/components/ui/orb"
import {
  type Ask,
  api,
  type BotThread,
  type BotView,
  operatorFileURL,
  type ThreadAttachment,
  type ThreadMessage,
} from "@/lib/api"
import { qk } from "@/lib/query"
import { cn } from "@/lib/utils"

// The Bots view's Threads page: your own threads with one bot, the same ones
// the phone app shows (docs/design/client-threads.md), read and written as the
// operator's app user. Polled, like the Inbox: lasso's SSE feed carries
// nothing of the phone app's.

function clientID(): string {
  return `web-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
}

function when(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return sameDay
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" })
}

function threadTitle(t: BotThread, bot: string): string {
  // The person's first conversation with the bot is just one thread among
  // the others; the bot's own session is the primary conversation.
  if (t.kind === "main") return t.title || `General with ${bot}`
  return t.title || "Untitled thread"
}

function systemLine(m: ThreadMessage): string {
  if (m.text) return m.text
  const s = m.system
  if (!s) return ""
  return [s.type.replaceAll("_", " "), s.bot, s.title].filter(Boolean).join(" ")
}

function Attachments({ items }: { items: ThreadAttachment[] }) {
  if (items.length === 0) return null
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {items.map((a) => {
        const url = operatorFileURL(a)
        if (!url)
          return (
            <span
              key={a.id}
              className="rounded-md border border-border px-2 py-1 text-[11.5px] text-muted-foreground line-through"
            >
              {a.name}
            </span>
          )
        return a.type.startsWith("image/") ? (
          <a key={a.id} href={url} target="_blank" rel="noreferrer">
            <img
              src={url}
              alt={a.name}
              className="max-h-56 max-w-full rounded-md border border-border"
            />
          </a>
        ) : (
          <a
            key={a.id}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[12px] text-foreground hover:bg-accent"
          >
            <FileIcon className="size-3.5 text-muted-foreground" />
            {a.name}
          </a>
        )
      })}
    </div>
  )
}

// AskRow is the message an ask's own thread starts with, drawn as the ask's
// card, live: what the person reads in the Inbox, answerable here. Every
// string on it is the bot's and is shown as plain text.
function AskRow({ m, ask }: { m: ThreadMessage; ask: Ask }) {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="flex flex-col items-start">
      <div className="w-full min-w-0 max-w-[min(44rem,88%)] [&>div]:rounded-xl [&>div]:p-4">
        <AskCard ask={ask} now={now} inThread />
      </div>
      <div className="mt-0.5 px-1 text-[10.5px] text-muted-foreground">
        {m.bot ? `${m.bot} · ` : ""}asked {when(ask.created_at)}
      </div>
    </div>
  )
}

function MessageRow({ m }: { m: ThreadMessage }) {
  if (m.ask && m.role === "bot") return <AskRow m={m} ask={m.ask} />
  if (m.role === "system")
    return (
      <div className="py-1 text-center text-[11.5px] text-muted-foreground">
        {systemLine(m)}
      </div>
    )
  const mine = m.role === "user"
  return (
    <div className={cn("flex flex-col", mine ? "items-end" : "items-start")}>
      <div
        className={cn(
          "min-w-0 max-w-[min(44rem,88%)] rounded-xl px-3 py-2 text-[13px]",
          mine
            ? "whitespace-pre-wrap break-words bg-primary/15 text-foreground"
            : "border border-border bg-card text-foreground"
        )}
      >
        {mine ? (
          m.text
        ) : m.text ? (
          <div className="md-body md-chat md-breaks">
            <Markdown source={m.text} />
          </div>
        ) : m.done ? null : (
          <Orb state="working" px={14} />
        )}
        <Attachments items={m.attachments} />
      </div>
      <div className="mt-0.5 px-1 text-[10.5px] text-muted-foreground">
        {!mine && m.bot ? `${m.bot} · ` : ""}
        {when(m.created_at)}
        {mine && m.state === "queued" && " · waiting for the bot"}
        {mine && m.state === "failed" && (
          <span className="text-destructive">
            {" "}
            · not delivered{m.failed_reason ? `: ${m.failed_reason}` : ""}
          </span>
        )}
      </div>
    </div>
  )
}

function Composer({
  placeholder,
  onSend,
  upload,
}: {
  placeholder: string
  onSend: (text: string, attachments: string[]) => Promise<void>
  // Absent where there is no thread to hold a file yet (a new thread).
  upload?: (f: File) => Promise<ThreadAttachment>
}) {
  const [text, setText] = React.useState("")
  const [files, setFiles] = React.useState<ThreadAttachment[]>([])
  const [busy, setBusy] = React.useState(false)
  const pick = React.useRef<HTMLInputElement>(null)

  const add = async (list: FileList | File[]) => {
    if (!upload) return
    setBusy(true)
    try {
      for (const f of Array.from(list)) {
        const a = await upload(f)
        setFiles((cur) => [...cur, a])
      }
    } catch (e) {
      toast.error(`could not attach: ${(e as Error).message}`)
    }
    setBusy(false)
  }
  const send = async () => {
    const body = text.trim()
    if (busy || (!body && files.length === 0)) return
    setBusy(true)
    try {
      await onSend(
        body,
        files.map((f) => f.id)
      )
      setText("")
      setFiles([])
    } catch (e) {
      toast.error(`not sent: ${(e as Error).message}`)
    }
    setBusy(false)
  }

  return (
    <form
      className="flex-none border-border border-t px-3 py-2"
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
      onDragOver={(e) => upload && e.preventDefault()}
      onDrop={(e) => {
        if (!upload || e.dataTransfer.files.length === 0) return
        e.preventDefault()
        void add(e.dataTransfer.files)
      }}
    >
      {files.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {files.map((f) => (
            <span
              key={f.id}
              className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11.5px] text-foreground"
            >
              {f.name}
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                onClick={() =>
                  setFiles((cur) => cur.filter((x) => x.id !== f.id))
                }
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-end gap-1.5">
        {upload && (
          <>
            <input
              ref={pick}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void add(e.target.files)
                e.target.value = ""
              }}
            />
            <button
              type="button"
              title="Attach a file"
              aria-label="Attach a file"
              onClick={() => pick.current?.click()}
              className="flex size-8 flex-none items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Paperclip className="size-4" />
            </button>
          </>
        )}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault()
              void send()
            }
          }}
          rows={Math.min(8, Math.max(1, text.split("\n").length))}
          placeholder={placeholder}
          className="min-h-8 flex-1 resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
        />
        <Button
          type="submit"
          size="icon"
          disabled={busy || (!text.trim() && files.length === 0)}
          aria-label="Send"
          className="size-8 flex-none"
        >
          {busy ? <Orb state="working" px={14} on="accent" /> : <ArrowUp />}
        </Button>
      </div>
    </form>
  )
}

// How long after the person sends a message the thread shows the bot as
// answering before the bot's own state has caught up.
const freshMs = 60_000

function ThreadPane({
  thread,
  bot,
  working,
  active,
}: {
  thread: BotThread
  bot: string
  // The bot is in a turn (BotStateMark's working or starting).
  working: boolean
  active: boolean
}) {
  const qc = useQueryClient()
  const { data, error } = useQuery({
    queryKey: qk.threadMessages(thread.id),
    queryFn: () => api.threads.messages(thread.id),
    refetchInterval: active ? 2_000 : false,
  })
  // Pages before the polled newest one, loaded on request.
  const [older, setOlder] = React.useState<{
    messages: ThreadMessage[]
    cursor: string | null
  } | null>(null)
  const newest = data?.messages ?? []
  const first = newest[0]?.cursor
  const earlier = (older?.messages ?? []).filter(
    (m) => !first || Number(m.cursor) < Number(first)
  )
  const messages = [...earlier, ...newest]
  const olderCursor = older ? older.cursor : (data?.older_cursor ?? null)
  const loadOlder = async () => {
    const before = messages[0]?.cursor
    if (!before) return
    try {
      const page = await api.threads.older(thread.id, before)
      setOlder((cur) => ({
        messages: [...page.messages, ...(cur?.messages ?? [])],
        cursor: page.older_cursor,
      }))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  // Stay at the bottom while already there; mark what is on screen as read.
  const box = React.useRef<HTMLDivElement>(null)
  const pinned = React.useRef(true)
  const last = newest[newest.length - 1]
  // The bot's turn is this thread's while the newest word in it is the
  // person's (an unfinished bot message draws its own orb). The same mark the
  // Bots list shows beside a working bot. The bot's state trails a send by a
  // poll or two (the list polls every 3s, and the bot only turns working once
  // it takes the message), so a message still queued, or sent within
  // `freshMs`, shows the mark straight away too.
  const awaiting =
    last?.role === "user" &&
    last.state !== "failed" &&
    (last.state === "queued" ||
      Date.now() - Date.parse(last.created_at) < freshMs)
  // Re-render once the fresh window closes, since nothing else may.
  const [, setTick] = React.useState(0)
  React.useEffect(() => {
    if (!awaiting || last?.state === "queued" || !last) return
    const left = freshMs - (Date.now() - Date.parse(last.created_at))
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, left) + 50)
    return () => clearTimeout(t)
  }, [awaiting, last])
  const answering =
    last?.role === "user" && last.state !== "failed" && (working || awaiting)
  const lastKey = last ? `${last.cursor}:${last.text.length}:${answering}` : ""
  // biome-ignore lint/correctness/useExhaustiveDependencies: lastKey is the trigger
  React.useLayoutEffect(() => {
    const el = box.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [lastKey])
  const lastCursor = last?.cursor
  React.useEffect(() => {
    if (!active || !lastCursor || thread.unread === 0) return
    api.threads
      .read(thread.id, lastCursor)
      .then(() => qc.invalidateQueries({ queryKey: qk.botThreads(bot) }))
      .catch(() => {})
  }, [active, lastCursor, thread.id, thread.unread, bot, qc])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
        className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-3"
      >
        {olderCursor && (
          <button
            type="button"
            onClick={() => void loadOlder()}
            className="self-center text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            Load earlier messages
          </button>
        )}
        {error ? (
          <p className="m-auto text-[12.5px] text-destructive">
            {(error as Error).message}
          </p>
        ) : !data ? (
          <div className="m-auto">
            <Orb state="working" px={18} />
          </div>
        ) : messages.length === 0 ? (
          <p className="m-auto text-[12.5px] text-muted-foreground">
            Nothing here yet. Say something to {bot}.
          </p>
        ) : (
          messages.map((m) => <MessageRow key={m.id} m={m} />)
        )}
        {answering && (
          <div className="flex items-center gap-1.5 px-1 text-[11.5px] text-primary">
            <Orb state="working" px={12} />
            {bot} is working…
          </div>
        )}
      </div>
      <Composer
        placeholder={`Message ${bot}…`}
        upload={(f) => api.threads.upload(thread.id, f)}
        onSend={async (text, attachments) => {
          await api.threads.send(thread.id, {
            text,
            attachments,
            client_id: clientID(),
          })
          pinned.current = true
          await qc.invalidateQueries({
            queryKey: qk.threadMessages(thread.id),
          })
        }}
      />
    </div>
  )
}

// The route's thread id for the New thread composer.
export const NEW_THREAD = "new"

// ThreadRail: the open bot's conversations, in a narrow column beside the
// session or thread. The session is the top row and always there; picking a
// thread makes it the conversation in the middle, picking Session goes back.
export function ThreadRail({
  bot,
  selected,
  active,
  onSession,
  onPick,
}: {
  bot: BotView
  // "session", a thread id, or NEW_THREAD.
  selected: string
  active: boolean
  onSession: () => void
  onPick: (thread: string) => void
}) {
  const { data } = useQuery({
    queryKey: qk.botThreads(bot.name),
    queryFn: () => api.threads.list(bot.name),
    refetchInterval: active ? 5_000 : false,
  })
  const threads = [...(data?.threads ?? [])].sort((a, b) =>
    b.last_activity_at.localeCompare(a.last_activity_at)
  )
  const live = threads.filter((t) => t.state !== "archived")
  const archived = threads.filter((t) => t.state === "archived")
  const [showArchived, setShowArchived] = React.useState(false)
  const working = bot.state === "working" || bot.state === "starting"
  const qc = useQueryClient()
  // Close (archive) or reopen from a row's context menu. Reversible, so no
  // confirmation here; the thread's own header still asks first.
  const setState = async (t: BotThread, state: "open" | "archived") => {
    try {
      await api.threads.update(t.id, { state })
      await qc.invalidateQueries({ queryKey: qk.botThreads(bot.name) })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const item = (
    key: string,
    on: boolean,
    onClick: () => void,
    body: React.ReactNode,
    title?: string
  ) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      title={title}
      aria-current={on ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent",
        on && "bg-accent"
      )}
    >
      {body}
    </button>
  )

  const threadRow = (t: BotThread) => (
    <ContextMenu key={t.id}>
      <ContextMenuTrigger asChild>{threadItem(t)}</ContextMenuTrigger>
      <ContextMenuContent>
        {t.state === "archived" ? (
          <ContextMenuItem onSelect={() => void setState(t, "open")}>
            <ArchiveRestore />
            Reopen thread
          </ContextMenuItem>
        ) : (
          <ContextMenuItem
            disabled={t.kind === "main"}
            onSelect={() => void setState(t, "archived")}
          >
            <Archive />
            Close thread
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )

  const threadItem = (t: BotThread) => {
    const others = t.bots.filter((b) => b.name !== bot.name)
    return item(
      t.id,
      selected === t.id,
      () => onPick(t.id),
      <>
        <span className="flex items-center gap-1">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[12px]",
              t.unread > 0
                ? "font-semibold text-foreground"
                : "text-foreground/90"
            )}
          >
            {threadTitle(t, bot.name)}
          </span>
          {t.unread > 0 && (
            <span className="size-1.5 flex-none rounded-full bg-primary" />
          )}
        </span>
        <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
          <span className="truncate">{when(t.last_activity_at)}</span>
          {others.length > 0 && (
            <span
              className="truncate"
              title={others.map((b) => b.name).join(", ")}
            >
              · +{others.map((b) => b.name).join(", ")}
            </span>
          )}
        </span>
      </>,
      t.last_message
        ? `${t.last_message.role === "user" ? "You" : (t.last_message.bot ?? bot.name)}: ${t.last_message.preview}`
        : undefined
    )
  }

  return (
    <nav
      aria-label={`${bot.name}'s threads`}
      className="fx-ground flex min-h-0 w-48 flex-none flex-col border-border border-l bg-card"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 py-1.5">
        {item(
          "session",
          selected === "session",
          onSession,
          <span className="flex items-center gap-1.5 text-[12px] text-foreground">
            <SquareTerminal className="size-3.5 flex-none text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-medium">Session</span>
            {working && <Orb state="working" px={12} />}
          </span>,
          `${bot.name}'s own session`
        )}
        <div className="mx-2 my-1 border-border/60 border-t" />
        {live.map(threadRow)}
        {data && live.length === 0 && (
          <p className="px-2 py-1.5 text-[11.5px] text-muted-foreground">
            No threads yet.
          </p>
        )}
        {archived.length > 0 && (
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="flex w-full items-center gap-1 px-2 py-1.5 text-left text-[11px] text-muted-foreground hover:text-foreground"
          >
            {showArchived ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            Archived ({archived.length})
          </button>
        )}
        {showArchived && archived.map(threadRow)}
      </div>
      <button
        type="button"
        onClick={() => onPick(NEW_THREAD)}
        aria-current={selected === NEW_THREAD ? "true" : undefined}
        className={cn(
          "flex flex-none items-center gap-1.5 border-border border-t px-3 py-2 text-left text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground",
          selected === NEW_THREAD && "bg-accent text-foreground"
        )}
      >
        <Plus className="size-3.5" />
        New thread
      </button>
    </nav>
  )
}

export function BotThreads({
  bot,
  threadID,
  active,
  compact,
  rail,
  lead,
  extra,
  onPick,
  onChat,
  onPeople,
}: {
  bot: BotView
  threadID?: string
  active: boolean
  // The view is narrow: the list and a thread take turns.
  compact: boolean
  // The Bots view draws the bot's threads in a rail beside the page (see
  // ThreadRail), so this page shows only the open thread.
  rail?: boolean
  lead: React.ReactNode
  extra?: React.ReactNode
  onPick: (thread?: string) => void
  onChat: () => void
  onPeople: () => void
}) {
  const qc = useQueryClient()
  const { data, error, isPending } = useQuery({
    queryKey: qk.botThreads(bot.name),
    queryFn: () => api.threads.list(bot.name),
    refetchInterval: active ? 5_000 : false,
  })
  const threads = data?.threads ?? []
  // Archived threads (a resolved ask's among them) sit under their own
  // heading, closed until asked for, and still open from a link.
  const live = threads.filter((t) => t.state !== "archived")
  const archived = threads.filter((t) => t.state === "archived")
  const [showArchived, setShowArchived] = React.useState(false)
  const [composingHere, setComposing] = React.useState(false)
  // "new" in the URL is the rail's New thread.
  const composing = composingHere || threadID === NEW_THREAD
  // The thread waiting on "Close it?" (from the header or a row's menu).
  const [closing, setClosing] = React.useState<BotThread | null>(null)
  const main = threads.find((t) => t.kind === "main")
  // With room for both, a thread is always open: the main one by default.
  const openID = composing
    ? undefined
    : (threadID ?? (compact ? undefined : main?.id))
  const open = threads.find((t) => t.id === openID)
  const showList = !rail && (!compact || (!open && !composing))

  // Close (archive) or reopen a thread, from the header or its row's context
  // menu. The main thread cannot be archived (the server refuses it), so it
  // offers neither. Closing asks first; reopening does not.
  const setState = async (t: BotThread, state: "open" | "archived") => {
    try {
      await api.threads.update(t.id, { state })
      await qc.invalidateQueries({ queryKey: qk.botThreads(bot.name) })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const header = (
    <div className="flex flex-none items-center gap-2 border-border border-b px-2.5 py-1.5">
      {compact && (open || composing) ? (
        <button
          type="button"
          aria-label="All threads"
          title="All threads"
          onClick={() => {
            setComposing(false)
            onPick(undefined)
          }}
          className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
        </button>
      ) : (
        lead
      )}
      <span className="min-w-0 truncate font-medium text-[12.5px] text-foreground">
        {open
          ? threadTitle(open, bot.name)
          : composing
            ? `New thread with ${bot.name}`
            : `${bot.name} · Threads`}
      </span>
      {open?.state === "archived" && (
        <span
          className="flex-none rounded-full border border-border px-1.5 text-[10.5px] text-muted-foreground"
          title="Writing here opens it again"
        >
          archived
        </span>
      )}
      <span className="ml-auto" />
      {open && open.kind !== "main" && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-[12px] text-muted-foreground"
          onClick={() =>
            open.state === "archived"
              ? setState(open, "open")
              : setClosing(open)
          }
          title={
            open.state === "archived"
              ? "Move it back among your open threads"
              : "Archive this thread"
          }
        >
          {open.state === "archived" ? <ArchiveRestore /> : <Archive />}
          {open.state === "archived" ? "Reopen" : "Close"}
        </Button>
      )}
      {!rail && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-[12px] text-muted-foreground"
          onClick={onChat}
          title="The bot's own session"
        >
          Session
        </Button>
      )}
      {extra}
    </div>
  )

  const row = (t: BotThread) =>
    t.kind === "main" ? (
      rowButton(t)
    ) : (
      <ContextMenu key={t.id}>
        <ContextMenuTrigger asChild>{rowButton(t)}</ContextMenuTrigger>
        <ContextMenuContent>
          {t.state === "archived" ? (
            <ContextMenuItem onSelect={() => setState(t, "open")}>
              <ArchiveRestore />
              Reopen thread
            </ContextMenuItem>
          ) : (
            <ContextMenuItem onSelect={() => setClosing(t)}>
              <Archive />
              Close thread
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    )

  const rowButton = (t: BotThread) => (
    <button
      key={t.id}
      type="button"
      onClick={() => {
        setComposing(false)
        onPick(t.id)
      }}
      aria-current={t.id === openID ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-0.5 border-border/50 border-b px-3 py-2 text-left hover:bg-accent",
        t.id === openID && "bg-accent"
      )}
    >
      <span className="flex items-center gap-1.5">
        <MessageSquare className="size-3.5 flex-none text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium text-[12.5px] text-foreground">
          {threadTitle(t, bot.name)}
        </span>
        {t.unread > 0 && (
          <span className="rounded-full bg-primary px-1.5 text-[10.5px] text-primary-foreground">
            {t.unread}
          </span>
        )}
        <span className="flex-none text-[10.5px] text-muted-foreground">
          {when(t.last_activity_at)}
        </span>
      </span>
      {t.last_message && (
        <span className="truncate text-[11.5px] text-muted-foreground">
          {t.last_message.role === "user" ? "You: " : ""}
          {t.last_message.preview}
        </span>
      )}
    </button>
  )

  let body: React.ReactNode
  if (error) {
    body = (
      <p className="m-auto max-w-sm px-4 text-center text-[12.5px] text-muted-foreground">
        {(error as Error).message}
      </p>
    )
  } else if (isPending) {
    body = (
      <div className="m-auto">
        <Orb state="working" px={20} />
      </div>
    )
  } else if (threads.length === 0 && !composing) {
    body = (
      <div className="m-auto flex max-w-sm flex-col items-center gap-3 px-4 text-center text-[12.5px] text-muted-foreground">
        <p>
          You have no thread with {bot.name}. Threads are the conversations of
          the phone app: give yourself access to this bot under People and it
          appears here.
        </p>
        <Button variant="outline" size="sm" onClick={onPeople}>
          People
        </Button>
      </div>
    )
  } else {
    body = (
      <div className="flex min-h-0 flex-1">
        {showList && (
          <div
            className={cn(
              "flex min-h-0 flex-none flex-col border-border",
              compact ? "w-full" : "w-60 border-r"
            )}
          >
            <button
              type="button"
              onClick={() => setComposing(true)}
              className="flex flex-none items-center gap-1.5 border-border border-b px-3 py-2 text-left text-[12.5px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="size-3.5" />
              New thread
            </button>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {live.map(row)}
              {archived.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowArchived((v) => !v)}
                  className="flex w-full items-center gap-1 px-3 py-1.5 text-left text-[11.5px] text-muted-foreground hover:text-foreground"
                >
                  {showArchived ? (
                    <ChevronDown className="size-3" />
                  ) : (
                    <ChevronRight className="size-3" />
                  )}
                  Archived ({archived.length})
                </button>
              )}
              {(showArchived || open?.state === "archived") &&
                archived
                  .filter((t) => showArchived || t.id === openID)
                  .map(row)}
            </div>
          </div>
        )}
        {composing ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <p className="m-auto max-w-sm px-4 text-center text-[12.5px] text-muted-foreground">
              A new thread with {bot.name}. Its first message starts it, and the
              bot names it.
            </p>
            <Composer
              placeholder={`Start a thread with ${bot.name}…`}
              onSend={async (text) => {
                const { thread } = await api.threads.create(
                  bot.name,
                  text,
                  clientID()
                )
                await qc.invalidateQueries({
                  queryKey: qk.botThreads(bot.name),
                })
                setComposing(false)
                onPick(thread.id)
              }}
            />
          </div>
        ) : open ? (
          <ThreadPane
            key={open.id}
            thread={open}
            bot={bot.name}
            working={bot.state === "working" || bot.state === "starting"}
            active={active}
          />
        ) : (
          !compact && (
            <p className="m-auto text-[12.5px] text-muted-foreground">
              {threadID ? "That thread is not here." : "Pick a thread."}
            </p>
          )
        )}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {header}
      {body}
      <AlertDialog
        open={closing !== null}
        onOpenChange={(o) => {
          if (!o) setClosing(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Close {closing ? threadTitle(closing, bot.name) : "this thread"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              It moves under Archived, on the web and in the phone app. Nothing
              is deleted, and a new message from you or {bot.name} opens it
              again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (closing) setState(closing, "archived")
              }}
            >
              Close thread
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// The bot a thread is mostly with: its lead, else its first.
function leadBot(t: BotThread): string {
  return t.bots.find((b) => b.lead)?.name ?? t.bot ?? t.bots[0]?.name ?? ""
}

type ThreadFilter = "all" | "unread" | "shared"

// AllThreads: every thread of yours, across bots, newest first. Bots are the
// thread's participants, drawn as avatars on its row; picking one opens it
// beside the list (or instead of it, when narrow).
export function AllThreads({
  bots,
  threadID,
  active,
  compact,
  lead,
  extra,
  onPick,
  onOpenBot,
  onPeople,
}: {
  bots: BotView[]
  // A thread id, NEW_THREAD, or none.
  threadID?: string
  active: boolean
  compact: boolean
  lead: React.ReactNode
  extra?: React.ReactNode
  onPick: (thread?: string) => void
  onOpenBot: (name: string) => void
  onPeople: () => void
}) {
  const qc = useQueryClient()
  const { data, error, isPending } = useQuery({
    queryKey: qk.allThreads,
    queryFn: () => api.threads.all(),
    refetchInterval: active ? 5_000 : false,
  })
  const [query, setQuery] = React.useState("")
  const [filter, setFilter] = React.useState<ThreadFilter>("all")
  const [botFilter, setBotFilter] = React.useState("")
  const [showArchived, setShowArchived] = React.useState(false)
  const [newBot, setNewBot] = React.useState("")

  const threads = [...(data?.threads ?? [])].sort((a, b) =>
    b.last_activity_at.localeCompare(a.last_activity_at)
  )
  const q = query.trim().toLowerCase()
  const shown = threads.filter(
    (t) =>
      (filter !== "unread" || t.unread > 0) &&
      (filter !== "shared" || t.bots.length > 1) &&
      (!botFilter || t.bots.some((b) => b.name === botFilter)) &&
      (!q ||
        threadTitle(t, leadBot(t)).toLowerCase().includes(q) ||
        (t.last_message?.preview ?? "").toLowerCase().includes(q))
  )
  const live = shown.filter((t) => t.state !== "archived")
  const archived = shown.filter((t) => t.state === "archived")
  const composing = threadID === NEW_THREAD
  const open = composing ? undefined : threads.find((t) => t.id === threadID)
  const showList = !compact || (!open && !composing)
  const showPane = !compact || open || composing
  const byName = new Map(bots.map((b) => [b.name, b]))
  const startWith = newBot || botFilter || bots[0]?.name || ""

  const setState = async (t: BotThread, state: "open" | "archived") => {
    try {
      await api.threads.update(t.id, { state })
      await qc.invalidateQueries({ queryKey: qk.allThreads })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const avatars = (t: BotThread) => (
    <span className="flex flex-none -space-x-1.5">
      {t.bots.slice(0, 3).map((b) => (
        <BotAvatar
          key={b.name}
          bot={byName.get(b.name) ?? { name: b.name }}
          size={18}
          className="ring-2 ring-card"
        />
      ))}
    </span>
  )

  const row = (t: BotThread) => (
    <ContextMenu key={t.id}>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={() => onPick(t.id)}
          aria-current={t.id === threadID ? "true" : undefined}
          className={cn(
            "flex w-full flex-col gap-0.5 border-border/50 border-b px-3 py-2 text-left hover:bg-accent",
            t.id === threadID && "bg-accent"
          )}
        >
          <span className="flex items-center gap-1.5">
            {avatars(t)}
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[12.5px] text-foreground",
                t.unread > 0 ? "font-semibold" : "font-medium"
              )}
            >
              {threadTitle(t, leadBot(t))}
            </span>
            {t.unread > 0 && (
              <span className="rounded-full bg-primary px-1.5 text-[10.5px] text-primary-foreground">
                {t.unread}
              </span>
            )}
            <span className="flex-none text-[10.5px] text-muted-foreground">
              {when(t.last_activity_at)}
            </span>
          </span>
          {t.last_message && (
            <span className="truncate text-[11.5px] text-muted-foreground">
              {t.last_message.role === "user"
                ? "You"
                : (t.last_message.bot ?? leadBot(t))}
              : {t.last_message.preview}
            </span>
          )}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {t.state === "archived" ? (
          <ContextMenuItem onSelect={() => void setState(t, "open")}>
            <ArchiveRestore />
            Reopen thread
          </ContextMenuItem>
        ) : (
          <ContextMenuItem
            disabled={t.kind === "main"}
            onSelect={() => void setState(t, "archived")}
          >
            <Archive />
            Close thread
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )

  const chip = (id: ThreadFilter, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={cn(
        "rounded-full px-2 py-0.5 text-[11.5px]",
        filter === id
          ? "bg-primary/15 text-foreground"
          : "text-muted-foreground hover:text-foreground"
      )}
    >
      {label}
    </button>
  )

  const list = (
    <div
      className={cn(
        "flex min-h-0 flex-none flex-col border-border",
        compact ? "w-full flex-1" : "w-80 border-r"
      )}
    >
      <div className="flex flex-none items-center gap-1.5 border-border border-b px-2.5 py-1.5">
        {lead}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search threads…"
          aria-label="Search threads"
          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[12.5px] outline-none focus:border-primary"
        />
        <button
          type="button"
          onClick={() => onPick(NEW_THREAD)}
          title="New thread"
          aria-label="New thread"
          className="flex size-7 flex-none items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-4" />
        </button>
        {compact && extra}
      </div>
      <div className="flex flex-none flex-wrap items-center gap-1 border-border/60 border-b px-2 py-1.5">
        {chip("all", "All")}
        {chip("unread", "Unread")}
        {chip("shared", "Shared")}
        <select
          value={botFilter}
          onChange={(e) => setBotFilter(e.target.value)}
          aria-label="Filter by bot"
          className="ml-auto h-6 rounded-md border border-border bg-background px-1 text-[11.5px] text-muted-foreground"
        >
          <option value="">Any bot</option>
          {bots.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <p className="px-3 py-3 text-[12px] text-destructive">
            {(error as Error).message}
          </p>
        ) : isPending ? (
          <div className="flex justify-center py-6">
            <Orb state="working" px={18} />
          </div>
        ) : threads.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-6 text-center text-[12.5px] text-muted-foreground">
            <p>
              No threads yet. Start one with +, or give yourself access to a bot
              under People.
            </p>
            <Button variant="outline" size="sm" onClick={onPeople}>
              People
            </Button>
          </div>
        ) : (
          <>
            {live.map(row)}
            {live.length === 0 && (
              <p className="px-3 py-3 text-[12px] text-muted-foreground">
                Nothing matches.
              </p>
            )}
            {archived.length > 0 && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="flex w-full items-center gap-1 px-3 py-1.5 text-left text-[11.5px] text-muted-foreground hover:text-foreground"
              >
                {showArchived ? (
                  <ChevronDown className="size-3" />
                ) : (
                  <ChevronRight className="size-3" />
                )}
                Archived ({archived.length})
              </button>
            )}
            {showArchived && archived.map(row)}
          </>
        )}
      </div>
    </div>
  )

  const back = compact ? (
    <button
      type="button"
      aria-label="All threads"
      title="All threads"
      onClick={() => onPick(undefined)}
      className="flex size-7 flex-none items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <ArrowLeft className="size-4" />
    </button>
  ) : null

  let pane: React.ReactNode
  if (composing) {
    pane = (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-none items-center gap-2 border-border border-b px-2.5 py-1.5">
          {back}
          <span className="font-medium text-[12.5px] text-foreground">
            New thread with
          </span>
          <select
            value={startWith}
            onChange={(e) => setNewBot(e.target.value)}
            aria-label="Bot"
            className="h-7 rounded-md border border-border bg-background px-1.5 text-[12.5px]"
          >
            {bots.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
          <span className="ml-auto" />
          {!compact && extra}
        </div>
        <p className="m-auto max-w-sm px-4 text-center text-[12.5px] text-muted-foreground">
          Its first message starts it, and the bot names it. The bot sees only
          this thread.
        </p>
        <Composer
          placeholder={`Start a thread with ${startWith}…`}
          onSend={async (text) => {
            if (!startWith) throw new Error("no bot to start a thread with")
            const { thread } = await api.threads.create(
              startWith,
              text,
              clientID()
            )
            await qc.invalidateQueries({ queryKey: qk.allThreads })
            onPick(thread.id)
          }}
        />
      </div>
    )
  } else if (open) {
    const who = leadBot(open)
    const lb = byName.get(who)
    pane = (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-none items-center gap-2 border-border border-b px-2.5 py-1.5">
          {back}
          <span className="min-w-0 truncate font-medium text-[12.5px] text-foreground">
            {threadTitle(open, who)}
          </span>
          {open.state === "archived" && (
            <span
              className="flex-none rounded-full border border-border px-1.5 text-[10.5px] text-muted-foreground"
              title="Writing here opens it again"
            >
              archived
            </span>
          )}
          <span className="ml-auto" />
          {open.bots.map((b) => (
            <button
              key={b.name}
              type="button"
              onClick={() => onOpenBot(b.name)}
              title={`Open ${b.name}`}
              className="flex flex-none items-center gap-1 rounded-full py-0.5 pr-2 pl-0.5 text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <BotAvatar
                bot={byName.get(b.name) ?? { name: b.name }}
                size={18}
              />
              {b.name}
            </button>
          ))}
          {open.kind !== "main" && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[12px] text-muted-foreground"
              onClick={() =>
                void setState(
                  open,
                  open.state === "archived" ? "open" : "archived"
                )
              }
            >
              {open.state === "archived" ? <ArchiveRestore /> : <Archive />}
              {open.state === "archived" ? "Reopen" : "Close"}
            </Button>
          )}
          {!compact && extra}
        </div>
        <ThreadPane
          key={open.id}
          thread={open}
          bot={who}
          working={lb?.state === "working" || lb?.state === "starting"}
          active={active}
        />
      </div>
    )
  } else {
    pane = (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-none items-center justify-end border-border border-b px-2.5 py-1.5">
          {extra}
        </div>
        <p className="m-auto text-[12.5px] text-muted-foreground">
          {threadID && data ? "That thread is not here." : "Pick a thread."}
        </p>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      {showList && list}
      {showPane && pane}
    </div>
  )
}
