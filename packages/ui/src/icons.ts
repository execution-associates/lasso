import type { Html } from "@effect/ui/html"

import {
  Archive,
  House,
  ArrowDown,
  ArrowUp,
  Download,
  LocateFixed,
  Bot,
  Calendar,
  FileDiff,
  Play,
  Plus,
  Power,
  RotateCcw,
  Square,
  SquareSplitHorizontal,
  Check,
  Copy,
  Files,
  File,
  Folder,
  FolderOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  FilePen,
  FilePlus,
  FileText,
  FolderSearch,
  GitFork,
  Globe,
  Inbox,
  Keyboard,
  Mail,
  MessageCircleQuestionMark,
  MessageSquare,
  ListTodo,
  List,
  LayoutGrid,
  History,
  Type,
  Table,
  ListChecks,
  Ellipsis,
  PenLine,
  Eye,
  TableOfContents,
  Maximize2,
  Menu,
  Minimize2,
  Moon,
  PanelRight,
  Phone,
  Pin,
  Plug,
  Radio,
  Rows2,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Sun,
  SunMoon,
  Terminal,
  Video,
  Wrench,
  X,
  PanelBottom,
} from "lucide"

/**
 * Lasso's icons: Lucide's, drawn inline at 16px in the text colour. Lucide
 * gives each as a list of SVG elements, which are built here as virtual
 * nodes so they take part in the view like any other markup.
 */
const icons = {
  sun: Sun,
  moon: Moon,
  system: SunMoon,
  check: Check,
  settings: SlidersHorizontal,
  chevron: ChevronRight,
  left: ChevronLeft,
  prompt: Terminal,
  chat: MessageSquare,
  terminal: SquareTerminal,
  inbox: Inbox,
  // Now, lasso's home: what needs the person.
  now: House,
  bots: Bot,
  asks: MessageCircleQuestionMark,
  gear: Settings,
  external: ExternalLink,
  expand: Maximize2,
  restore: Minimize2,
  close: X,
  beside: Columns2,
  below: Rows2,
  // An agent's or a bot's header: its pane shown or put away, the side area where it sits.
  "pane-beside": PanelRight,
  "pane-below": PanelBottom,
  search: Search,
  keys: Keyboard,
  // The headers' actions, one glyph each (their words are in the tooltip and the ⋯).
  plus: Plus,
  down: ArrowDown,
  up: ArrowUp,
  locate: LocateFixed,
  download: Download,
  split: SquareSplitHorizontal,
  changes: FileDiff,
  start: Play,
  stop: Square,
  restart: RotateCcw,
  park: Archive,
  fork: GitFork,
  pin: Pin,
  "close-agent": Power,
  // An agent or bot header's menu: every action that is not its view.
  menu: Menu,
  // A chat's code block copy button, and the mark claude.ai puts on an artifact link.
  copy: Copy,
  artifact: Files,
  // A chat's app links (sms:, tel:, mailto:, facetime:), one glyph per app.
  "link-sms": MessageSquare,
  "link-tel": Phone,
  "link-mailto": Mail,
  "link-facetime": Video,
  file: File,
  docs: FileText,
  list: List,
  grid: LayoutGrid,
  history: History,
  "text-style": Type,
  table: Table,
  checklist: ListChecks,
  more: Ellipsis,
  pen: PenLine,
  eye: Eye,
  outline: TableOfContents,
  folder: Folder,
  "folder-open": FolderOpen,
  // A chat's tool calls, one glyph per kind (as orca's native chat draws them).
  "tool-command": SquareTerminal,
  "tool-read": FileText,
  "tool-edit": FilePen,
  "tool-write": FilePlus,
  "tool-list": FolderSearch,
  "tool-web": Globe,
  "tool-subagent": Bot,
  "tool-todos": ListTodo,
  "tool-mcp": Plug,
  "tool-other": Wrench,
  channel: Radio,
  tools: Wrench,
  calendar: Calendar,
  ai: Sparkles,
} as const

export type IconName = keyof typeof icons

type Shape = "path" | "circle" | "rect" | "line" | "polyline" | "polygon" | "ellipse"

export const Icon = <M>(h: Html.H<M>, name: IconName) =>
  h.svg
    .class("glyph", `glyph-${name}`)
    .attrs({
      viewBox: "0 0 24 24",
      width: "16",
      height: "16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      ...(icons[name] as ReadonlyArray<readonly [string, Record<string, string | number>]>).map(
        ([tag, attrs]) =>
          (h[tag as Shape] as Html.H<M>["path"]).attrs(
            Object.fromEntries(Object.entries(attrs).map(([key, value]) => [key, String(value)])),
          ),
      ),
    )

export const modeIcon = { system: "system", light: "sun", dark: "moon" } as const satisfies Record<
  string,
  IconName
>
