import { useQuery } from "@tanstack/react-query"
import {
  Bell,
  BellOff,
  ChevronDown,
  ChevronLeft,
  GripVertical,
  Inbox,
  LayoutGrid,
  ListChecks,
  MessagesSquare,
  Play,
  Plus,
  RotateCcw,
  Settings,
  SquareTerminal,
  Users,
} from "lucide-react"
import * as React from "react"
import { toast } from "sonner"
import { AsksTab } from "@/components/AsksTab"
import { BotModelBar, ContextMeter } from "@/components/BotModelBar"
import {
  BotAvatar,
  BotHealthMark,
  BotStateMark,
  DeleteBotDialog,
  startBot,
  stopBot,
} from "@/components/BotParts"
import { BotSessionsMenu } from "@/components/BotSessionsMenu"
import { BotSettings } from "@/components/BotSettings"
import { BotsManage } from "@/components/BotsManage"
import { AllThreads, BotThreads, ThreadRail } from "@/components/BotThreads"
import { ChatView } from "@/components/ChatView"
import { PeopleView } from "@/components/PeopleView"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Orb } from "@/components/ui/orb"
import { api, type BotView } from "@/lib/api"
import { moveTabToHost } from "@/lib/app-store"
import { useAsks } from "@/lib/asks"
import {
  botRunning,
  botsKey,
  botUnread,
  invalidateBots,
  markBotSeen,
  relativeTime,
  seedBotsSeen,
  useBots,
  useBotsSeen,
  useMinuteClock,
} from "@/lib/bots"
import { setFilesFollowTarget } from "@/lib/files-follow"
import {
  disablePush,
  enablePush,
  type PushState,
  pushSupport,
  readPushState,
} from "@/lib/push"
import { qk, queryClient } from "@/lib/query"
import {
  type BotsRoute,
  botsRouteNow,
  parseBotsPath,
  writeBotsRoute,
} from "@/lib/url"
import { cn } from "@/lib/utils"

// The Bots view: lasso's long-lived Claude Code sessions as a messaging app.
// The list of bots on the left, the selected one's conversation on the right
// (ChatView by address, with the channel deliveries a bot mostly answers), and
// its settings, the management table and the creator as pages of the same
// view under /bots (lib/url.ts). Below md it is one column at a time: the list,
// then whatever was picked from it, with a Back.

function BotRow({
  bot,
  selected,
  unread,
  now,
  onPick,
  onSettings,
  onDelete,
  dragging,
  onGrab,
}: {
  bot: BotView
  selected: boolean
  unread: boolean
  now: number
  onPick: () => void
  onSettings: () => void
  onDelete: () => void
  dragging: boolean
  // pointerdown on the grip: starts a drag (useBotDrag).
  onGrab: (e: React.PointerEvent) => void
}) {
  const preview = bot.last_text
    ? `${bot.last_kind === "user" ? "You: " : ""}${bot.last_text}`
    : bot.state === "stopped"
      ? "Stopped"
      : "No messages yet"
  const running = botRunning(bot)
  const row = (
    <div
      data-bot-row={bot.name}
      className={cn(
        "group/row fx-row fx-in relative flex items-center rounded-lg",
        dragging && "z-10 bg-card shadow-lg ring-1 ring-border"
      )}
    >
      {/* The grip: dragging it reorders the list. Its own element, so a tap on
          the row still opens the bot and a scroll on a phone still scrolls. */}
      <span
        role="presentation"
        onPointerDown={onGrab}
        title="Drag to reorder"
        className="absolute inset-y-0 left-0 flex w-4 cursor-grab touch-none items-center justify-center text-muted-foreground/50 opacity-0 active:cursor-grabbing group-hover/row:opacity-100 max-md:opacity-100"
      >
        <GripVertical className="size-3.5" />
      </span>
      <button
        type="button"
        onClick={onPick}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "fx-tile flex w-full items-center gap-2.5 rounded-lg py-2 pr-2 pl-4 text-left hover:bg-accent/60",
          selected && "bg-accent"
        )}
      >
        <BotAvatar bot={bot} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 truncate text-[13px] text-foreground",
                unread ? "font-semibold" : "font-medium"
              )}
            >
              {bot.name}
            </span>
            <BotStateMark bot={bot} className="min-w-0" />
            <BotHealthMark bot={bot} />
            <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
              {relativeTime(bot.last_at, now)}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[12px]",
                unread ? "text-foreground" : "text-muted-foreground"
              )}
            >
              {preview}
            </span>
            {unread && (
              <span
                role="img"
                aria-label="Unread"
                className="size-2 shrink-0 rounded-full bg-primary"
              />
            )}
          </span>
        </span>
      </button>
    </div>
  )
  // Right-click (long-press on touch): what the settings page offers, without
  // opening it first.
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onPick}>Open chat</ContextMenuItem>
        <ContextMenuItem onSelect={onSettings}>Settings…</ContextMenuItem>
        <ContextMenuSeparator />
        {running ? (
          <>
            <ContextMenuItem onSelect={() => void restartBot(bot.name)}>
              Restart
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => void stopBot(bot.name)}>
              Stop
            </ContextMenuItem>
          </>
        ) : (
          <ContextMenuItem onSelect={() => void startBot(bot.name)}>
            Start
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          Delete…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

async function restartBot(name: string) {
  try {
    await api.bots.restart(name, false)
  } catch (e) {
    toast.error(`could not restart ${name}: ${(e as Error).message}`)
  } finally {
    void invalidateBots(name)
  }
}

// What the right side shows for a bot that is not running: there is no pane,
// so no conversation to read, and the one useful thing is to start it.
// The phone's view picker (App's), which a phone reaches from the input dial
// everywhere else, and the dial is under this view. On the list header and on
// a bot's own header, so no page of the view strands it. Below md only.
function ViewsButton({ onOpen }: { onOpen?: () => void }) {
  if (!onOpen) return null
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Switch view"
      aria-label="Switch view"
      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
    >
      <LayoutGrid className="size-4" />
    </button>
  )
}

function StoppedBot({
  bot,
  lead,
  onSettings,
  onThreads,
  onOpenViews,
}: {
  bot: BotView
  lead: React.ReactNode
  onSettings: () => void
  onThreads: () => void
  onOpenViews?: () => void
}) {
  const [busy, setBusy] = React.useState(false)
  const start = async (fresh: boolean) => {
    setBusy(true)
    await startBot(bot.name, fresh)
    setBusy(false)
  }
  const starting = bot.state === "starting"
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none items-center gap-2 border-border border-b px-2.5 py-1.5">
        {lead}
        <span className="min-w-0 truncate font-medium text-[12.5px] text-foreground">
          {bot.name}
        </span>
        <span className="ml-auto" />
        <BotHealthMark bot={bot} />
        <BotStateMark bot={bot} words />
        <ThreadsButton onClick={onThreads} />
        <SettingsButton onClick={onSettings} />
        <ViewsButton onOpen={onOpenViews} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <BotAvatar bot={bot} size={64} />
        <div className="font-medium text-[15px] text-foreground">
          {bot.name}
        </div>
        {starting ? (
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Orb state="working" px={16} />
            Starting…
          </div>
        ) : (
          <>
            <p className="max-w-sm text-[13px] text-muted-foreground">
              {bot.name} is stopped. Start it to carry on its last conversation,
              or start a new one.
            </p>
            {bot.error && (
              <p className="max-w-sm text-[12px] text-destructive">
                {bot.error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button disabled={busy} onClick={() => void start(false)}>
                {busy ? <Orb state="working" px={14} on="accent" /> : <Play />}
                Start
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void start(true)}
              >
                <RotateCcw />
                Start a new conversation
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function SettingsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Bot settings"
      aria-label="Bot settings"
      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Settings className="size-4" />
    </button>
  )
}

// Your threads with the bot: the phone app's conversations, on the web.
function ThreadsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Your threads with this bot"
      aria-label="Threads"
      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <MessagesSquare className="size-4" />
    </button>
  )
}

// The bot's pane in the terminal, from its chat header. md+ only: below md the
// view picker beside it is the way between views, as everywhere the input
// dial is covered.
function TerminalButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Open in terminal"
      aria-label="Open in terminal"
      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground max-md:hidden"
    >
      <SquareTerminal className="size-4" />
    </button>
  )
}

// The phone's way back to the list, at the left of every page's header.
// BotSwitcher is the chat header's title when the view is too narrow for the
// list beside it: the bot's name, opening every bot to switch to, plus the
// list's own destinations.
function BotSwitcher({
  current,
  bots,
  onPick,
  onAll,
  onManage,
  onNew,
}: {
  current: BotView
  bots: BotView[]
  onPick: (name: string) => void
  onAll: () => void
  onManage: () => void
  onNew: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="-ml-1 flex min-w-0 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-label={`${current.name}: switch bot`}
      >
        <BotAvatar bot={current} size={20} />
        <span className="min-w-0 truncate font-medium text-[13px] text-foreground">
          {current.name}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {bots.map((b) => (
          <DropdownMenuItem
            key={b.name}
            onSelect={() => onPick(b.name)}
            className={cn("gap-2", b.name === current.name && "bg-accent/60")}
          >
            <BotAvatar bot={b} size={20} />
            <span className="min-w-0 flex-1 truncate">{b.name}</span>
            <BotHealthMark bot={b} />
            <BotStateMark bot={b} />
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onAll}>
          <ChevronLeft />
          All bots
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onManage}>
          <ListChecks />
          Manage bots
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNew}>
          <Plus />
          New bot
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// NotifyBell turns notifications on or off for THIS device, right where bots
// are read, so turning them on does not mean a trip to Settings.
function NotifyBell({ active }: { active: boolean }) {
  const config = useQuery({
    queryKey: qk.push,
    queryFn: () => api.pushConfig(),
    enabled: active,
  })
  const [state, setState] = React.useState<PushState | null>(null)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    if (active) void readPushState().then(setState)
  }, [active])
  const on = state?.subscribed === true && state?.permission === "granted"
  const toggle = async () => {
    const support = pushSupport()
    if (support === "needs-home-screen") {
      toast("Add Bots to your Home Screen first", {
        description:
          "In Safari: Share → Add to Home Screen. Open it from there and press the bell again.",
      })
      return
    }
    if (support === "unsupported" || !config.data?.public_key) {
      toast.error("This browser can't receive notifications from lasso")
      return
    }
    setBusy(true)
    try {
      // enablePush must run inside the click: Safari honors requestPermission
      // only from a user gesture.
      const next = on
        ? await disablePush()
        : await enablePush(config.data.public_key)
      setState(next)
      if (!on && next.subscribed)
        toast.success("Notifications on for this device")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      title={
        on ? "Notifications on for this device" : "Notify me when bots answer"
      }
      aria-label={
        on
          ? "Turn notifications off for this device"
          : "Turn on notifications for this device"
      }
      aria-pressed={on}
      className={cn(
        "flex size-7 items-center justify-center rounded-lg hover:bg-accent hover:text-foreground",
        on ? "text-primary" : "text-muted-foreground"
      )}
    >
      {on ? <Bell className="size-4" /> : <BellOff className="size-4" />}
    </button>
  )
}

// The width below which the list folds away and the chat's title becomes the
// switcher: the view's OWN width, so a wide sidebar beside it counts too.
const COMPACT_BELOW = 760
// The width from which the open bot's threads get their own rail on the
// right: the bots list (288px), the rail (192px) and a chat of at least
// 560px. Narrower, the Threads button in the chat's header stands in. The
// view's own width, so lasso's right sidebar being open counts against it.
const RAIL_FROM = 1040

function useViewWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = React.useState(0)
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [ref])
  return width
}

// SectionLink: Inbox and Threads at the top of the bots list.
function SectionLink({
  icon,
  label,
  count,
  on,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  count: number
  on: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={on ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-foreground hover:bg-accent",
        on && "bg-accent font-medium"
      )}
    >
      <span className="text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {count > 0 && (
        <span className="rounded-full bg-primary px-1.5 text-[10.5px] text-primary-foreground">
          {count}
        </span>
      )}
    </button>
  )
}

function BackToList({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Back to bots"
      aria-label="Back to bots"
      className="-ml-1 flex h-7 shrink-0 items-center rounded-lg pr-1.5 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <ChevronLeft className="size-4" />
      Bots
    </button>
  )
}

// useBotDrag reorders the list by dragging a row's grip: pointer events rather
// than HTML drag and drop, which a phone's touch never fires. The order shown
// while dragging is local; on release it is saved and the list re-read, and
// until then the cached list is rewritten so the next poll does not flash the
// old order back.
function useBotDrag(bots: BotView[]) {
  const [dragging, setDragging] = React.useState<string | null>(null)
  const [names, setNames] = React.useState<string[] | null>(null)
  const order = React.useMemo(() => {
    if (!names) return bots
    const by = new Map(bots.map((b) => [b.name, b]))
    const out = names.flatMap((n) => {
      const b = by.get(n)
      return b ? [b] : []
    })
    // A bot that appeared mid-drag goes at the end.
    for (const b of bots) if (!names.includes(b.name)) out.push(b)
    return out
  }, [bots, names])

  const grab = (e: React.PointerEvent, name: string) => {
    if (e.button !== 0) return
    e.preventDefault()
    const list = (e.currentTarget as HTMLElement).closest(".overflow-y-auto")
    if (!list) return
    let current = bots.map((b) => b.name)
    setDragging(name)
    setNames(current)
    const move = (ev: PointerEvent) => {
      // The slot is the number of OTHER rows whose middle is above the pointer.
      const rows = [
        ...list.querySelectorAll<HTMLElement>("[data-bot-row]"),
      ].filter((r) => r.dataset.botRow !== name)
      let slot = 0
      for (const r of rows) {
        const box = r.getBoundingClientRect()
        if (ev.clientY > box.top + box.height / 2) slot++
      }
      const rest = current.filter((n) => n !== name)
      const next = [...rest.slice(0, slot), name, ...rest.slice(slot)]
      if (next.join("\n") !== current.join("\n")) {
        current = next
        setNames(next)
      }
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
      setDragging(null)
      const before = bots.map((b) => b.name).join("\n")
      if (current.join("\n") === before) {
        setNames(null)
        return
      }
      queryClient.setQueryData<{ bots: BotView[] }>(botsKey, (old) => {
        if (!old) return old
        const rank = new Map(current.map((n, i) => [n, i]))
        return {
          ...old,
          bots: [...old.bots].sort(
            (a, b) =>
              (rank.get(a.name) ?? rank.size) - (rank.get(b.name) ?? rank.size)
          ),
        }
      })
      setNames(null)
      api.bots
        .reorder(current)
        .catch((err) => toast.error(`could not save the order: ${err.message}`))
        .finally(
          () => void queryClient.invalidateQueries({ queryKey: botsKey })
        )
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
  }

  return { order, dragging, grab }
}

export function BotsView({
  active,
  onShowTerminal,
  onOpenViews,
  className,
}: {
  // On screen. The view stays mounted while hidden (so a conversation keeps
  // its scroll and draft), and every poll in it stops then.
  active: boolean
  // Switch the left column to the terminal (a bot's Open in terminal, from
  // its chat header or its settings).
  onShowTerminal: () => void
  // The phone's view picker (App's), since this view covers the input dial
  // that otherwise opens it.
  onOpenViews?: () => void
  className?: string
}) {
  const [route, setRoute] = React.useState<BotsRoute>(botsRouteNow)
  const go = React.useCallback((r: BotsRoute, push = true) => {
    setRoute(r)
    writeBotsRoute(r, push)
  }, [])
  // Back and forward between the view's own pages. The App's own popstate
  // handler sets the VIEW; this one the page inside it. Read from the path
  // directly: the listeners run in mount order, child first.
  React.useEffect(() => {
    const onPop = () => {
      const r = parseBotsPath(window.location.pathname)
      if (r) setRoute(r)
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])

  const { data, isPending, error } = useBots(active)
  // The server's order, which is the human's: dragged in this list.
  const bots = React.useMemo(() => data?.bots ?? [], [data])
  const seenMap = useBotsSeen()
  React.useEffect(() => {
    if (data?.bots) seedBotsSeen(data.bots)
  }, [data])
  const now = useMinuteClock()

  const drag = useBotDrag(bots)
  const asks = useAsks(active)
  const waiting = asks.data?.counts.waiting ?? 0
  const allThreads = useQuery({
    queryKey: qk.allThreads,
    queryFn: () => api.threads.all(),
    refetchInterval: active ? 10_000 : false,
  })
  const unreadThreads = (allThreads.data?.threads ?? []).filter(
    (t) => t.unread > 0 && t.state !== "archived"
  ).length
  // The bot whose right-click Delete… is being confirmed.
  const [deleting, setDeleting] = React.useState<BotView | null>(null)

  const routeName =
    route.page === "chat" ||
    route.page === "settings" ||
    route.page === "threads"
      ? route.name
      : null
  const current = routeName ? bots.find((b) => b.name === routeName) : undefined
  // A link to a bot that is not there (deleted, renamed, mistyped) lands on
  // the list, once the list has answered.
  React.useEffect(() => {
    if (!routeName || isPending || error) return
    if (!bots.some((b) => b.name === routeName)) go({ page: "list" }, false)
  }, [routeName, bots, isPending, error, go])

  // While a bot is open here, the file viewer's follow mode shows its folder
  // rather than whichever herdr pane was focused last.
  const followHost = current?.host
  const followDir = current?.dir_path
  const botOpen =
    active &&
    (route.page === "chat" ||
      route.page === "settings" ||
      route.page === "threads")
  React.useEffect(() => {
    if (!botOpen || !followHost || !followDir) return
    setFilesFollowTarget({ host: followHost, cwd: followDir })
    return () => setFilesFollowTarget(null)
  }, [botOpen, followHost, followDir])

  // Reading a bot's conversation marks what it has said as seen.
  React.useEffect(() => {
    if (!active || route.page !== "chat" || !current) return
    markBotSeen(current.name, current.last_at)
  }, [active, route.page, current])

  const openTerminal = React.useCallback(
    async (b: BotView) => {
      if (!b.pane_id) return
      try {
        await moveTabToHost(b.host)
        await api.focus({ pane_id: b.pane_id })
        onShowTerminal()
      } catch (e) {
        toast.error(`could not open ${b.name}: ${(e as Error).message}`)
      }
    },
    [onShowTerminal]
  )

  const root = React.useRef<HTMLDivElement>(null)
  const width = useViewWidth(root)
  const compact = width > 0 && width < COMPACT_BELOW
  const rail =
    width >= RAIL_FROM &&
    !!current &&
    (route.page === "chat" || route.page === "threads")
  const toList = () => go({ page: "list" })
  // Back to the list exists only where the list is folded away.
  const back = compact ? <BackToList onClick={toList} /> : null
  const listScreen = route.page === "list"

  let page: React.ReactNode
  if (route.page === "manage") {
    page = (
      <BotsManage
        bots={bots}
        lead={back}
        now={now}
        onOpen={(name) => go({ page: "chat", name })}
        onSettings={(name) => go({ page: "settings", name })}
        onNew={() => go({ page: "new" })}
        onPeople={() => go({ page: "people" })}
      />
    )
  } else if (route.page === "people") {
    page = (
      <PeopleView
        bots={bots}
        lead={back}
        onOpenBot={(name) => go({ page: "settings", name })}
      />
    )
  } else if (route.page === "new") {
    page = (
      <BotSettings
        key="new"
        mode="new"
        lead={back}
        onCreated={(name) => go({ page: "chat", name })}
        onClose={toList}
      />
    )
  } else if (route.page === "settings") {
    page = (
      <BotSettings
        key={`settings:${route.name}`}
        mode="edit"
        name={route.name}
        lead={back}
        onClose={() => go({ page: "chat", name: route.name })}
        onDeleted={() => go({ page: "list" }, false)}
        onOpenTerminal={openTerminal}
      />
    )
  } else if (route.page === "threads" && current) {
    page = (
      <BotThreads
        key={`threads:${current.name}`}
        bot={current}
        threadID={route.thread}
        active={active}
        compact={compact}
        rail={rail}
        lead={back}
        extra={<ViewsButton onOpen={onOpenViews} />}
        onPick={(thread) => go({ page: "threads", name: current.name, thread })}
        onChat={() => go({ page: "chat", name: current.name })}
        onPeople={() => go({ page: "people" })}
      />
    )
  } else if (route.page === "chat" && current) {
    // An omp bot has no pane: its chat is addressed by name, and it is there
    // whenever the bot is not stopped.
    const omp = current.runtime === "omp"
    page =
      (omp || current.pane_id) && current.state !== "stopped" ? (
        <ChatView
          key={`${current.name}\u0000${current.host}\u0000${omp ? "omp" : current.pane_id}`}
          address={
            omp
              ? { bot: current.name }
              : { host: current.host, paneID: current.pane_id ?? "" }
          }
          incoming
          variant="bot"
          active={active}
          title={
            compact ? (
              <BotSwitcher
                current={current}
                bots={bots}
                onPick={(name) => go({ page: "chat", name })}
                onAll={toList}
                onManage={() => go({ page: "manage" })}
                onNew={() => go({ page: "new" })}
              />
            ) : (
              current.name
            )
          }
          placeholder={`Message ${current.name}…`}
          // Model, thinking and context: beside the title with room, one
          // chip row under the header in the compact layout.
          hideTokens
          headerMeta={compact ? undefined : <BotModelBar bot={current} />}
          headerBelow={
            compact ? <BotModelBar bot={current} compact /> : undefined
          }
          headerExtra={
            <>
              {/* Context use leads the right-hand group, so the space opens
                  between it and the model chips; in the compact layout it is
                  in the model chip's line instead. */}
              {!compact && <ContextMeter bot={current} />}
              <BotHealthMark bot={current} />
              <BotStateMark bot={current} words />
              <BotSessionsMenu bot={current} />
              {!rail && (
                <ThreadsButton
                  onClick={() => go({ page: "threads", name: current.name })}
                />
              )}
              <SettingsButton
                onClick={() => go({ page: "settings", name: current.name })}
              />
              {current.pane_id && (
                <TerminalButton onClick={() => void openTerminal(current)} />
              )}
              <ViewsButton onOpen={onOpenViews} />
            </>
          }
          className="min-w-0 flex-1"
        />
      ) : (
        <StoppedBot
          bot={current}
          lead={back}
          onSettings={() => go({ page: "settings", name: current.name })}
          onThreads={() => go({ page: "threads", name: current.name })}
          onOpenViews={onOpenViews}
        />
      )
  } else if (route.page === "all") {
    page = (
      <AllThreads
        bots={bots}
        threadID={route.thread}
        active={active}
        compact={compact}
        lead={back}
        extra={<ViewsButton onOpen={onOpenViews} />}
        onPick={(thread) => go({ page: "all", thread })}
        onOpenBot={(name) => go({ page: "chat", name })}
        onPeople={() => go({ page: "people" })}
      />
    )
  } else if (
    (route.page === "inbox" || route.page === "list") &&
    (bots.length > 0 || isPending)
  ) {
    // The Bots view opens on what is waiting on you. On a phone the bare
    // /bots is the list of sections instead, so only /bots/inbox lands here.
    page = (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-none items-center gap-2 border-border border-b px-2.5 py-1.5">
          {back}
          <span className="font-medium text-[12.5px] text-foreground">
            Inbox
          </span>
          <span className="ml-auto" />
          <ViewsButton onOpen={onOpenViews} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-2xl">
            <AsksTab active={active} />
          </div>
        </div>
      </div>
    )
  } else {
    // No bots yet: what a bot is, and how to make one.
    page = (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-[13px] text-muted-foreground">
        {isPending ? (
          <Orb state="working" px={20} />
        ) : bots.length === 0 ? (
          <>
            <p className="max-w-sm">
              A bot is an agent session lasso keeps running in its own folder,
              with its own instructions, connections and secrets.
            </p>
            <Button onClick={() => go({ page: "new" })}>
              <Plus />
              New bot
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            className="border-border/40 bg-background/10 text-muted-foreground backdrop-blur-sm"
            onClick={() => go({ page: "new" })}
          >
            <Plus />
            New bot
          </Button>
        )}
      </div>
    )
  }

  return (
    <div
      ref={root}
      className={cn(
        "vsurface flex h-full min-h-0 w-full bg-background",
        className
      )}
    >
      {/* The list. A column at md+; below md the whole screen, and only on
          the list page. */}
      <nav
        aria-label="Bots"
        data-tour="bots-list"
        className={cn(
          "fx-ground flex min-h-0 flex-none flex-col border-border bg-card",
          compact ? "w-full" : "w-72 border-r",
          compact && !listScreen && "hidden"
        )}
      >
        <div className="fx-headline flex flex-none items-center gap-1 border-border border-b px-2.5 py-1.5">
          <span className="font-medium text-[13px] text-foreground">Bots</span>
          <span className="ml-auto" />
          <NotifyBell active={active} />
          <button
            type="button"
            onClick={() => go({ page: "new" })}
            title="New bot"
            aria-label="New bot"
            className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Plus className="size-4" />
          </button>
          <ViewsButton onOpen={onOpenViews} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-2 py-2">
          <SectionLink
            icon={<Inbox className="size-4" />}
            label="Inbox"
            count={waiting}
            on={route.page === "inbox" || (route.page === "list" && !compact)}
            onClick={() => go({ page: "inbox" })}
          />
          <SectionLink
            icon={<MessagesSquare className="size-4" />}
            label="Threads"
            count={unreadThreads}
            on={route.page === "all"}
            onClick={() => go({ page: "all" })}
          />
          <div className="mt-1.5 px-2 font-medium text-[10.5px] text-muted-foreground uppercase tracking-wide">
            Bots
          </div>
          {error && (
            <div className="px-2 py-2 text-[12px] text-destructive">
              could not list bots: {(error as Error).message}
            </div>
          )}
          {!isPending && !error && bots.length === 0 && (
            <div className="px-2 py-3 text-[12px] text-muted-foreground">
              No bots yet. Create one with +.
            </div>
          )}
          {drag.order.map((b) => (
            <BotRow
              key={b.name}
              bot={b}
              now={now}
              selected={routeName === b.name}
              unread={botUnread(b, seenMap) && routeName !== b.name}
              onPick={() => go({ page: "chat", name: b.name })}
              onSettings={() => go({ page: "settings", name: b.name })}
              onDelete={() => setDeleting(b)}
              dragging={drag.dragging === b.name}
              onGrab={(e) => drag.grab(e, b.name)}
            />
          ))}
        </div>
        <DeleteBotDialog
          bot={deleting}
          open={!!deleting}
          onOpenChange={(o) => !o && setDeleting(null)}
          onDeleted={() => {
            if (routeName === deleting?.name) go({ page: "list" }, false)
            setDeleting(null)
          }}
        />
        <div className="flex-none border-border border-t p-1.5">
          <button
            type="button"
            onClick={() => go({ page: "manage" })}
            aria-current={route.page === "manage" ? "page" : undefined}
            className={cn(
              "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-muted-foreground hover:bg-accent hover:text-foreground",
              route.page === "manage" && "bg-accent text-foreground"
            )}
          >
            <ListChecks className="size-4" />
            Manage bots
          </button>
          <button
            type="button"
            onClick={() => go({ page: "people" })}
            aria-current={route.page === "people" ? "page" : undefined}
            className={cn(
              "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-muted-foreground hover:bg-accent hover:text-foreground",
              route.page === "people" && "bg-accent text-foreground"
            )}
          >
            <Users className="size-4" />
            People
          </button>
        </div>
      </nav>
      {/* The page: a conversation, settings, the table or the creator. */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          compact && listScreen && "hidden"
        )}
      >
        {/* One tree whether or not the rail shows, so crossing RAIL_FROM
            never remounts the chat. */}
        <div className="flex min-h-0 min-w-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{page}</div>
          {rail && current && (
            <ThreadRail
              bot={current}
              selected={
                route.page === "threads" ? (route.thread ?? "") : "session"
              }
              active={active}
              onSession={() => go({ page: "chat", name: current.name })}
              onPick={(thread) =>
                go({ page: "threads", name: current.name, thread })
              }
            />
          )}
        </div>
      </div>
    </div>
  )
}
