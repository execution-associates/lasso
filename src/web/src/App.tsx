import {
  Bot,
  Check,
  ChevronUp,
  Files,
  Gauge,
  Globe,
  Inbox,
  Keyboard,
  LayoutGrid,
  type LucideIcon,
  MessageSquare,
  NotebookPen,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PanelsTopLeft,
  Plus,
  Search,
  Server,
  Settings,
  Smartphone,
  SquareTerminal,
  Users,
} from "lucide-react"
import * as React from "react"
import type { Layout, PanelImperativeHandle } from "react-resizable-panels"
import { toast } from "sonner"
import { AgentSidebar } from "@/components/AgentSidebar"
import { AgentSwitcher } from "@/components/AgentSwitcher"
import { AgentsTab } from "@/components/AgentsTab"
import { AgentsView } from "@/components/AgentsView"
import { AsksDialog } from "@/components/AsksDialog"
import { AsksTab } from "@/components/AsksTab"
import { BotsView } from "@/components/BotsView"
import { BrowserTab } from "@/components/BrowserTab"
import { ChatView } from "@/components/ChatView"
import { FilesPanel } from "@/components/FilesPanel"
import { GitStatusBadge } from "@/components/GitStatusBadge"
import { HostSwitcher } from "@/components/HostSwitcher"
import { ModPanesTab } from "@/components/ModPanesTab"
import {
  type AgentType,
  NewDialog,
  type NewDialogTab,
} from "@/components/NewDialog"
import { OnboardingTour, type TourPrepare } from "@/components/OnboardingTour"
import { PluginTab } from "@/components/PluginTab"
import { ScratchTab } from "@/components/ScratchTab"
import {
  SettingsTab,
  ShortcutsDialog,
  showGeneralSettings,
} from "@/components/SettingsTab"
import { SignedOutBar } from "@/components/SignedOutBar"
import { TerminalFrame } from "@/components/TerminalFrame"
import { UsageFooter } from "@/components/UsageFooter"
import { UsageTab } from "@/components/UsageTab"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { Toaster } from "@/components/ui/sonner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AppProvider, lsGet, lsSet, useApp } from "@/lib/app-store"
import { undoLastDrop, useAsks } from "@/lib/asks"
import { onBrowserShowRequest } from "@/lib/browser-profiles"
import { useDiff } from "@/lib/git"
import { MOBILE_COMMAND_EVENT, type MobileCommand } from "@/lib/mobile-command"
import { syncViewportHeight } from "@/lib/mobile-viewport"
import { onStartOnboarding } from "@/lib/onboarding"
import { onRevealFiles } from "@/lib/open-file"
import { restoreHost } from "@/lib/pane-focus"
import {
  pluginIcon,
  pluginTabsOf,
  pluginViewsOf,
  usePlugins,
} from "@/lib/plugins"
import { requestQuickOpen } from "@/lib/quick-open"
import {
  markSidebarIntent,
  noteSidebarResize,
  setSidebarPct,
  sidebarIntentFresh,
  sidebarPctNow,
} from "@/lib/sidebar"
import { onSidebarBrowserOpen } from "@/lib/sidebar-browser"
import {
  fallbackTab,
  isBuiltinTab,
  resolveSidebarTabs,
} from "@/lib/sidebar-tabs"
import { type TelemetryView, trackFeature, trackView } from "@/lib/telemetry"
import {
  blurHerdrTerminal,
  focusHerdrTerminal,
  openHerdrGoto,
  toggleHerdrSidebar,
} from "@/lib/terminal"
import {
  patchUIState,
  uiStateNow,
  uiStateSettled,
  useUIState,
} from "@/lib/ui-state"
import {
  getQueryParam,
  isPluginView,
  type LeftView,
  leftViewFromPath,
  setQueryParams,
  writeLeftView,
} from "@/lib/url"
import { cn } from "@/lib/utils"
import {
  isSimplePath,
  SIMPLE_BASE,
  simplePath,
  switchUI,
  wantsSimple,
} from "@/simple/route"
import { SimpleApp } from "@/simple/SimpleApp"

// A built-in tab id (lib/sidebar-tabs.ts:BUILTIN_TABS — "agents" being below
// md only: at md+ the fleet's agents are the docked column beside the chat
// instead, AgentsTab/AgentSidebar) or a plugin tab's `plugin:<name>:<tab>`.
// Which of them the strip shows, and in what order, is ui_state.sidebar_tabs.
type RightView = string
// The left column's faces — the main window: the terminal, the focused session
// read as a conversation (ChatView), the fleet as parallel conversations
// (AgentsView), lasso's long-lived bots as a messaging app (BotsView), and any
// enabled plugin's views (`plugin:<name>:<id>`). Not a
// RightView — the sidebar and the left column answer different questions.
// The footer's view menu picks between them (MAIN_VIEWS, then the plugins').
const MAIN_VIEWS: {
  id: LeftView
  label: string
  icon: LucideIcon
  shortcut?: string
}[] = [
  { id: "terminal", label: "Terminal", icon: SquareTerminal, shortcut: "⌘;" },
  { id: "chat", label: "Chat", icon: MessageSquare, shortcut: "⌘J" },
  { id: "agents", label: "Grid", icon: Users, shortcut: "⌘E" },
  { id: "bots", label: "Bots", icon: Bot, shortcut: "⌘." },
]

// Shared tab-strip styling: a full-width underline strip, matching the original
// vanilla UI rather than shadcn's default pill TabsList.
const stripClass =
  "h-auto w-full justify-start gap-0 rounded-none border-b border-border bg-background p-0"
const tabClass =
  "fx-tab flex-none rounded-none border-0 border-b-2 border-transparent bg-transparent px-3 py-1.5 text-[13px] text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none"

type TabDef = {
  value: string
  label: string
  icon: LucideIcon
  badge?: React.ReactNode
  // Extra classes for this tab's trigger. Applied to the hidden measure copy
  // too so the icon-collapse measurement stays in sync.
  className?: string
}

// Where the keyboard goes once a view has been picked from a view menu: the
// view's own input where there is a hardware keyboard (xterm, the chat's
// composer, the grid's filter, a plugin's page), else the view itself, since
// focusing an input on a touch screen raises the on-screen keyboard over a view
// the reader has not asked to type into yet. The view lands focused first and
// its input takes over when it renders: a chat that just mounted has no
// composer until its transcript arrives, and Bots has none until a bot is open.
function focusLeftViewSurface(view: LeftView, tries = 0) {
  const coarse = window.matchMedia("(pointer: coarse)").matches
  if (view === "terminal") {
    if (!coarse) focusHerdrTerminal()
    return
  }
  const root = document.querySelector<HTMLElement>(
    `[data-left-view="${CSS.escape(view)}"]`
  )
  if (root && tries === 0) root.focus({ preventScroll: true })
  if (coarse && root) return
  const input = root?.querySelector<HTMLElement>(
    "[data-view-input]:not(:disabled), iframe"
  )
  // Only while focus is still where this put it: a reader who has clicked or
  // typed elsewhere in the meantime keeps what they chose.
  if (input) {
    const here = document.activeElement
    if (here === root || here === document.body || here === null)
      input.focus({ preventScroll: true })
    return
  }
  if (tries < 20) setTimeout(() => focusLeftViewSurface(view, tries + 1), 100)
}

// A tab strip that shows full text labels when they fit, and collapses every
// tab to its icon when the track is too narrow for the labels — rather than
// truncating the last tab to "Settin…" or forcing a horizontal scroll.
function FitTabs({
  tabs,
  listClassName,
  trailing,
  tour,
}: {
  tabs: TabDef[]
  listClassName?: string
  // The onboarding tour's anchor (see lib/onboarding.ts).
  tour?: string
  // Pinned to the right of the strip, outside the scrolling track so it stays
  // reachable however many tabs there are.
  trailing?: React.ReactNode
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const measureRef = React.useRef<HTMLDivElement>(null)
  const [compact, setCompact] = React.useState(false)

  React.useLayoutEffect(() => {
    const scroll = scrollRef.current
    const measure = measureRef.current
    if (!scroll || !measure) return
    const check = () => {
      // `measure` always renders the full-text tabs (hidden), so its natural
      // width is the space the labels need. If that can't fit the visible
      // track, switch to icons. The +1 absorbs sub-pixel rounding.
      setCompact(measure.scrollWidth > scroll.clientWidth + 1)
    }
    const ro = new ResizeObserver(check)
    ro.observe(scroll)
    ro.observe(measure)
    check()
    return () => ro.disconnect()
  }, [])

  return (
    <TabsList className={cn(stripClass, listClassName)} data-tour={tour}>
      {/* no-scrollbar hides the scrollbar so it doesn't steal row height. */}
      <div
        ref={scrollRef}
        className="no-scrollbar relative flex min-w-0 flex-1 overflow-x-auto"
      >
        {tabs.map(({ value, label, icon: Icon, badge, className }) => (
          <TabsTrigger
            key={value}
            value={value}
            className={cn(tabClass, className)}
            title={compact ? label : undefined}
          >
            {compact ? <Icon className="size-4" aria-label={label} /> : label}
            {badge}
          </TabsTrigger>
        ))}
        {/* Hidden full-text copy used only to measure the width the labels
            need; absolutely positioned so it never affects layout or the
            track's own width (which would create a measurement feedback loop). */}
        <div
          ref={measureRef}
          aria-hidden
          className="pointer-events-none invisible absolute top-0 left-0 flex"
        >
          {tabs.map(({ value, label, badge, className }) => (
            <span key={value} className={cn(tabClass, className)}>
              {label}
              {badge}
            </span>
          ))}
        </div>
      </div>
      {trailing}
    </TabsList>
  )
}

function Pane({
  show,
  children,
}: {
  show: boolean
  children: React.ReactNode
}) {
  return (
    <div className={cn("absolute inset-0 flex flex-col", !show && "hidden")}>
      {children}
    </div>
  )
}

export function App() {
  return (
    <AppProvider>
      {simpleApp ? <SimpleApp /> : <Shell />}
      <SignedOutBar />
      <Toaster />
    </AppProvider>
  )
}

// The simple app (src/simple): /m and below. A phone opening lasso's root
// lands there unless this device chose the full UI (simple/route.ts). A deep
// link into the full UI (/chat, /agents) is taken as asked, except a bot's
// page: that is where a bot's notification points, and a tap on one should
// open the app this device uses, not the other one.
if (wantsSimple()) {
  const path = window.location.pathname
  const bot = /^\/bots\/([^/]+)\/?$/.exec(path)
  if (path === "/") window.location.replace(SIMPLE_BASE)
  else if (path === "/bots" || path === "/bots/")
    window.location.replace(simplePath({ view: "bots" }))
  else if (bot && bot[1] !== "manage")
    window.location.replace(
      simplePath({ view: "bot", name: decodeURIComponent(bot[1]) })
    )
}
const simpleApp = isSimplePath(window.location.pathname)

function Shell() {
  const [rightView, setRightView] = React.useState<RightView>("files")
  // A tab brought on screen by something other than the strip — a terminal
  // link revealing Browser, an agent's open_file revealing Files — while the
  // human has that tab HIDDEN. The Browser and Files panes are the only places
  // those land, so the reveal shows the tab anyway, lit in its usual slot,
  // until the human picks another; hiding a tab hides it from the strip, not
  // from the things that need it. Cleared by any other selection.
  const [revealed, setRevealed] = React.useState<RightView | null>(null)
  const reveal = React.useCallback((id: RightView) => {
    setRevealed(id)
    setRightView(id)
  }, [])
  const selectRightView = React.useCallback((id: RightView) => {
    setRightView(id)
    setRevealed((r) => (r === id ? r : null))
  }, [])
  // Which face of the focused pane the left column shows: the herdr terminal,
  // or the agent session as a conversation. The terminal iframe stays MOUNTED
  // and sized underneath either way — the chat is an overlay, not a swap — so
  // the shared herdr pty keeps its width (and every other pane keeps its
  // layout) while the chat is up, exactly as the mobile sidebar overlay does.
  // It is also the URL's path (lib/url), one history entry per change, so a
  // chat opened from the grid has a Back that returns to the grid.
  const [leftView, setLeftView] = React.useState<LeftView>(leftViewFromPath)
  const viewSynced = React.useRef(false)
  React.useEffect(() => {
    writeLeftView(leftView, viewSynced.current)
    viewSynced.current = true
  }, [leftView])
  // Anonymous usage analytics: which built-in view is open (a plugin's view
  // is not reported at all).
  React.useEffect(() => {
    const view: TelemetryView | undefined =
      leftView === "agents"
        ? "grid"
        : leftView === "terminal" || leftView === "chat" || leftView === "bots"
          ? leftView
          : undefined
    if (view) trackView(view)
  }, [leftView])
  // The grid stays MOUNTED under a chat opened from it, so Back lands where the
  // reader left it: its scroll, filter, grouping and every card's own scroll and
  // draft. Leaving for the terminal lets it go, and its polls with it.
  const [keepGrid, setKeepGrid] = React.useState(leftView === "agents")
  React.useEffect(() => {
    if (leftView === "agents") setKeepGrid(true)
    else if (leftView === "terminal") setKeepGrid(false)
  }, [leftView])
  // The chat's own left sidebar: the fleet's agents, beside the conversation.
  // Server state (ui_state.chat_sidebar), so a reload or another device opens
  // the chat as it was left. Unlike the right sidebar's layout it needs no
  // ownership claim: it takes no width from the shared pty (the chat is an
  // overlay over a terminal that stays sized), and only a click writes it.
  const chatSidebar = useUIState().chat_sidebar ?? false
  const toggleLeftView = React.useCallback(() => {
    // From the grid the Chat button means the single conversation; otherwise a
    // straight terminal <-> chat flip.
    const next = leftView === "chat" ? "terminal" : "chat"
    setLeftView(next)
    if (next === "chat") {
      // The composer is the input surface now, so focus LEAVES the terminal —
      // the dial hands it back on its way out, and a view opened to be READ
      // must not pop a keyboard over itself. xterm holding focus behind the
      // chat is also what sent a desktop's keystrokes into a terminal nobody
      // was looking at.
      blurHerdrTerminal()
      return
    }
    // The other way hands focus back, but only where there is a hardware
    // keyboard to use it: focusing xterm on a phone raises the on-screen
    // keyboard over a terminal the reader had not asked to type into yet. They
    // type through the dial, which focuses itself when it is used.
    if (!window.matchMedia("(pointer: coarse)").matches) focusHerdrTerminal()
  }, [leftView])
  // The view menu's pick. Every view but the terminal is a reading surface
  // laid over it, so entering one blurs xterm for the reason toggleLeftView
  // gives; landing on the terminal hands the keyboard back where there is a
  // hardware one.
  const selectLeftView = React.useCallback((next: LeftView) => {
    setLeftView(next)
    if (next !== "terminal") blurHerdrTerminal()
    else if (!window.matchMedia("(pointer: coarse)").matches)
      focusHerdrTerminal()
  }, [])
  // A pick from a view menu (the footer's or the phone picker) is focused once
  // the menu has closed, not when it is made: Radix hands focus back to the
  // menu's trigger on close, which would take it straight off the view just
  // chosen. onCloseAutoFocus reads this, cancels that return and focuses the
  // view instead.
  const menuPickRef = React.useRef<LeftView | null>(null)
  const pickViewFromMenu = React.useCallback(
    (next: LeftView) => {
      menuPickRef.current = next
      selectLeftView(next)
    },
    [selectLeftView]
  )
  const focusMenuPick = React.useCallback((e: Event) => {
    const picked = menuPickRef.current
    menuPickRef.current = null
    if (picked === null) return
    e.preventDefault()
    focusLeftViewSurface(picked)
  }, [])
  // The grid holds a composer per card, so entering it blurs the terminal for
  // the same reason the single chat does; leaving for the terminal refocuses.
  const toggleAgentsView = React.useCallback(() => {
    const next = leftView === "agents" ? "terminal" : "agents"
    setLeftView(next)
    if (next === "agents") blurHerdrTerminal()
    else if (!window.matchMedia("(pointer: coarse)").matches)
      focusHerdrTerminal()
  }, [leftView])
  const toggleBotsView = React.useCallback(() => {
    const next = leftView === "bots" ? "terminal" : "bots"
    setLeftView(next)
    if (next === "bots") blurHerdrTerminal()
    else if (!window.matchMedia("(pointer: coarse)").matches)
      focusHerdrTerminal()
  }, [leftView])
  // The footer's left-hand toggle, whose subject is the mode it sits in. In the
  // terminal it is herdr's OWN sidebar — a chord into the TUI, because herdr's
  // socket API has no method for it and reports no state for it either, so the
  // button is an action rather than an indicator. In the chat it is lasso's agent
  // list, whose state lasso does own (ui_state.chat_sidebar).
  const toggleLeftSidebar = React.useCallback(() => {
    if (leftView === "chat")
      patchUIState({ chat_sidebar: !(uiStateNow().chat_sidebar ?? false) })
    else toggleHerdrSidebar()
  }, [leftView])
  const [collapsed, setCollapsed] = React.useState(false)
  const [newOpen, setNewOpen] = React.useState(false)
  // Analytics: the right sidebar's built-in tabs while it is open, and the
  // New dialog. Plugin tabs are not reported.
  React.useEffect(() => {
    if (collapsed) return
    if (
      rightView === "files" ||
      rightView === "scratch" ||
      rightView === "browser" ||
      rightView === "settings"
    )
      trackView(rightView)
  }, [rightView, collapsed])
  React.useEffect(() => {
    if (newOpen) trackView("new_form")
  }, [newOpen])
  const [newTab, setNewTab] = React.useState<NewDialogTab>("agent")
  const [newBoth, setNewBoth] = React.useState(false)
  const [newTypeRequest, setNewTypeRequest] = React.useState<{
    type: AgentType
  } | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false)
  const [asksOpen, setAsksOpen] = React.useState(false)
  // Whether the Inbox is on screen (its dialog or its sidebar tab), for ⌘Z.
  const inboxShownRef = React.useRef(false)
  const [switcherOpen, setSwitcherOpen] = React.useState(false)
  const [hostMenuOpen, setHostMenuOpen] = React.useState(false)
  // Keep the Files tab's git badge live even while another sidebar tab is
  // selected — the footer shows the same badge while the sidebar is collapsed.
  const diff = useDiff()
  const diffDirty = diff.data?.dirty ?? 0
  const gitReady = diff.data?.isRepo === true
  const rightPanel = React.useRef<PanelImperativeHandle>(null)
  const ui = useUIState()

  // The strip: built-ins plus every enabled plugin's tabs, ordered and hidden
  // by ui_state.sidebar_tabs (lib/sidebar-tabs.ts). `strip` is what renders —
  // the visible tabs, plus a revealed one the human had hidden.
  const plugins = usePlugins()
  const asksWaiting = useAsks().data?.counts.waiting ?? 0
  inboxShownRef.current = asksOpen || (rightView === "inbox" && !collapsed)
  const pluginTabs = React.useMemo(
    () => pluginTabsOf(plugins.data),
    [plugins.data]
  )
  const pluginTabInfos = React.useMemo(
    () => pluginTabs.map((p) => p.tab),
    [pluginTabs]
  )
  const tabOrder = React.useMemo(
    () => resolveSidebarTabs(ui.sidebar_tabs, pluginTabInfos),
    [ui.sidebar_tabs, pluginTabInfos]
  )
  const visibleTabs = React.useMemo(
    () => tabOrder.filter((t) => !t.hidden).map((t) => t.id),
    [tabOrder]
  )
  const strip = React.useMemo(
    () =>
      tabOrder.filter((t) => !t.hidden || t.id === revealed).map((t) => t.id),
    [tabOrder, revealed]
  )
  // Plugin panes mount on first selection — an unvisited plugin tab costs no
  // iframe, no page load and no bridge — and stay mounted after, like the
  // built-in panes, so switching away and back keeps the page's own state. A
  // plugin that goes away (disabled, or awaiting re-approval) drops out of
  // pluginTabs, which unmounts its frame.
  const [visitedPlugins, setVisitedPlugins] = React.useState<Set<string>>(
    () => new Set()
  )
  React.useEffect(() => {
    if (!rightView.startsWith("plugin:")) return
    setVisitedPlugins((prev) =>
      prev.has(rightView) ? prev : new Set(prev).add(rightView)
    )
  }, [rightView])

  // The Bots view mounts on its first visit and then stays, invisible, like a
  // plugin view: a conversation's scroll and draft and the page it was on are
  // still there when the reader comes back, and its polls stop while hidden.
  const [botsMounted, setBotsMounted] = React.useState(leftView === "bots")
  React.useEffect(() => {
    if (leftView === "bots") setBotsMounted(true)
  }, [leftView])

  // Plugin views for the main window, by the same rule as the panes: mounted
  // the first time they are shown, then kept (invisible) so leaving for the
  // terminal and back does not reload the page. A long-running app is the
  // point of a view; reloading it on every glance at the terminal would lose
  // whatever it was showing.
  const pluginViews = React.useMemo(
    () => pluginViewsOf(plugins.data),
    [plugins.data]
  )
  const [visitedViews, setVisitedViews] = React.useState<Set<string>>(
    () => new Set()
  )
  React.useEffect(() => {
    if (!isPluginView(leftView)) return
    setVisitedViews((prev) =>
      prev.has(leftView) ? prev : new Set(prev).add(leftView)
    )
  }, [leftView])
  // A plugin view that is not there — a stale link, its plugin disabled or
  // awaiting re-approval — falls back to the terminal. Judged only once the
  // listing has answered, for the reason the sidebar's fallback below gives.
  React.useEffect(() => {
    if (!isPluginView(leftView) || plugins.isPending) return
    if (pluginViews.some((v) => v.view.global_id === leftView)) return
    setLeftView("terminal")
  }, [leftView, pluginViews, plugins.isPending])
  const currentView = isPluginView(leftView)
    ? (() => {
        const v = pluginViews.find((p) => p.view.global_id === leftView)
        return {
          label: v?.view.label ?? "View",
          icon: pluginIcon(v?.view.icon),
        }
      })()
    : (MAIN_VIEWS.find((v) => v.id === leftView) ?? MAIN_VIEWS[0])
  // Only the terminal and the chat have a left-hand list to toggle (herdr's
  // sidebar, lasso's agents). The grid, Bots (whose list is its own) and a
  // plugin's view cover the terminal and dock nothing, so the toggle and ⌘B
  // are off there.
  const noLeftSidebar = leftView !== "terminal" && leftView !== "chat"
  // The view picker below md, where the footer and its menu are gone. Opened
  // by the input dial's root over the terminal, and by the Views button every
  // view that covers the dial carries instead: a plugin view's in the dial's
  // corner, the chat's and Bots' in their headers. Controlled, with its own
  // anchor in the parent document, for the reason HostSwitcher gives. Where it
  // opens from decides where that anchor sits.
  const [mobileViewsOpen, setMobileViewsOpen] = React.useState(false)
  const viewsFrom =
    leftView === "chat" || leftView === "bots"
      ? "header"
      : isPluginView(leftView)
        ? "corner"
        : "dial"

  // The active host (SSE-driven), mirrored into a ref so the (referentially
  // stable) popstate handler always sees the current one. herdr's focused pane
  // is deliberately NOT part of the URL — see lib/url.
  const { host } = useApp()
  const hostRef = React.useRef(host)
  hostRef.current = host

  const savedLayout = React.useMemo<Layout | undefined>(() => {
    try {
      const v = lsGet("lasso-layout")
      return v ? (JSON.parse(v) as Layout) : undefined
    } catch {
      return undefined
    }
  }, [])

  // Keep the app pinned to the space above the mobile keyboard so the terminal's
  // input line never hides behind it (no-op on desktop).
  React.useEffect(syncViewportHeight, [])

  // Clear URL state we no longer honor, once on mount: a legacy #hash
  // (setQueryParams drops the fragment), the ?view= of the retired left tab
  // strip, and any stale ?pane= from a link written before pane focus left the
  // URL — so we never look like we honor a param we ignore. ?host= (owned by
  // HostSwitcher) and the path (the left view) are lasso's URL state.
  React.useEffect(() => {
    setQueryParams({ view: null, pane: null })
  }, [])

  // Back/forward re-points lasso at the host the history entry names. The
  // focused pane is not restored — that is herdr's state, and a browser history
  // step must not re-point it (see lib/pane-focus's restoreHost).
  React.useEffect(() => {
    const onPop = () => {
      // The path already names the view, so this set pushes nothing. Arriving
      // at a reading view drops the terminal's focus, as entering one does.
      const view = leftViewFromPath()
      setLeftView(view)
      if (view !== "terminal") blurHerdrTerminal()
      const host = getQueryParam("host") ?? "local"
      if (host !== hostRef.current) {
        restoreHost(host).catch((e) =>
          toast.error(`host switch failed: ${(e as Error).message}`)
        )
      }
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])

  // The sidebar's last open width (% of the group), so expanding restores it
  // rather than snapping to minSize. react-resizable-panels' expand() only
  // remembers the size from this session, so a sidebar that loads collapsed (or
  // whose persisted layout is ~0) would expand thin — we resize() explicitly
  // instead. The width is persisted to localStorage (see lib/sidebar) so it also
  // survives a page reload / lasso restart, not just refreshed as the user drags.
  const expandSidebar = React.useCallback(() => {
    // Prefer the synced width (shared across tabs); fall back to the device-
    // local memory for installs that have never persisted one.
    const synced = uiStateNow().sidebar_pct
    rightPanel.current?.resize(`${synced >= 15 ? synced : sidebarPctNow()}%`)
  }, [])
  const collapseSidebar = React.useCallback(() => {
    const p = rightPanel.current
    if (!p) return
    const s = p.getSize().asPercentage
    if (s > 5) setSidebarPct(s) // capture the true open width before hiding
    p.collapse()
  }, [])
  // The user-driven toggle. It stamps intent, which is what makes this tab the
  // owner of the synced sidebar layout (lib/sidebar, uilock.go) — expand and
  // collapse themselves don't, because the SSE apply effect below calls them
  // too and an applied change must not claim ownership back.
  const toggleSidebar = React.useCallback(() => {
    markSidebarIntent()
    if (rightPanel.current?.isCollapsed()) expandSidebar()
    else collapseSidebar()
  }, [expandSidebar, collapseSidebar])
  // The chat's own way in, for the widths where nothing else reaches the right
  // sidebar: the footer is md+ and the input dial's `sidebar` command lives
  // inside the terminal iframe the chat overlays. An OPEN rather than a toggle —
  // below md the panel covers the header the menu item sits in, so it can only
  // ever be invoked against a collapsed one — and it stamps intent like ⌘\,
  // being a human moving the layout.
  const openSidebar = React.useCallback(() => {
    markSidebarIntent()
    expandSidebar()
  }, [expandSidebar])

  // ⌘, and the desktop app's Advanced Settings: the sidebar on Settings ›
  // General, opened with intent like ⌘⇧F (a human asked for it).
  const openGeneralSettings = React.useCallback(() => {
    showGeneralSettings()
    selectRightView("settings")
    if (rightPanel.current?.isCollapsed()) openSidebar()
  }, [openSidebar, selectRightView])

  // A link clicked in a terminal (lib/sidebar-browser.ts): show it in the
  // Browser tab. BrowserTab loads the URL itself; this only reveals it.
  React.useEffect(
    () =>
      onSidebarBrowserOpen(() => {
        reveal("browser")
        openSidebar()
      }),
    [openSidebar, reveal]
  )

  // An agent opened a page in the shared browser (lib/browser-profiles.ts):
  // reveal the Browser tab, opening the sidebar with intent for the same
  // reason as open_file below. BrowserTab switches profile and page itself.
  React.useEffect(
    () =>
      onBrowserShowRequest(() => {
        setRightView("browser")
        if (rightPanel.current?.isCollapsed()) openSidebar()
      }),
    [openSidebar]
  )

  // An agent opened a file for the human (lib/open-file.ts): show the Files
  // tab, and open the sidebar if it is collapsed. Through openSidebar, which
  // stamps intent like ⌘\ — the human asked the agent to show them this, so
  // it is their layout change and must win the synced-layout claim rather than
  // be refused as an unattended echo. An already-open sidebar is left at the
  // width it has.
  React.useEffect(
    () =>
      onRevealFiles(() => {
        reveal("files")
        if (rightPanel.current?.isCollapsed()) openSidebar()
      }),
    [openSidebar, reveal]
  )

  // Footer navigation. New always opens on the agent tab — the terminal tab is
  // ⌘I's business — and the mobile dial's "new" command shares this.
  const openNew = React.useCallback(() => {
    setNewTab("agent")
    setNewBoth(false)
    setNewTypeRequest(null)
    setNewOpen(true)
  }, [])
  // The mobile chat header's New: the one creator a reading view opens with
  // BOTH tabs, since below md that header is the chat's whole chrome and there
  // is no footer New to fall back on for a terminal. A terminal made from it
  // switches the view to the terminal (onTerminalCreated below).
  const openNewFromChat = React.useCallback(() => {
    setNewTab("agent")
    setNewBoth(true)
    setNewTypeRequest(null)
    setNewOpen(true)
  }, [])

  // The first-run tour. It opens by itself once the server says this lasso has
  // never finished or skipped it (the client default reads true, so nothing
  // flashes before the first fetch lands), and again whenever Settings asks.
  // Closing it records onboarding_done either way; a replay leaves the right
  // sidebar on the tab it started from, which is Settings when it came from
  // there.
  const [tourOpen, setTourOpen] = React.useState(false)
  const tourReturn = React.useRef<RightView | null>(null)
  const rightViewRef = React.useRef(rightView)
  rightViewRef.current = rightView
  const beginTour = React.useCallback(() => {
    tourReturn.current = rightViewRef.current
    setNewOpen(false)
    setShortcutsOpen(false)
    setSwitcherOpen(false)
    setHostMenuOpen(false)
    setTourOpen(true)
  }, [])
  React.useEffect(() => onStartOnboarding(beginTour), [beginTour])
  const autoTourDone = React.useRef(false)
  React.useEffect(() => {
    if (autoTourDone.current || ui.onboarding_done !== false) return
    autoTourDone.current = true
    beginTour()
  }, [ui.onboarding_done, beginTour])
  // Below md an open sidebar covers the terminal, so the tour closes it to
  // show the terminal and reopens it at the end (a replay from Settings).
  const tourReopen = React.useRef(false)
  const endTour = React.useCallback(() => {
    setTourOpen(false)
    if (tourReturn.current) selectRightView(tourReturn.current)
    tourReturn.current = null
    if (tourReopen.current) openSidebar()
    tourReopen.current = false
    if (uiStateNow().onboarding_done !== true)
      patchUIState({ onboarding_done: true })
  }, [selectRightView, openSidebar])
  const prepareTour = React.useCallback(
    (what: TourPrepare) => {
      if (what === "bots") {
        setLeftView("bots")
        blurHerdrTerminal()
      } else if (what === "terminal") {
        setLeftView("terminal")
        blurHerdrTerminal()
        if (
          !window.matchMedia("(min-width: 768px)").matches &&
          rightPanel.current?.isCollapsed() === false
        ) {
          tourReopen.current = true
          markSidebarIntent()
          collapseSidebar()
        }
      } else {
        selectRightView("files")
        if (rightPanel.current?.isCollapsed()) openSidebar()
      }
    },
    [selectRightView, openSidebar, collapseSidebar]
  )

  // Collapsing the sidebar hands the screen back to the terminal, so hand it
  // the keyboard too rather than leaving focus parked on the footer button.
  // Expanding leaves focus where it is — the user is looking at what they just
  // opened, and stealing it would type their next keystroke into herdr.
  const toggleSidebarFromFooter = React.useCallback(() => {
    const wasOpen = rightPanel.current?.isCollapsed() === false
    toggleSidebar()
    if (wasOpen) focusHerdrTerminal()
  }, [toggleSidebar])

  // Below md there is no footer — it's md+ only — and an open sidebar covers
  // the whole screen there, so the tab strip's ✕ is the ONLY pointer route back
  // (the input dial is behind that overlay, with its sidebar command).
  // Same hand-off as the footer toggle: closing gives the terminal the keyboard
  // — but only when the terminal is what it uncovers. Over the chat or the
  // agents grid the iframe is hidden behind an overlay, so focusing it would pop
  // a phone's keyboard for a surface nobody can see and aim the next keystrokes
  // at herdr instead of the composer (the same reason entering the chat blurs
  // it).
  const closeSidebar = React.useCallback(() => {
    markSidebarIntent()
    collapseSidebar()
    if (leftView === "terminal") focusHerdrTerminal()
  }, [collapseSidebar, leftView])

  // Picking an agent from the sidebar's Agents tab: close the panel — below md it
  // covers the very view that answers the tap — and land on that agent's
  // CONVERSATION, never the terminal. The list is one row per conversation, so a
  // pick is a request to read one; a phone dropped on the terminal instead would
  // answer it with a pane you cannot scroll back through or type into without the
  // dial. The keyboard is deliberately NOT handed to the terminal on the way (the
  // ✕ does that): focusing xterm here would pop a phone's on-screen keyboard over
  // a session nobody has asked to type into yet, and aim it at herdr rather than
  // at the composer.
  const pickAgent = React.useCallback(() => {
    markSidebarIntent()
    collapseSidebar()
    setLeftView("chat")
    blurHerdrTerminal()
  }, [collapseSidebar])

  // The Agents tab is md:hidden — at md+ the same list is the chat's docked
  // column — so a window widened across the breakpoint while it is selected would
  // leave a pane showing with no lit trigger above it. Fall back to Files, which
  // is where the strip starts.
  React.useEffect(() => {
    if (rightView !== "agents") return
    const mq = window.matchMedia("(min-width: 768px)")
    const check = () => {
      if (mq.matches) selectRightView(fallbackTab(visibleTabs, true))
    }
    check()
    mq.addEventListener("change", check)
    return () => mq.removeEventListener("change", check)
  }, [rightView, visibleTabs, selectRightView])

  // The selected tab stopped existing — hidden in Settings (here or in another
  // browser), or its plugin disabled or awaiting re-approval. Fall back to
  // Files, or the first tab that can show at this width when Files is hidden
  // too, rather than leave a pane with nothing lit above it. A plugin tab is
  // only judged once the listing has ANSWERED: before that every plugin tab
  // looks absent, and bouncing off one would be a flicker on every load.
  React.useEffect(() => {
    if (strip.includes(rightView)) return
    if (rightView.startsWith("plugin:") && plugins.isPending) return
    selectRightView(
      fallbackTab(visibleTabs, window.matchMedia("(min-width: 768px)").matches)
    )
  }, [strip, rightView, visibleTabs, plugins.isPending, selectRightView])

  // The footer button is separate from the menu's mobile-capable anchor.
  // Capture its pointer-down state before Radix's outside-click dismissal, so
  // that same click toggles closed rather than reopening the menu.
  const hostOpenAtPointerDown = React.useRef<boolean | null>(null)
  const openHostMenu = React.useCallback(() => setHostMenuOpen(true), [])
  // ⌘K, and the phone picker's Search: herdr's own pane search in the
  // terminal; from a reading view the question is "which conversation next",
  // across the fleet — herdr's search only knows one machine's panes and
  // answers by moving a terminal nobody is looking at. The grid already has
  // that search in its own nav, filtering the cards in place, so there it just
  // puts the cursor in it rather than opening a second one.
  const openSearch = React.useCallback(() => {
    if (leftView === "terminal") openHerdrGoto()
    else if (leftView === "agents") {
      const f = document.querySelector<HTMLInputElement>(
        "input[data-agents-filter]"
      )
      f?.focus()
      f?.select()
    } else setSwitcherOpen(true)
  }, [leftView])
  const toggleHostMenu = React.useCallback(() => {
    const wasOpen = hostOpenAtPointerDown.current
    hostOpenAtPointerDown.current = null
    setHostMenuOpen((current) => !(wasOpen ?? current))
  }, [])

  // The input dial's root, wherever the footer that carries the view menu is
  // hidden: every width below md, phone or a desktop window dragged narrow.
  React.useEffect(() => {
    const onMobileCommand = (event: Event) => {
      const command = (event as CustomEvent<MobileCommand>).detail
      if (command === "views") setMobileViewsOpen(true)
    }
    window.addEventListener(MOBILE_COMMAND_EVENT, onMobileCommand)
    return () =>
      window.removeEventListener(MOBILE_COMMAND_EVENT, onMobileCommand)
  }, [])

  // ⌘K → herdr's own pane search, ⌘P → the file viewer's quick open, ⌘O/⌘⇧O → a Git/Scratch agent and ⌘I → a
  // terminal in the New dialog, ⌘⇧I → the Inbox, ⌘;/⌘J/⌘E/⌘./⌘B → the left column's views and sidebar, ⌘\ and ⌘⇧F/S/B →
  // the right sidebar, ⌘⇧M → the simple app, ⌘/ → toggles the keyboard-shortcuts reference, ⌘, → Settings › General. Bound to the Cmd key only (not Ctrl) so it
  // never clobbers terminal control keys like Ctrl-H (backspace). The
  // herdr/shell terminal iframes re-dispatch Cmd-shortcuts to this document, so
  // these work even while a terminal holds focus. (See SHORTCUTS, the reference
  // list shown in Settings.)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const was = e.defaultPrevented
      handleKey(e)
      // A chord this handler acted on; which one is never reported.
      if (!was && e.defaultPrevented) trackFeature("shortcut_used")
    }
    const handleKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (e.shiftKey) {
        // ⌘⇧M → the simple app, remembered on this device like the view
        // menu's Simple view (simple/route.ts); ⌘⇧M there comes back.
        if (k === "m") {
          e.preventDefault()
          switchUI("simple")
          return
        }
        // ⌘⇧I → the Inbox dialog, open or shut.
        if (k === "i") {
          e.preventDefault()
          setAsksOpen((o) => !o)
          return
        }
        // ⌘⇧O is ⌘O's Scratch twin (see the ⌘O branch below).
        if (k === "o") {
          e.preventDefault()
          setNewTab("agent")
          setNewBoth(false)
          setNewTypeRequest({ type: "scratch" })
          setNewOpen(true)
          return
        }
        // ⌘⇧ + a tab's initial jumps the right sidebar to it, opening the
        // sidebar if collapsed — through openSidebar, so it stamps intent and
        // wins the synced-layout claim like ⌘\.
        const face: RightView | undefined =
          k === "f"
            ? "files"
            : k === "s"
              ? "scratch"
              : k === "b"
                ? "browser"
                : undefined
        if (!face) return
        e.preventDefault()
        setRightView(face)
        if (rightPanel.current?.isCollapsed()) openSidebar()
        return
      }
      // ⌘Z with the Inbox on screen brings back the ask just dropped, while
      // lasso still allows it; otherwise the key is whoever else's.
      if (k === "z") {
        const t = e.target as HTMLElement | null
        const typing =
          t?.tagName === "INPUT" ||
          t?.tagName === "TEXTAREA" ||
          t?.isContentEditable
        if (inboxShownRef.current && !typing && undoLastDrop())
          e.preventDefault()
        return
      }
      if (k === "\\") {
        e.preventDefault()
        toggleSidebar()
      } else if (k === "k") {
        e.preventDefault()
        openSearch()
      } else if (k === "p") {
        // ⌘P → the file viewer's quick open, VS Code's Go to File. It searches
        // the Files tab's folder, so the tab (and a collapsed sidebar) comes
        // into view first; the panel picks the request up once it mounts.
        e.preventDefault()
        setRightView("files")
        if (rightPanel.current?.isCollapsed()) openSidebar()
        requestQuickOpen()
      } else if (k === "o" || k === "i") {
        e.preventDefault()
        setNewTab(k === "o" ? "agent" : "terminal")
        setNewBoth(false)
        if (k === "o") setNewTypeRequest({ type: "git" })
        // ⌘I asks for a TERMINAL, and chat mode's creator has no terminal to
        // offer (see NewDialog's agentsOnly) — so it hands the screen back
        // first, rather than opening an agent form in answer to a terminal
        // shortcut. ⌘O stays where it is: a new agent is exactly what the chat
        // is for, and its dialog is pinned to agents there anyway.
        if (k === "i") setLeftView("terminal")
        setNewOpen(true)
      } else if (k === "/") {
        e.preventDefault()
        setShortcutsOpen((o) => !o)
      } else if (k === ",") {
        e.preventDefault()
        openGeneralSettings()
      } else if (k === "j") {
        e.preventDefault()
        toggleLeftView()
      } else if (k === "e") {
        e.preventDefault()
        toggleAgentsView()
      } else if (k === ".") {
        e.preventDefault()
        toggleBotsView()
      } else if (k === ";") {
        // The terminal's own key: not a toggle, since from any view the
        // answer is the same place.
        e.preventDefault()
        setLeftView("terminal")
        if (!window.matchMedia("(pointer: coarse)").matches)
          focusHerdrTerminal()
      } else if (k === "b") {
        e.preventDefault()
        // Same rule as the footer button, which is disabled in the grid and a
        // plugin's view: there is no docked column there, and herdr's sidebar
        // is behind the overlay.
        if (!noLeftSidebar) toggleLeftSidebar()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [
    toggleSidebar,
    openSidebar,
    toggleLeftView,
    toggleAgentsView,
    toggleBotsView,
    toggleLeftSidebar,
    noLeftSidebar,
    openSearch,
    openGeneralSettings,
  ])

  // Apply the synced sidebar layout continuously — including changes arriving
  // from other tabs over SSE — not just once at load. The sidebar's footprint
  // sets the shared herdr pty's width, so tabs must agree on it or the wider
  // one renders a blank gutter. Value guards make the echo of this tab's own
  // writes a no-op, and remote applies don't re-persist because the debounced
  // persist below compares against the incoming state before writing.
  React.useEffect(() => {
    const p = rightPanel.current
    if (!p) return
    if (ui.sidebar_collapsed !== p.isCollapsed()) {
      if (ui.sidebar_collapsed) collapseSidebar()
      else expandSidebar()
      return // width settles via the expand; next pass reconciles if needed
    }
    if (!ui.sidebar_collapsed && ui.sidebar_pct >= 15) {
      const cur = p.getSize().asPercentage
      if (Math.abs(cur - ui.sidebar_pct) > 1) p.resize(`${ui.sidebar_pct}%`)
    }
  }, [ui.sidebar_collapsed, ui.sidebar_pct, collapseSidebar, expandSidebar])

  // ?open=settings is the desktop app's way in (Settings › Info › Advanced
  // Settings). It is an instruction, not state, so it is read once and
  // dropped from the URL: a reload or a shared link must not reopen it. It
  // acts once the synced layout has arrived (and the effect above applied
  // it), or a stored collapsed sidebar would close it again.
  const openOnLoad = React.useRef(getQueryParam("open") === "settings")
  React.useEffect(() => {
    if (openOnLoad.current) setQueryParams({ open: null })
  }, [])
  // Read in render: Shell re-renders when the ui_state query settles, a
  // failed fetch included (which leaves `ui` the same defaults object).
  const uiSettled = uiStateSettled()
  React.useEffect(() => {
    if (!openOnLoad.current || !uiSettled) return
    openOnLoad.current = false
    openGeneralSettings()
  }, [uiSettled, openGeneralSettings])

  // Debounced persist of the sidebar layout: onResize fires for every frame of
  // a drag (and for programmatic applies), so wait for it to settle, then write
  // only what actually differs from the synced state — a remote apply therefore
  // never echoes a write back.
  const layoutPersist = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleLayoutPersist = React.useCallback(
    (collapsedNow: boolean, pct: number) => {
      if (layoutPersist.current) clearTimeout(layoutPersist.current)
      layoutPersist.current = setTimeout(() => {
        layoutPersist.current = null
        const cur = uiStateNow()
        const patch: Parameters<typeof patchUIState>[0] = {}
        if (cur.sidebar_collapsed !== collapsedNow)
          patch.sidebar_collapsed = collapsedNow
        if (
          !collapsedNow &&
          pct > 5 &&
          Math.abs((cur.sidebar_pct || 0) - pct) > 1
        )
          patch.sidebar_pct = pct
        // Whether a human in THIS tab caused the size being written. onResize
        // fires identically for a drag, a mount and the apply of a change that
        // arrived over SSE; only the first should take the layout lock.
        if (Object.keys(patch).length > 0)
          patchUIState(patch, sidebarIntentFresh())
      }, 400)
    },
    []
  )

  // The view menu's items, shared by the footer's menu and the phone picker.
  // `narrow` drops Grid, which is desktop-only (its cards need the width), and
  // the shortcuts a touch screen cannot type, and adds what the footer carries
  // at md+ and nothing else on a phone does: New, Search (⌘K's answer for the
  // view on screen), the host menu and the sidebar. They were the input dial's
  // own ring; the dial's root is this picker now, so they live here. Each one
  // opens a layer of its own, so it waits for the picker to finish closing
  // (setTimeout) rather than open while the picker's dismissal still owns the
  // pointer and the focus.
  const viewMenuItems = (narrow: boolean) => (
    <>
      {MAIN_VIEWS.filter((v) => !(narrow && v.id === "agents")).map(
        ({ id, label, icon: Icon, shortcut }) => (
          <DropdownMenuItem key={id} onSelect={() => pickViewFromMenu(id)}>
            <Icon />
            {label}
            {leftView === id && <Check className="ml-1" />}
            {shortcut && !narrow && (
              <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
        )
      )}
      {pluginViews.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            Plugins
          </DropdownMenuLabel>
          {pluginViews.map(({ plugin, view }) => {
            const Icon = pluginIcon(view.icon)
            return (
              <DropdownMenuItem
                key={view.global_id}
                title={`${plugin.name}: ${view.label}`}
                onSelect={() => pickViewFromMenu(view.global_id as LeftView)}
              >
                <Icon />
                <span className="truncate">{view.label}</span>
                {leftView === view.global_id && <Check className="ml-1" />}
              </DropdownMenuItem>
            )
          })}
        </>
      )}
      {/* The way back to the simple app, from every width: the choice is
          remembered on this device (simple/route.ts). */}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => switchUI("simple")}>
        <Smartphone />
        Simple view
        {!narrow && <DropdownMenuShortcut>⌘⇧M</DropdownMenuShortcut>}
      </DropdownMenuItem>
      {narrow && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => window.setTimeout(openNew)}>
            <Plus />
            New
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => window.setTimeout(openSearch)}>
            <Search />
            Search
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => window.setTimeout(openHostMenu)}>
            <Server />
            Host
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openSidebar}>
            <PanelRightOpen />
            Sidebar
          </DropdownMenuItem>
        </>
      )}
    </>
  )

  // The built-in tabs' triggers, by id; the strip picks and orders them.
  const builtinTabs: Record<string, TabDef> = {
    // Agents leads by default, and only ever shows below md: this panel IS a
    // phone's chrome, so the list of what you could be reading belongs before
    // the files you are reading. At md+ the chat's docked column is the same
    // list and this tab is not rendered, wherever the arrangement puts it.
    agents: {
      value: "agents",
      label: "Agents",
      icon: Bot,
      className: "md:hidden",
    },
    files: {
      value: "files",
      label: "Files",
      icon: Files,
      badge: (
        <GitStatusBadge
          dirty={diffDirty}
          ready={gitReady}
          className="ml-1.5"
          textClassName="text-[13px]"
        />
      ),
    },
    inbox: {
      value: "inbox",
      label: "Inbox",
      icon: Inbox,
      badge: asksWaiting > 0 && (
        <span className="ml-1.5 rounded-full bg-bad px-1.5 font-label text-[11px] text-background tabular-nums">
          {asksWaiting}
        </span>
      ),
    },
    scratch: { value: "scratch", label: "Scratch", icon: NotebookPen },
    browser: { value: "browser", label: "Browser", icon: Globe },
    panes: { value: "panes", label: "Panes", icon: PanelsTopLeft },
    usage: { value: "usage", label: "Usage", icon: Gauge },
    settings: { value: "settings", label: "Settings", icon: Settings },
  }

  return (
    <div className="relative flex h-full w-full flex-col">
      <div className="relative min-h-0 flex-1">
        <ResizablePanelGroup
          orientation="horizontal"
          defaultLayout={savedLayout}
          onLayoutChanged={(l) => lsSet("lasso-layout", JSON.stringify(l))}
          className="h-full w-full"
        >
          <ResizablePanel
            id="left"
            defaultSize={60}
            minSize={15}
            className="flex h-full min-h-0 flex-col"
          >
            {/* term-shell is the hook the Retro 82 atmosphere draws its
                amber/teal hairline on (index.css); inert under every other
                theme. */}
            <div
              data-tour="terminal"
              className="term-shell relative isolate flex min-h-0 flex-1 flex-col"
            >
              <TerminalFrame
                id="term"
                base="/terminal"
                title="Herdr terminal"
                suppressContext
                hidden={false}
              />
              {/* The grid overlays for the same reason the single chat does: the
                  terminal stays mounted and sized underneath, so the shared pty
                  keeps its width while N transcripts (not N terminals) are read
                  above it. It comes FIRST so a chat opened from it paints on top of
                  the kept, invisible grid. */}
              {(leftView === "agents" || (leftView === "chat" && keepGrid)) && (
                <div
                  data-left-view="agents"
                  tabIndex={-1}
                  className={cn(
                    "chat-overlay absolute inset-0 z-20 flex outline-none",
                    // visibility, not display: a display:none box loses its
                    // scroll offset, which is the thing being kept.
                    leftView !== "agents" && "invisible"
                  )}
                  aria-hidden={leftView !== "agents"}
                >
                  <AgentsView
                    active={leftView === "agents"}
                    className="min-w-0 flex-1"
                    onNewAgent={openNew}
                    onShowChat={() => setLeftView("chat")}
                    onShowTerminal={() => setLeftView("terminal")}
                  />
                </div>
              )}
              {/* The chat covers the terminal without unmounting it. That is
                  what keeps the shared pty's size (a hidden iframe would refit
                  it to nothing and reflow every other pane), and it is also
                  what "replaces" the mobile input dial: the dial lives inside
                  that iframe's document, so an overlay puts it out of both
                  sight and reach while the chat's own composer is the way to
                  type. */}
              {leftView === "chat" && (
                <div
                  data-left-view="chat"
                  tabIndex={-1}
                  className="chat-overlay absolute inset-0 z-20 flex outline-none"
                >
                  {/* The agent list TAKES width from the chat, not from the
                      terminal: the overlay is the only thing that grew, so the
                      iframe underneath keeps the size the shared pty was fitted
                      to and no other client's herdr reflows. */}
                  {chatSidebar && <AgentSidebar />}
                  <ChatView
                    className="min-w-0 flex-1"
                    onShowTerminal={() => setLeftView("terminal")}
                    onShowSidebar={openSidebar}
                    onOpenViews={() => setMobileViewsOpen(true)}
                    onNew={openNewFromChat}
                  />
                </div>
              )}
              {/* Bots overlays like the chat and is kept like a plugin view:
                  visibility, not display, so a hidden one keeps its scroll. */}
              {botsMounted && (
                <div
                  data-left-view="bots"
                  tabIndex={-1}
                  className={cn(
                    "chat-overlay absolute inset-0 z-20 flex outline-none",
                    leftView !== "bots" && "invisible"
                  )}
                  aria-hidden={leftView !== "bots"}
                >
                  <BotsView
                    active={leftView === "bots"}
                    onShowTerminal={() => selectLeftView("terminal")}
                    onOpenViews={() => setMobileViewsOpen(true)}
                  />
                </div>
              )}
              {/* A plugin's views overlay the terminal like the chat, and for
                  the same reason: the shared pty keeps its size underneath.
                  Kept mounted once visited; visibility, not display, so a
                  hidden one keeps its scroll and never steals a pointer. */}
              {pluginViews
                .filter(({ view }) => visitedViews.has(view.global_id))
                .map(({ plugin, view }) => (
                  <div
                    key={`${view.global_id}\u0000${view.src}`}
                    data-left-view={view.global_id}
                    tabIndex={-1}
                    className={cn(
                      "chat-overlay absolute inset-0 z-20 flex bg-background outline-none",
                      leftView !== view.global_id && "invisible"
                    )}
                    aria-hidden={leftView !== view.global_id}
                  >
                    <PluginTab
                      plugin={plugin.name}
                      tab={view}
                      placement="main"
                      active={leftView === view.global_id}
                    />
                  </div>
                ))}
              {/* The phone's view picker. Inside a plugin view its trigger is a
                  visible button in the dial's corner (below md only: the
                  footer's menu is there at md+), since the view covers the
                  dial; anywhere else it is an invisible anchor opened from
                  elsewhere — the dial's root over the terminal, the header's
                  picker button in the chat and in Bots. Those two anchor
                  top-right, under the header's button, so the menu does not
                  open over the composer. From the dial it opens to the LEFT
                  of the root, never over it or the keys button: a menu under
                  the finger is a menu item picked by the tap that opened it.
                  The anchor itself is NOT md:hidden:
                  a touch screen gets the dial at any width (a phone on its
                  side, a tablet), and a root that opened a hidden menu would
                  do nothing at all. */}
              <div
                className={cn(
                  "absolute z-30",
                  viewsFrom === "header"
                    ? "top-10 right-3"
                    : viewsFrom === "corner"
                      ? "right-3 bottom-3"
                      : "right-[84px] bottom-[18px]"
                )}
              >
                <DropdownMenu
                  open={mobileViewsOpen}
                  onOpenChange={setMobileViewsOpen}
                >
                  {isPluginView(leftView) ? (
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="secondary"
                        size="icon"
                        className="size-11 rounded-full shadow-md md:hidden"
                        title="Switch view"
                        aria-label={`View: ${currentView.label}`}
                      >
                        <LayoutGrid />
                      </Button>
                    </DropdownMenuTrigger>
                  ) : (
                    <DropdownMenuTrigger
                      tabIndex={-1}
                      aria-hidden
                      className="pointer-events-none size-px overflow-hidden p-0 opacity-0"
                    />
                  )}
                  <DropdownMenuContent
                    side={
                      viewsFrom === "header"
                        ? "bottom"
                        : viewsFrom === "corner"
                          ? "top"
                          : "left"
                    }
                    align="end"
                    className="min-w-48"
                    onCloseAutoFocus={focusMenuPick}
                  >
                    {viewMenuItems(true)}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </ResizablePanel>

          {/* Dragging the handle is a human changing the layout, so it claims
              ownership of the synced width the same way ⌘\ does. A drag is
              recognised from the panel's onResize (noteSidebarResize), since the
              library's grab band is wider than this element; keyboard resizing
              goes through the separator's own key handling. */}
          <ResizableHandle
            withHandle
            onKeyDown={markSidebarIntent}
            className={cn(collapsed && "hidden", "sidebar-handle")}
          />

          <ResizablePanel
            id="right"
            panelRef={rightPanel}
            defaultSize={40}
            minSize={15}
            collapsible
            collapsedSize={0}
            onResize={(size) => {
              const pct = size.asPercentage
              noteSidebarResize()
              const c = pct < 0.05
              setCollapsed((prev) => (prev === c ? prev : c))
              // Remember the open width so a later expand restores it (the panel
              // snaps to 0 below minSize, so any non-zero size is a real width).
              if (pct > 5) setSidebarPct(pct)
              scheduleLayoutPersist(c, pct)
            }}
            className={cn(
              // sidebar-panel: the atmosphere's translucency opt-out at phone
              // widths, where this panel covers the terminal (see index.css).
              "sidebar-panel fx-ground relative flex h-full min-h-0 flex-col border-border border-l bg-card",
              // On a phone (index.css: below md, or a phone on its side) there
              // isn't room to split the screen, so an open sidebar takes it over
              // entirely. Gated on !collapsed so a collapsed sidebar stays hidden
              // (0-width) rather than overlaying everything.
              !collapsed && "sidebar-open"
            )}
          >
            <Tabs
              value={rightView}
              onValueChange={selectRightView}
              className="flex h-full flex-col gap-0"
            >
              <FitTabs
                tour="sidebar-tabs"
                tabs={strip.map((id): TabDef => {
                  if (isBuiltinTab(id)) return builtinTabs[id]
                  const p = pluginTabs.find((t) => t.tab.global_id === id)
                  return {
                    value: id,
                    label: p?.tab.label ?? id,
                    icon: pluginIcon(p?.tab.icon),
                  }
                })}
                trailing={
                  <>
                    {/* Scoped to the Agents tab: it makes an agent, which is what
                        that tab is a list of. Ending one is NOT here — it belongs
                        to the row whose pane it closes (AgentsTab), where the
                        question is about something on screen and a ✕ in the strip
                        cannot be mistaken for it. */}
                    {rightView === "agents" && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="ml-1 flex-none self-center md:hidden"
                        title="New agent"
                        aria-label="New agent"
                        onClick={openNew}
                      >
                        <Plus />
                      </Button>
                    )}
                    {/* The mirror of the chat header's PanelRightOpen, not a bare
                        ✕: this closes the PANEL, and next to a row's close-pane
                        control a plain cross reads as the same kind of thing. The
                        pair of glyphs says which one ends a session. */}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="mr-1 ml-1 flex-none self-center md:hidden"
                      title="Close sidebar"
                      aria-label="Close sidebar"
                      onClick={closeSidebar}
                    >
                      <PanelRightClose />
                    </Button>
                  </>
                }
              />

              <div className="relative min-h-0 flex-1">
                <Pane show={rightView === "agents"}>
                  <AgentsTab onPick={pickAgent} />
                </Pane>
                <Pane show={rightView === "files"}>
                  <FilesPanel />
                </Pane>
                <Pane show={rightView === "inbox"}>
                  <AsksTab active={rightView === "inbox" && !collapsed} />
                </Pane>
                <Pane show={rightView === "scratch"}>
                  <ScratchTab />
                </Pane>
                <Pane show={rightView === "browser"}>
                  {/* Live mode streams only while this is on screen, so an
                      unwatched shared browser can idle out. */}
                  <BrowserTab active={rightView === "browser" && !collapsed} />
                </Pane>
                <Pane show={rightView === "panes"}>
                  <ModPanesTab active={rightView === "panes" && !collapsed} />
                </Pane>
                <Pane show={rightView === "usage"}>
                  <UsageTab active={rightView === "usage"} />
                </Pane>
                <Pane show={rightView === "settings"}>
                  <SettingsTab active={rightView === "settings"} />
                </Pane>
                {pluginTabs
                  .filter(({ tab }) => visitedPlugins.has(tab.global_id))
                  .map(({ plugin, tab }) => (
                    <Pane
                      key={`${tab.global_id}\u0000${tab.src}`}
                      show={rightView === tab.global_id}
                    >
                      <PluginTab
                        plugin={plugin.name}
                        tab={tab}
                        active={rightView === tab.global_id && !collapsed}
                      />
                    </Pane>
                  ))}
              </div>
            </Tabs>
          </ResizablePanel>
        </ResizablePanelGroup>
        {/* Match the footer's left-hand Host control on desktop; keep the
          mobile input dial's host menu anchored at the terminal's right edge. */}
        <HostSwitcher
          className="absolute right-8 bottom-1 z-40 md:right-auto md:left-2"
          open={hostMenuOpen}
          onOpenChange={setHostMenuOpen}
        />
        <NewDialog
          open={newOpen}
          onOpenChange={setNewOpen}
          tab={newTab}
          onTabChange={setNewTab}
          // Both chats' creator is agents-only (see the dialog): the footer's New
          // and the sidebar's Agents tab both land here, so the entry points
          // cannot disagree about what a reading view can make. The Agents tab
          // counts whatever the left column shows — its button says "New agent",
          // and below md (the only width that tab exists at) it is the only New
          // on screen. Derived rather than latched because the modal blocks the
          // page: nothing can change the view out from under it.
          agentsOnly={
            !newBoth && (leftView !== "terminal" || rightView === "agents")
          }
          terminalHidden={leftView !== "terminal"}
          onTerminalCreated={() => setLeftView("terminal")}
          typeRequest={newTypeRequest}
        />
        <OnboardingTour
          open={tourOpen}
          onClose={endTour}
          prepare={prepareTour}
        />
        {/* ⌘? keyboard-shortcuts reference — also opened by the Settings tab's
          keyboard button. Lives here so ⌘? works from any tab. */}
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        <AsksDialog open={asksOpen} onOpenChange={setAsksOpen} />
        <AgentSwitcher
          open={switcherOpen}
          onOpenChange={setSwitcherOpen}
          onPicked={() => setLeftView("chat")}
        />
      </div>
      {/* The app's only chrome. There is no header and no floating navigation,
        so this footer is always present at desktop widths and has no visibility
        toggle: it is the only pointer route to New, both sidebars, the host menu
        and the shortcuts reference. Usage metrics scroll inside their own track
        so a long provider list can never push the controls offscreen. Below md
        it is gone — a phone keeps the whole viewport for the terminal, and a
        desktop window dragged that narrow has no room for the row either — and
        the input dial beside xterm's textarea carries the same commands at that
        width, mouse or finger (see lib/mobile-input-dial). */}
      <footer className="fx-ground hidden flex-none items-center gap-2 border-border border-t bg-card px-2 py-1 md:flex">
        <div className="flex flex-none items-center gap-1">
          {/* The list on the LEFT of the terminal column, which is a different
              thing in each view: herdr's own sidebar in the terminal, the host's
              agents in the chat (see toggleLeftSidebar). Disabled in the agents
              grid, which has no docked column and covers the terminal the chord
              would move. The chat's state is this tab's, so only there does the
              button carry a pressed state — herdr's sidebar reports nothing to
              press.
              It comes first in this row because the column it moves is the one
              nearest the edge — a control for the leftmost thing reads first
              left-to-right — and it keeps the corner-to-corner symmetry with the
              Sidebar toggle that closes the row on the right. */}
          <Button
            variant="ghost"
            size="icon-sm"
            title={
              noLeftSidebar
                ? `No sidebar in ${currentView.label}`
                : leftView === "chat"
                  ? chatSidebar
                    ? "Hide agents (⌘B)"
                    : "Show agents (⌘B)"
                  : "Toggle herdr sidebar (⌘B)"
            }
            aria-label={
              noLeftSidebar
                ? `No sidebar in ${currentView.label}`
                : leftView === "chat"
                  ? chatSidebar
                    ? "Hide agents"
                    : "Show agents"
                  : "Toggle herdr sidebar"
            }
            aria-pressed={leftView === "chat" ? chatSidebar : undefined}
            // The grid and plugin views have no docked column and cover the
            // terminal, so a chord into herdr's sidebar would move something
            // nobody can see. Off.
            disabled={noLeftSidebar}
            onClick={toggleLeftSidebar}
          >
            {leftView === "chat" ? (
              chatSidebar ? (
                <PanelLeftClose />
              ) : (
                <PanelLeftOpen />
              )
            ) : (
              <PanelLeft />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Switch host"
            aria-label="Switch host"
            data-tour="host"
            aria-haspopup="menu"
            aria-expanded={hostMenuOpen}
            onPointerDownCapture={() => {
              hostOpenAtPointerDown.current = hostMenuOpen
            }}
            onPointerCancel={() => {
              hostOpenAtPointerDown.current = null
            }}
            onKeyDownCapture={() => {
              hostOpenAtPointerDown.current = null
            }}
            onClick={toggleHostMenu}
          >
            <Server />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Keyboard shortcuts (⌘/)"
            aria-label="Keyboard shortcuts"
            data-tour="shortcuts"
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard />
          </Button>
        </div>
        <UsageFooter />
        <div className="ml-auto flex flex-none items-center gap-1">
          {/* What fills the main window, as a menu rather than a button per
              view: the built-in three (terminal, the focused session as chat,
              every agent as a grid) and then every enabled plugin's views. The
              button names where you ARE; the menu says where you can go, with
              each view's shortcut. ⌘J and ⌘E still toggle chat and grid
              against the terminal without opening it. Below md this row is
              gone and the input dial's root is the way in. */}
          {/* The Inbox's own indicator: what is waiting on the human, which
              the Sidebar button cannot say (its badge is the working tree's).
              It opens the Inbox dialog (AsksDialog), one ask at a time. */}
          <Button
            variant="ghost"
            size="sm"
            className="hidden md:inline-flex"
            aria-pressed={asksOpen}
            title={
              asksWaiting > 0
                ? `Inbox: ${asksWaiting} waiting on you`
                : "Inbox: nothing waiting"
            }
            onClick={() => setAsksOpen((o) => !o)}
          >
            <Inbox />
            Inbox
            {asksWaiting > 0 ? (
              <span className="rounded-full bg-bad px-1.5 font-label text-[11px] text-background tabular-nums">
                {asksWaiting}
              </span>
            ) : (
              <span className="size-1.5 rounded-full bg-good/70" />
            )}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                data-tour="views"
                title="Switch view"
                aria-label={`View: ${currentView.label}`}
              >
                <currentView.icon />
                <span className="max-w-[12rem] truncate">
                  {currentView.label}
                </span>
                <ChevronUp className="opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="end"
              className="min-w-48"
              onCloseAutoFocus={focusMenuPick}
            >
              {viewMenuItems(false)}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="sm"
            title="New agent or terminal (⌘O git / ⌘⇧O scratch / ⌘I)"
            data-tour="new"
            onClick={openNew}
          >
            <Plus />
            New
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={!collapsed}
            title="Toggle sidebar (⌘\)"
            onClick={toggleSidebarFromFooter}
          >
            {collapsed ? <PanelRightOpen /> : <PanelRightClose />}
            Sidebar
            {/* With the sidebar closed its Files tab's badge is offscreen, so
              the working tree's state shows here instead — the same round
              indicator the retired header carried. */}
            {collapsed && (
              <GitStatusBadge
                dirty={diffDirty}
                ready={gitReady}
                className="ml-0.5"
                textClassName="text-[11px]"
              />
            )}
          </Button>
        </div>
      </footer>
    </div>
  )
}
