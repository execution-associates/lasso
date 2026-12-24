import type { Html } from "@effect/ui/html"
import { claudeColourKeys, claudeColourRoles, throneThemeFonts } from "@throne/protocol"
import {
  ansiPairs,
  claudeLabels,
  claudeSampleColours,
  contrast,
  contrastProblems,
  diffRoles,
  type EditorRole,
  exportTheme,
  mix,
  themeVars,
  type ThemeDef,
  uiRoleGroups,
} from "../domain/themes.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, themeAgentOf } from "../model.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Panel } from "../ui/Panel.ts"
import { Badge, Tag } from "../ui/Badge.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Switch } from "../ui/Switch.ts"
import { generalTab } from "./ThemeGeneral.ts"
import { ThemePreview } from "./ThemePreview.ts"
import { ChatView } from "../agent/Chat.ts"
import { idOf } from "../domain/fleet.ts"

type H = Html.H<AppMessage>
type Part = "ui" | "ansi" | "claude"

const tabs = [
  { id: "general", label: "General" },
  { id: "interface", label: "Colours" },
  { id: "shape", label: "Shape" },
  { id: "terminal", label: "Terminal" },
  { id: "claude", label: "Claude Code" },
  { id: "type", label: "Type" },
] as const

const textures = [
  { id: "off", label: "Off" },
  { id: "subtle", label: "Subtle" },
  { id: "full", label: "Full" },
] as const

/** The label of an interface role, by its key, for the Claude Code mapping. */
const roleLabel = (key: string): string =>
  uiRoleGroups.flatMap((group) => group.roles).find((role) => role.key === key)?.label ?? key

/**
 * One colour: the native picker, its hex as text (paste #rrggbb), and how it
 * reads on the background when it is an ink.
 */
const Swatch = (
  h: H,
  options: {
    readonly theme: ThemeDef
    readonly part: Part
    readonly key: string
    readonly label: string
    readonly value: string
    readonly needs?: number | undefined
    readonly note?: string | undefined
    readonly reset?: boolean | undefined
    /** With an agent beside the editor: a button that names this field to it. */
    readonly mention?: boolean | undefined
  },
) => {
  const { theme, part, key, value } = options
  const id = `swatch-${part}-${key}`
  const ratio = options.needs === undefined ? undefined : contrast(value, theme.ui.panelBg)
  const edit = (next: string) =>
    AppMessage.EditedThemeColour({ id: theme.id, part, key, value: next.trim() })
  return h.div
    .key(`${part}-${key}`)
    .class("swatch flex min-w-0 items-center gap-2")
    .children(
      h.input
        .attr("type", "color")
        .class(
          "swatch-input h-control w-8 flex-none cursor-pointer rounded-input border border-outline bg-transparent p-0",
        )
        .attr("aria-label", `${options.label}, picker`)
        .value(value)
        .on("input", ({ value: next }) => edit(next)),
      h.label
        .class("swatch-text flex min-w-0 flex-1 flex-col text-13 text-ink")
        .attr("for", id)
        .children(
          h.span.class("truncate-1").children(options.label),
          options.note !== undefined &&
            h.span.class("truncate-1 text-11 text-muted").children(options.note),
          ratio !== undefined &&
            h.span
              .class(
                "swatch-ratio whitespace-nowrap font-mono text-11 tabular",
                ratio < options.needs! ? "text-bad" : "text-muted",
              )
              .attr(
                "title",
                `${ratio.toFixed(1)}:1 on the background; it needs ${options.needs}:1 to read`,
              )
              .children(
                `${ratio.toFixed(1)}:1 ${ratio < options.needs! ? `⚠ needs ${options.needs}` : "✓"}`,
              ),
        ),
      h.input
        .id(id)
        .class(fieldClass("swatch-hex flex-none font-mono text-12"))
        // Seven characters and the field's padding, whatever the column's width.
        .style({ width: "calc(7ch + 24px)" })
        .attr("spellcheck", "false")
        .attr("maxlength", "7")
        .value(value)
        .on("change", ({ value: next }) => edit(next)),
      options.mention === true &&
        Button(h, { kind: "quiet", label: "@" })
          .attr("title", `Name ${part}.${key} to the agent`)
          .attr("aria-label", `Ask the agent about ${options.label}`)
          .on("click", AppMessage.MentionedThemeField({ path: `${part}.${key}` })),
      options.reset === true &&
        Button(h, { kind: "quiet", label: "↺" })
          .attr("title", `${options.label} back to its default`)
          .attr("aria-label", `Reset ${options.label}`)
          .on(
            "click",
            AppMessage.ResetThemeColour({
              id: theme.id,
              part: part === "ansi" ? "ui" : part,
              key,
            }),
          ),
    )
}

const Group = (h: H, title: string, kids: ReadonlyArray<unknown>) =>
  h.div
    .key(title)
    .class("theme-editor-group flex flex-col gap-2")
    .children(
      h.span.class("text-11 font-medium tracking-label text-muted uppercase").children(title),
      ...(kids as Array<never>),
    )

const interfaceTab = (h: H, theme: ThemeDef, mention: boolean) => [
  ...uiRoleGroups.map((group) =>
    Group(
      h,
      group.title,
      group.roles.map((role: EditorRole) =>
        Swatch(h, {
          mention,
          theme,
          part: "ui",
          key: role.key,
          label: role.label,
          value: theme.ui[role.key] ?? "#000000",
          needs: role.needs,
        }),
      ),
    ),
  ),
  Group(
    h,
    "Diffs",
    diffRoles.map((role) =>
      Swatch(h, {
        mention,
        theme,
        part: "ui",
        key: role.key,
        label: role.label,
        value: theme.ui[role.key] ?? theme.ui[role.from] ?? "#000000",
        note: theme.ui[role.key] === undefined ? `= ${roleLabel(role.from)}` : undefined,
        reset: theme.ui[role.key] !== undefined,
      }),
    ),
  ),
]

const terminalTab = (h: H, theme: ThemeDef, mention: boolean) => [
  h.div
    .key("ansi")
    .class("ansi-grid grid grid-cols-2 gap-x-4 gap-y-2 @max-dialog/panel:grid-cols-1")
    .children(
      h.span.class("text-11 font-medium tracking-label text-muted uppercase").children("Normal"),
      h.span
        .class("text-11 font-medium tracking-label text-muted uppercase @max-dialog/panel:hidden")
        .children("Bright"),
      ansiPairs.flatMap((pair) => [
        Swatch(h, {
          mention,
          theme,
          part: "ansi",
          key: pair.normal,
          label: pair.label,
          value: theme.ansi[pair.normal],
        }),
        Swatch(h, {
          mention,
          theme,
          part: "ansi",
          key: pair.bright,
          label: `Bright ${pair.label.toLowerCase()}`,
          value: theme.ansi[pair.bright],
        }),
      ]),
    ),
  h.div
    .key("ansi-actions")
    .class("flex flex-wrap items-center gap-3")
    .children(
      Button(h, { label: "Copy from interface colours" }).on(
        "click",
        AppMessage.CopiedAnsiFromUi({ id: theme.id }),
      ),
    ),
  Form(
    h,
    FormRow(
      h,
      { label: "Cursor" },
      Segmented(h, {
        label: "Cursor shape",
        items: (["block", "bar", "underline"] as const).map((style) => ({
          label: style[0]!.toUpperCase() + style.slice(1),
          on: (theme.terminal?.cursorStyle ?? "block") === style,
          message: AppMessage.EditedThemeTerminal({
            id: theme.id,
            key: "cursorStyle",
            value: style,
          }),
        })),
      }),
    ),
    FormRow(
      h,
      { label: "Cursor colour" },
      TermColour(h, theme, "cursor", theme.terminal?.cursor, theme.ui.accent, "the accent"),
    ),
    FormRow(
      h,
      { label: "Selection" },
      TermColour(
        h,
        theme,
        "selection",
        theme.terminal?.selection,
        mix(theme.ui.accent, theme.ui.panelBg, 0.55),
        "the accent over the background",
      ),
    ),
    FormRow(
      h,
      { label: "Bold" },
      Switch(h, {
        on: theme.terminal?.boldIsBright === true,
        label: "Bold is bright",
        hint: "Bold text in the first 8 colours is drawn in their bright twins, as older terminals do.",
        message: AppMessage.EditedThemeTerminal({
          id: theme.id,
          key: "boldIsBright",
          value: theme.terminal?.boldIsBright === true ? "" : "true",
        }),
      }),
    ),
    FormRow(
      h,
      { label: "Minimum contrast", for: "term-contrast" },
      Range(h, {
        id: "term-contrast",
        min: 1,
        max: 7,
        step: 0.5,
        value: theme.terminal?.minimumContrast ?? 4.5,
        shown: `${(theme.terminal?.minimumContrast ?? 4.5).toFixed(1)}:1`,
        message: (value) =>
          AppMessage.EditedThemeTerminal({ id: theme.id, key: "minimumContrast", value }),
      }),
      Hint(h, "The terminal moves a colour a program pairs badly until it reads at this."),
    ),
  ),
]

/** A colour of the terminal's own (cursor, selection): set, or following the theme. */
const TermColour = (
  h: H,
  theme: ThemeDef,
  key: "cursor" | "selection",
  set: string | undefined,
  fallback: string,
  follows: string,
) =>
  h.span.class("flex flex-wrap items-center gap-2").children(
    h.input
      .attr("type", "color")
      .class(
        "h-control w-8 flex-none cursor-pointer rounded-input border border-outline bg-transparent p-0",
      )
      .attr("aria-label", key === "cursor" ? "Cursor colour" : "Selection colour")
      .value(set ?? fallback)
      .on("input", ({ value }) => AppMessage.EditedThemeTerminal({ id: theme.id, key, value })),
    h.span.class("font-mono text-12 text-muted").children(set ?? `= ${follows}`),
    set !== undefined &&
      Button(h, { kind: "quiet", label: "↺" })
        .attr("aria-label", `Reset ${key}`)
        .on("click", AppMessage.EditedThemeTerminal({ id: theme.id, key, value: "" })),
  )

/** A slider with its value beside it. */
const Range = (
  h: H,
  o: {
    readonly id: string
    readonly min: number
    readonly max: number
    readonly step: number
    readonly value: number
    readonly shown: string
    readonly message: (value: string) => AppMessage
  },
) =>
  h.span.class("flex items-center gap-3").children(
    h.input
      .id(o.id)
      .class("w-label max-w-full cursor-pointer accent-accent")
      .attr("type", "range")
      .attr("min", String(o.min))
      .attr("max", String(o.max))
      .attr("step", String(o.step))
      .attr("aria-valuetext", o.shown)
      .value(String(o.value))
      .on("input", ({ value }) => o.message(value)),
    h.span.class("font-mono text-12 text-strong tabular").children(o.shown),
  )

const shapeTab = (h: H, theme: ThemeDef) => {
  const s = theme.shape ?? {}
  const edit = (key: string) => (value: string) =>
    AppMessage.EditedThemeShape({ id: theme.id, key, value })
  const reset = (key: string, isSet: boolean) =>
    isSet &&
    Button(h, { kind: "quiet", label: "↺" })
      .attr("aria-label", `Back to throne's own ${key}`)
      .attr("title", "Back to throne's own")
      .on("click", AppMessage.EditedThemeShape({ id: theme.id, key, value: "" }))
  const choice = <K extends string>(
    key: string,
    label: string,
    items: ReadonlyArray<readonly [K, string]>,
    now: K,
  ) =>
    Segmented(h, {
      label,
      items: items.map(([id, text]) => ({
        label: text,
        on: now === id,
        message: AppMessage.EditedThemeShape({ id: theme.id, key, value: id }),
      })),
    })
  return [
    Form(
      h,
      FormRow(
        h,
        { label: "Controls' corners", for: "shape-controls" },
        Range(h, {
          id: "shape-controls",
          min: 0,
          max: 16,
          step: 1,
          value: s.controls ?? 2,
          shown: `${s.controls ?? 2}px`,
          message: edit("controls"),
        }),
        reset("controls", s.controls !== undefined),
        Hint(h, "Buttons, fields and toggles."),
      ),
      FormRow(
        h,
        { label: "Surfaces' corners", for: "shape-surfaces" },
        Range(h, {
          id: "shape-surfaces",
          min: 0,
          max: 24,
          step: 1,
          value: s.surfaces ?? 0,
          shown: `${s.surfaces ?? 0}px`,
          message: edit("surfaces"),
        }),
        reset("surfaces", s.surfaces !== undefined),
        Hint(h, "Panels, cards, asks and dialogs."),
      ),
      FormRow(
        h,
        { label: "Chips" },
        choice(
          "chips",
          "Chips",
          [
            ["square", "Square"],
            ["rounded", "Rounded"],
            ["pill", "Pill"],
          ],
          s.chips ?? "square",
        ),
        Hint(h, "Counts, badges and tags."),
      ),
      FormRow(
        h,
        { label: "Lines", for: "shape-lines" },
        Range(h, {
          id: "shape-lines",
          min: 0.5,
          max: 2,
          step: 0.25,
          value: s.lines ?? 1,
          shown: `${Math.round((s.lines ?? 1) * 100)}%`,
          message: edit("lines"),
        }),
        reset("lines", s.lines !== undefined),
        Hint(h, "How strong borders and dividers are."),
      ),
      FormRow(
        h,
        { label: "Shadows" },
        choice(
          "shadow",
          "Shadows",
          [
            ["none", "None"],
            ["soft", "Soft"],
            ["lifted", "Lifted"],
          ],
          s.shadow ?? "soft",
        ),
        Hint(h, "Soft: only menus and dialogs. Lifted: panels and cards too."),
      ),
      FormRow(
        h,
        { label: "Focus ring", for: "shape-ring" },
        Range(h, {
          id: "shape-ring",
          min: 1,
          max: 4,
          step: 1,
          value: s.focusRing ?? 2,
          shown: `${s.focusRing ?? 2}px`,
          message: edit("focusRing"),
        }),
        reset("focusRing", s.focusRing !== undefined),
      ),
      FormRow(
        h,
        { label: "Density" },
        choice(
          "density",
          "Density",
          [
            ["compact", "Compact"],
            ["regular", "Regular"],
            ["roomy", "Roomy"],
          ],
          s.density ?? "regular",
        ),
        Hint(h, "The height of controls and rows."),
      ),
    ),
    ShapeSample(h, theme),
  ]
}

/** Throne's own controls drawn in the theme's shape. */
const ShapeSample = (h: H, theme: ThemeDef) =>
  h.div
    .key("shape-sample")
    .class(
      "shape-sample flex flex-col gap-3 rounded-surface border border-line bg-plate p-3 text-ink shadow-lift",
    )
    .style(themeVars(theme))
    .children(
      h.div
        .class("flex flex-wrap items-center gap-2")
        .children(
          Button(h, { kind: "primary", label: "Primary" }),
          Button(h, { label: "Secondary" }),
          h.input
            .class(fieldClass("max-w-field flex-1"))
            .attr("placeholder", "A field")
            .attr("tabindex", "-1"),
        ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        Segmented(h, {
          label: "Sample",
          items: [
            { label: "One", on: true },
            { label: "Two", on: false },
          ],
        }),
        Badge(h, "3"),
        Badge(h, "2", "accent"),
        Tag(h, "Permission", { tone: "accent" }),
      ),
      h.div
        .class(
          "card flex flex-col gap-1 rounded-surface border border-faint bg-plate-deep p-3 shadow-lift",
        )
        .children(
          h.span.class("text-13 font-medium text-strong").children("A card"),
          h.span.class("text-12 text-muted").children("Panels, asks and dialogs take this corner."),
        ),
    )

const claudeTab = (h: H, theme: ThemeDef, mention: boolean) => {
  const fromTheme = theme.claude?.colors !== "ansi"
  const shown = claudeSampleColours(theme)
  const overrides = theme.claude?.overrides ?? {}
  return [
    h.div
      .key("claude-mode")
      .class("flex flex-col gap-2")
      .children(
        Segmented(h, {
          label: "Claude Code's colours",
          items: [
            {
              label: "From this theme",
              on: fromTheme,
              message: AppMessage.PickedClaudeColours({ id: theme.id, colors: "theme" }),
            },
            {
              label: "Terminal colours only",
              on: !fromTheme,
              message: AppMessage.PickedClaudeColours({ id: theme.id, colors: "ansi" }),
            },
          ],
        }),
        Hint(
          h,
          fromTheme
            ? "Each of Claude Code's colours comes from one of this theme's roles. Pick one to set it by hand; ↺ gives it back to its role."
            : "Claude Code paints with the terminal's 16 colours alone, and throne's prompt border.",
        ),
      ),
    fromTheme &&
      h.div
        .key("claude-keys")
        .class("claude-keys grid grid-cols-2 gap-x-4 gap-y-2 @max-dialog/panel:grid-cols-1")
        .children(
          claudeColourKeys.map((key) =>
            Swatch(h, {
              mention,
              theme,
              part: "claude",
              key,
              label: claudeLabels[key],
              value: shown[key],
              note:
                overrides[key] === undefined
                  ? `← ${roleLabel(claudeColourRoles[key].role)}`
                  : "set by hand",
              reset: overrides[key] !== undefined,
            }),
          ),
        ),
  ]
}

const fontRows: ReadonlyArray<{
  readonly key: "sans" | "mono" | "label" | "display"
  readonly label: string
}> = [
  { key: "sans", label: "Interface" },
  { key: "mono", label: "Code" },
  { key: "label", label: "Labels" },
  { key: "display", label: "Titles" },
]

const terminalRows: ReadonlyArray<{
  readonly key: string
  readonly label: string
  readonly hint: string
}> = [
  { key: "size", label: "Size", hint: "px, 10 to 24" },
  { key: "weight", label: "Weight", hint: "100 to 900" },
  { key: "boldWeight", label: "Bold weight", hint: "100 to 900" },
  { key: "lineHeight", label: "Line height", hint: "× size, 1 to 2" },
  { key: "letterSpacing", label: "Letter spacing", hint: "px, -2 to 4" },
]

const typeTab = (h: H, theme: ThemeDef) => [
  Form(
    h,
    ...fontRows.map((row) =>
      FormRow(
        h,
        { label: row.label, for: `font-${row.key}` },
        h.input
          .id(`font-${row.key}`)
          .class(fieldClass("max-w-field font-mono text-12"))
          .attr("placeholder", throneThemeFonts[row.key])
          .value(theme.fonts[row.key] === throneThemeFonts[row.key] ? "" : theme.fonts[row.key])
          .on("change", ({ value }) =>
            AppMessage.EditedThemeFont({ id: theme.id, key: row.key, value }),
          ),
      ),
    ),
    FormRow(
      h,
      { label: "Terminal font", for: "term-font" },
      h.input
        .id("term-font")
        .class(fieldClass("max-w-field font-mono text-12"))
        .attr("placeholder", "JetBrainsMono Nerd Font, then the code face")
        .value(theme.terminal?.font ?? "")
        .on("change", ({ value }) =>
          AppMessage.EditedThemeTerminal({ id: theme.id, key: "font", value }),
        ),
    ),
    ...terminalRows.map((row) =>
      FormRow(
        h,
        { label: `Terminal ${row.label.toLowerCase()}`, for: `term-${row.key}` },
        h.input
          .id(`term-${row.key}`)
          .class(fieldClass("w-label font-mono text-12"))
          .attr("inputmode", "decimal")
          .attr("placeholder", row.hint)
          .value(String((theme.terminal as Record<string, unknown> | undefined)?.[row.key] ?? ""))
          .on("change", ({ value }) =>
            AppMessage.EditedThemeTerminal({ id: theme.id, key: row.key, value }),
          ),
      ),
    ),
    FormRow(
      h,
      { label: "Grain" },
      Segmented(h, {
        label: "Grain",
        items: textures.map((texture) => ({
          label: texture.label,
          on: theme.texture === texture.id,
          message: AppMessage.PickedThemeTexture({ id: theme.id, texture: texture.id }),
        })),
      }),
      Hint(h, "The theme's default; each person can change it on the theme's card."),
    ),
    FormRow(
      h,
      { label: "Backdrops", for: "theme-wallpapers" },
      h.select
        .id("theme-wallpapers")
        .class(fieldClass("max-w-field"))
        .on("change", ({ value }) =>
          AppMessage.PickedThemeWallpapers({
            id: theme.id,
            from: value as "none" | "execution-associates" | "ocai",
          }),
        )
        .children(
          [
            { id: "none", label: "None" },
            { id: "execution-associates", label: "Execution Associates' pictures" },
            { id: "ocai", label: "Orange County AI's pictures" },
          ].map((one) =>
            h.option
              .key(one.id)
              .attr("value", one.id)
              .selected((theme.wallpapersFrom ?? "none") === one.id)
              .children(one.label),
          ),
        ),
    ),
  ),
]

/**
 * Settings › Appearance's theme editor: every colour of a theme of the
 * person's own, its type and Claude Code's colours, with the app, a terminal
 * and Claude Code drawn beside it in what it makes. Each change shows at once
 * and is kept as the appearance is; Revert puts back the theme as it opened.
 */
export const ThemeEditor = (h: H, model: AppModel, theme: ThemeDef) => {
  const own = !theme.builtIn
  const tab = own ? model.themeEditorTab : "general"
  const problems = contrastProblems(theme)
  const changed =
    model.themeOriginal !== null &&
    model.themeOriginal.id === theme.id &&
    exportTheme(model.themeOriginal) !== exportTheme(theme)
  const inUse = model.appearance[theme.scheme] === theme.id
  const agent = own ? themeAgentOf(model) : undefined
  const starting = own && agent === undefined && model.themeAgents[theme.id] === "starting"
  const beside = agent !== undefined || starting
  // With the agent, its chat takes the fields' place: preview and chat side by side.
  const withAgent = beside && model.themeEditorMode === "agent"
  // Too narrow for two columns: the preview and the agent take turns.
  const sideSwitch = h.div.class("@dialog/panel:hidden").children(
    Segmented(h, {
      label: "Preview or agent",
      items: (["preview", "agent"] as const).map((side) => ({
        label: side === "preview" ? "Preview" : "✦ Agent",
        on: model.themePreview.side === side,
        message: AppMessage.ChangedThemePreview({ side }),
      })),
    }),
  )
  const agentColumn = h.aside
    .class(
      "theme-agent min-w-0 flex-col gap-2",
      model.themePreview.side === "preview" ? "hidden @dialog/panel:flex" : "flex",
    )
    .attr("aria-label", "Theme agent")
    .children(
      sideSwitch,
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span
          .class("text-11 font-medium tracking-label text-muted uppercase")
          .children("Theme agent"),
        agent !== undefined &&
          h.span
            .class(
              "font-mono text-11",
              agent.status?.state === "working" ? "text-working" : "text-muted",
            )
            .children(`${agent.address} · ${agent.status?.state ?? "starting"}`),
        agent !== undefined &&
          h.a
            .class("ml-auto text-12 text-muted underline hover:text-accent")
            .attr("href", `/agent/${idOf(agent)}`)
            .children("Open its page"),
      ),
      agent === undefined
        ? h.p.class("text-13 text-muted").children("Starting an agent…")
        : h.div
            .class(
              "theme-agent-chat flex min-h-0 flex-col overflow-hidden rounded-surface border border-line",
            )
            // The chat scrolls inside a fixed height beside the preview.
            .style({ height: "75vh" })
            .children(ChatView(h, model, agent, agent.title)),
      Hint(
        h,
        "It edits the theme's file; each change shows in the preview and in History, where you can undo it. By hand puts the fields back.",
      ),
    )
  return Panel(
    h,
    {
      title: own ? `Edit ${theme.name}` : theme.name,
      hook: "theme-editor",
      actions: [
        own &&
          !beside &&
          Button(h, { kind: "primary", label: "✦ Design with an agent", hook: "theme-agent-start" })
            .attr(
              "title",
              "Start a Claude Code agent that edits this theme with you; its changes show here as it makes them",
            )
            .on("click", AppMessage.StartedThemeAgent({ id: theme.id })),
        beside &&
          Segmented(h, {
            label: "How you edit",
            hook: "theme-editor-mode",
            items: [
              {
                label: "By hand",
                on: !withAgent,
                message: AppMessage.PickedThemeEditorMode({ mode: "hand" }),
              },
              {
                label: "✦ With the agent",
                on: withAgent,
                message: AppMessage.PickedThemeEditorMode({ mode: "agent" }),
              },
            ],
          }),
        Button(h, { kind: "link", label: "Back to themes" }).on(
          "click",
          AppMessage.ClosedThemeEditor(),
        ),
      ],
    },
    own
      ? h.div.class("theme-editor-head flex flex-col gap-3").children(
          h.div.class("flex flex-wrap items-center gap-3").children(
            h.label
              .class("field-label text-12 text-muted")
              .attr("for", "theme-name")
              .children("Name"),
            h.input
              .id("theme-name")
              .class(fieldClass("max-w-field flex-1"))
              .value(theme.name)
              .on("input", ({ value }) => AppMessage.RenamedTheme({ id: theme.id, name: value })),
            Segmented(h, {
              label: "Scheme",
              items: (["dark", "light"] as const).map((scheme) => ({
                label: scheme === "dark" ? "Dark" : "Light",
                on: theme.scheme === scheme,
                message: AppMessage.ChangedThemeScheme({ id: theme.id, scheme }),
              })),
            }),
          ),
          !withAgent &&
            h.div.class("flex flex-wrap items-center gap-3").children(
              h.span.class("text-12 text-muted").children("Start over from an accent"),
              h.input
                .attr("type", "color")
                .class(
                  "h-control w-8 flex-none cursor-pointer rounded-input border border-outline bg-transparent p-0",
                )
                .attr("aria-label", "Accent to build a palette from")
                .value(theme.ui.accent)
                .on("change", ({ value }) =>
                  AppMessage.GeneratedPalette({ id: theme.id, accent: value }),
                ),
              Button(h, { label: "Generate palette" })
                .attr(
                  "title",
                  "Every colour made again from the scheme and this accent; Revert undoes it",
                )
                .on(
                  "click",
                  AppMessage.GeneratedPalette({ id: theme.id, accent: theme.ui.accent }),
                ),
              h.span
                .class("text-12 text-muted")
                .children(`Id ${theme.id} · ${theme.file ?? `${theme.id}.json`}`),
            ),
          !withAgent &&
            Segmented(h, {
              label: "Theme editor",
              hook: "theme-editor-tabs",
              items: tabs.map((one) => ({
                label: one.label,
                on: tab === one.id,
                message: AppMessage.PickedEditorTab({ tab: one.id }),
              })),
            }),
        )
      : h.div
          .class("theme-builtin flex flex-wrap items-center gap-3 text-13 text-muted")
          .children(
            "One of throne's own themes: its colours stay as they are. Its backdrop and texture here are yours.",
            Button(h, { label: "Duplicate and edit" }).on(
              "click",
              AppMessage.DuplicatedTheme({ id: theme.id }),
            ),
          ),
    h.div
      .class("theme-editor-body grid grid-cols-2 items-start gap-4 @max-dialog/panel:grid-cols-1")
      .children(
        withAgent
          ? agentColumn
          : h.div
              // Its own container: the fields' rows fold to the column's width, not the editor's.
              .class("theme-editor-fields @container/panel flex min-w-0 flex-col gap-4")
              .children(
                ...(tab === "general"
                  ? generalTab(h, model, theme)
                  : tab === "interface"
                    ? interfaceTab(h, theme, agent !== undefined)
                    : tab === "shape"
                      ? shapeTab(h, theme)
                      : tab === "terminal"
                        ? terminalTab(h, theme, agent !== undefined)
                        : tab === "claude"
                          ? claudeTab(h, theme, agent !== undefined)
                          : typeTab(h, theme)),
              ),
        h.div
          .class(
            "theme-editor-preview sticky top-0 min-w-0 flex-col gap-2 @max-dialog/panel:static",
            withAgent ? "order-first" : "@max-dialog/panel:order-first",
            withAgent && model.themePreview.side === "agent" ? "hidden @dialog/panel:flex" : "flex",
          )
          .attr("aria-label", "Preview")
          .children(withAgent && sideSwitch, ThemePreview(h, model, theme)),
      ),
    problems.length > 0 &&
      h.ul
        .class("theme-editor-problems flex flex-col gap-1 text-13")
        .attr("role", "status")
        .children(
          problems.map((problem) =>
            h.li
              .key(problem.key)
              .class("flex flex-wrap items-center gap-2 text-bad")
              .children(
                `⚠ ${problem.label} is ${problem.value.toFixed(1)}:1 on the background; it needs ${problem.needs}:1.`,
                Button(h, { kind: "link", label: "Fix it" }).on(
                  "click",
                  AppMessage.FixedThemeContrast({ id: theme.id, key: problem.key }),
                ),
              ),
          ),
        ),
    model.themeHistory.length > 1 &&
      h.div.class("theme-history flex flex-col gap-2 border-t border-line pt-3").children(
        h.span.class("text-11 font-medium tracking-label text-muted uppercase").children("History"),
        h.ol
          .class("flex flex-wrap items-center gap-1")
          .attr("aria-label", "History: pick a step to go back to it")
          .children(
            model.themeHistory.map((step, index) => {
              const current = index === model.themeHistory.length - 1
              return h.li.key(`${index}-${step.at}`).children(
                h.button
                  .class(
                    "history-step inline-flex h-control items-center gap-1 rounded-chip border px-2 text-12 whitespace-nowrap cursor-pointer",
                    current
                      ? "border-accent text-strong"
                      : "border-faint text-muted hover:border-outline hover:text-strong",
                  )
                  .attr("type", "button")
                  .attr("aria-current", current ? "step" : undefined)
                  .attr(
                    "title",
                    current
                      ? "Where the theme is now"
                      : `Go back to this step: ${new Date(step.at).toLocaleTimeString()}`,
                  )
                  .disabled(current)
                  .on("click", AppMessage.RevertedThemeTo({ index }))
                  .children(
                    h.span
                      .class(step.who === "you" ? "text-muted" : "text-accent")
                      .children(step.who === "you" ? "you" : "✦ outside"),
                    step.label,
                  ),
              )
            }),
          ),
      ),
    h.div
      .class("theme-editor-actions flex flex-wrap items-center gap-2 border-t border-line pt-3")
      .children(
        Button(h, { kind: "primary", label: "Done" }).on("click", AppMessage.ClosedThemeEditor()),
        own &&
          Button(h, { label: "Revert" })
            .attr("title", "Put the theme back as it was when the editor opened")
            .disabled(!changed)
            .on("click", AppMessage.RevertedTheme({ id: theme.id })),
        Button(h, { label: inUse ? `In use for ${theme.scheme}` : `Use for ${theme.scheme}` })
          .disabled(inUse)
          .on("click", AppMessage.SelectedThemeCard({ id: theme.id })),
        Button(h, { kind: "link", label: "Copy JSON" }).on(
          "click",
          AppMessage.CopiedTheme({ what: "theme", id: theme.id }),
        ),
        own &&
          Button(h, { kind: "link", label: "Delete theme" }).on(
            "click",
            AppMessage.DeletedTheme({ id: theme.id }),
          ),
        own && h.span.class("text-12 text-muted").children("Changes are kept as you make them."),
      ),
  )
}
