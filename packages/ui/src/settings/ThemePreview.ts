// The theme editor's preview: throne's own screens, made of its own parts
// (cards, buttons, badges, fields, the chat's blocks, the diff table), painted
// by the theme being edited, on a desktop or a phone, alone or beside the theme
// as it opened. The real views (the rail, Now) hold the page's focus refs, so
// the preview builds its screens from their parts instead. A layer over the
// screens keeps them inert and turns a click into a pick: the colour under the
// pointer, found among the theme's roles, opens in the editor.
import type { Html } from "@effect/ui/html"
import { DiffTable } from "../agent/Chat.ts"
import { claudeSampleColours, legibleMuted, themeVars, type ThemeDef } from "../domain/themes.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { Badge, Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import { cardClass, CardDetail, CardTitle } from "../ui/Card.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Switch } from "../ui/Switch.ts"

type H = Html.H<AppMessage>

export const previewScreens = [
  { id: "home", label: "Home" },
  { id: "chat", label: "Agent chat" },
  { id: "settings", label: "Settings" },
  { id: "terminal", label: "Terminal" },
  { id: "claude", label: "Claude Code" },
] as const
export type PreviewScreen = (typeof previewScreens)[number]["id"]

const label = (h: H, text: string) =>
  h.span.class("text-11 font-medium tracking-label text-muted uppercase").children(text)

/** A rail row: its mark, its name, its badge. */
const railRow = (h: H, mark: string, name: string, meta: string, on = false) =>
  h.div
    .key(name)
    .class(
      "flex min-w-0 items-center gap-2 px-2 py-1 text-13",
      on ? "bg-here text-strong" : "text-ink",
    )
    .children(
      // As the rail's marks: soft at a quarter of the theme's corners.
      h.span
        .class("block size-2 flex-none", mark)
        .style({ borderRadius: "min(calc(var(--r-control, 0px) / 4), 2px)" }),
      h.span.class("truncate-1 min-w-0 flex-1").children(name),
      h.span.class("font-mono text-11 text-muted").children(meta),
    )

const Home = (h: H, phone: boolean) =>
  h.div.class("grid min-h-0", phone ? "grid-cols-1" : "grid-cols-3").children(
    !phone &&
      h.div
        .class("flex flex-col gap-2 border-r border-line bg-surface-deep py-3")
        .children(
          h.div
            .class("flex items-center gap-2 px-2")
            .children(
              h.span
                .class("font-display text-16 font-bold tracking-label text-strong uppercase")
                .children("Throne"),
              Badge(h, "2", "accent"),
            ),
          h.div.class("px-2").children(label(h, "Pinned")),
          railRow(h, "bg-accent", "jessica", "ask", true),
          h.div.class("px-2").children(label(h, "Agents")),
          railRow(h, "bg-working", "fix-login", "4m"),
          railRow(h, "bg-good", "theme-editor", "1m"),
          railRow(h, "rounded-none border border-faint", "deploy", "1d"),
          h.div.class("px-2").children(label(h, "Bots")),
          railRow(h, "bg-bad", "olivia", "down"),
        ),
    h.div.class("flex min-w-0 flex-col gap-3 p-3", phone ? "" : "col-span-2").children(
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span.class("font-display text-18 font-bold text-strong").children("Two things need you."),
        Segmented(h, {
          label: "Inbox",
          items: [
            { label: "Asks", on: true, count: 2 },
            { label: "Done", on: false },
          ],
        }),
      ),
      h.article
        .class(cardClass(true))
        .children(
          h.header
            .class("flex min-w-0 items-center gap-2")
            .children(
              Tag(h, "Permission", { tone: "accent" }),
              h.span.class("truncate-1 min-w-0 flex-1 text-13 text-ink").children("fix-login"),
              h.span.class("font-mono text-11 text-muted").children("2m"),
            ),
          CardTitle(h, "Run bun test in the sandbox?"),
          CardDetail(h, "It touches packages/server only. Nothing leaves the machine."),
          h.div
            .class("flex flex-wrap gap-2")
            .children(
              Button(h, { kind: "primary", label: "Allow" }),
              Button(h, { label: "Allow always" }),
              Button(h, { kind: "quiet", label: "Deny" }),
            ),
        ),
      h.article
        .class(cardClass(false))
        .children(
          h.header
            .class("flex min-w-0 items-center gap-2")
            .children(
              Tag(h, "Question"),
              h.span.class("truncate-1 min-w-0 flex-1 text-13 text-ink").children("jessica"),
              h.span.class("font-mono text-11 text-muted").children("12m"),
            ),
          CardTitle(h, "Move the board meeting to Thursday?"),
          h.div
            .class("flex flex-wrap gap-2")
            .children(Button(h, { label: "Thursday 10am" }), Button(h, { label: "Keep Tuesday" })),
        ),
      h.p
        .class("text-12 text-muted")
        .children(
          h.span.class("text-good").children("● 3 running"),
          " · ",
          h.span.class("text-warn").children("1 waiting"),
          " · ",
          h.span.class("text-bad").children("1 failed"),
          " · ",
          h.a.class("text-accent underline").children("open Done"),
        ),
    ),
  )

const diff = [
  "@@ -12,6 +12,8 @@ export const themeVars",
  '   "--ink": u.panelBg,',
  '-  "--panel": u.surface1,',
  '+  "--panel": u.surface0,',
  '+  "--lift": shadowOf(theme),',
  '   "--stage": u.panelBg,',
].join("\n")

const Chat = (h: H) =>
  h.div
    .class("flex min-w-0 flex-col gap-3 p-3")
    .children(
      h.div
        .class("chat-user flex flex-col gap-1 rounded-surface bg-here px-4 py-3")
        .children(
          h.span.class("text-11 font-medium tracking-wide text-muted uppercase").children("You"),
          h.p
            .class("font-medium text-strong")
            .children("Make the panels a little lighter and add a lift under them."),
        ),
      h.p
        .class("text-14 text-ink")
        .children(
          "Done. I raised ",
          h.code
            .class("rounded-chip border border-line bg-fill px-1 font-mono text-12")
            .children("surface0"),
          " one step and turned on ",
          h.strong.class("text-strong").children("lifted"),
          " shadows. ",
          h.a.class("text-accent underline").children("The diff"),
          " is below.",
        ),
      h.div
        .class("flex items-center gap-2 font-mono text-12 text-muted")
        .children(
          h.span.class("text-good").children("✓"),
          "Edit domain/themes.ts",
          h.span.class("text-diff-add").children("+2"),
          h.span.class("text-diff-del").children("-1"),
        ),
      h.div
        .class("overflow-x-auto rounded-surface border border-line")
        .children(DiffTable(h, diff, "−")),
      h.div
        .class("flex items-end gap-2")
        .children(
          h.textarea
            .class(areaClass("min-w-0 flex-1 text-13"))
            .attr("rows", "2")
            .attr("tabindex", "-1")
            .attr("placeholder", "Reply to fix-login…"),
          Button(h, { kind: "primary", label: "Send" }),
        ),
    )

const Settings = (h: H) =>
  h.div.class("flex min-w-0 flex-col gap-3 p-3").children(
    h.section
      .class("@container/panel min-w-0 rounded-surface border border-line bg-plate shadow-lift")
      .children(
        h.header
          .class("flex items-center gap-3 border-b border-line px-3 py-2")
          .children(
            h.h2.class("text-13 font-medium text-strong").children("Notifications"),
            h.span.class("text-12 text-muted").children("What reaches your phone."),
            h.span.class("ml-auto").children(Badge(h, "3")),
          ),
        h.div.class("flex flex-col gap-3 p-3").children(
          FormRow(
            h,
            { label: "Device" },
            h.input
              .class(fieldClass("max-w-field"))
              .attr("tabindex", "-1")
              .value("Stephan's iPhone"),
          ),
          FormRow(
            h,
            { label: "Quiet hours" },
            Segmented(h, {
              label: "Quiet hours",
              items: [
                { label: "Off", on: false },
                { label: "Nights", on: true },
                { label: "Always", on: false },
              ],
            }),
          ),
          FormRow(
            h,
            { label: "Asks" },
            Switch(h, {
              on: true,
              label: "Push every ask",
              hint: "Only what is in the Inbox.",
              message: AppMessage.ClosedThemeEditor(),
            }),
          ),
          FormRow(
            h,
            { label: "Kinds" },
            h.span
              .class("flex flex-wrap gap-1")
              .children(
                Tag(h, "Permission", { tone: "accent" }),
                Tag(h, "Question"),
                Tag(h, "Done"),
              ),
            Hint(h, "Muted text under a row reads at 4.5:1 or more."),
          ),
          h.div
            .class("flex flex-wrap gap-2")
            .children(
              Button(h, { kind: "primary", label: "Save" }),
              Button(h, { label: "Send a test" }),
              Button(h, { kind: "danger", label: "Remove device" }),
            ),
        ),
      ),
  )

/** Text in one colour, on the terminal's ground. */
const ink = (h: H, colour: string, text: string, bold = false) =>
  h.span.style({ color: colour, fontWeight: bold ? "700" : undefined }).children(text)

const row = (h: H, key: string, ...kids: ReadonlyArray<unknown>) =>
  h.div
    .key(key)
    .class("whitespace-pre")
    .children(...(kids as Array<never>))

const Terminal = (h: H, theme: ThemeDef) => {
  const a = theme.ansi
  const u = theme.ui
  const t = theme.terminal
  const cursor = t?.cursor ?? u.accent
  const caret =
    t?.cursorStyle === "bar"
      ? h.span.class("inline-block h-3 align-middle").style({ width: "2px", background: cursor })
      : t?.cursorStyle === "underline"
        ? h.span.class("inline-block w-2 align-bottom").style({ height: "2px", background: cursor })
        : h.span.class("inline-block w-2 h-3 align-middle").style({ background: cursor })
  return h.div
    .class("flex flex-col gap-1 overflow-hidden p-3 text-12")
    .style({
      background: u.panelBg,
      color: u.text,
      fontFamily: t?.font ?? theme.fonts.mono,
      lineHeight: String(t?.lineHeight ?? 1.4),
    })
    .children(
      row(h, "1", ink(h, a.green, "~/throne", true), ink(h, a.blue, " (main)"), " $ ls --color"),
      row(
        h,
        "2",
        ink(h, a.blue, "packages/  ", true),
        ink(h, a.cyan, "scripts/  "),
        ink(h, a.green, "deploy.sh*  ", true),
        "README.md  ",
        ink(h, a.magenta, "logo.png"),
      ),
      row(h, "3", ink(h, a.green, "~/throne", true), " $ bun test"),
      row(
        h,
        "4",
        ink(h, a.green, "✓"),
        " themes > a palette reads ",
        ink(h, a.brightBlack, "[2ms]"),
      ),
      row(h, "5", ink(h, a.red, "✗"), " claude > maps roles ", ink(h, a.brightBlack, "[1ms]")),
      row(h, "6", ink(h, a.yellow, "  expected "), ink(h, a.brightYellow, '"#febe75"', true)),
      row(h, "7", ink(h, a.brightBlack, "  ~/throne/packages/ui/src/domain/themes.test.ts:42")),
      row(
        h,
        "8",
        ink(h, a.brightGreen, " 437 pass ", true),
        ink(h, a.brightRed, " 1 fail ", true),
        ink(h, a.white, " 2874 expect() calls"),
      ),
      row(
        h,
        "9",
        ink(h, a.green, "~/throne", true),
        " $ ",
        h.span
          .style({ background: t?.selection ?? undefined })
          .class(t?.selection ? "" : "bg-accent/40")
          .children("git push"),
        " ",
        caret,
      ),
      h.div
        .key("chips")
        .class("mt-2 grid grid-cols-8 gap-1")
        .children(
          (
            [
              "black",
              "red",
              "green",
              "yellow",
              "blue",
              "magenta",
              "cyan",
              "white",
              "brightBlack",
              "brightRed",
              "brightGreen",
              "brightYellow",
              "brightBlue",
              "brightMagenta",
              "brightCyan",
              "brightWhite",
            ] as const
          ).map((key) =>
            h.span
              .key(key)
              .class("block h-3 rounded-control border border-line")
              .attr("title", key)
              .style({ background: a[key] }),
          ),
        ),
    )
}

const ClaudeCode = (h: H, theme: ThemeDef) => {
  const c = claudeSampleColours(theme)
  return h.div
    .class("flex flex-col gap-1 overflow-hidden p-3 text-12")
    .style({
      background: theme.ui.panelBg,
      color: c.text,
      fontFamily: theme.terminal?.font ?? theme.fonts.mono,
      lineHeight: "1.5",
    })
    .children(
      row(h, "0", ink(h, c.claude, "✻ ", true), ink(h, c.text, "Welcome to Claude Code", true)),
      row(h, "1", ink(h, c.subtle, "  /help for help · cwd: ~/throne")),
      row(h, "2", ink(h, c.text, "> "), "make the panels lighter"),
      row(h, "3", ink(h, c.success, "● "), "Read(packages/ui/src/app.css)"),
      row(h, "4", ink(h, c.subtle, "  ⎿  Read 1214 lines")),
      row(
        h,
        "5",
        ink(h, c.success, "● "),
        "Update(themes.ts) ",
        ink(h, c.success, "+2"),
        " ",
        ink(h, c.error, "-1"),
      ),
      h.div
        .key("diff")
        .class("my-1 flex flex-col")
        .children(
          h.div.style({ color: c.error }).children('  12 -  "--panel": u.surface1,'),
          h.div.style({ color: c.success }).children('  12 +  "--panel": u.surface0,'),
        ),
      h.div
        .key("ask")
        .class("my-1 flex flex-col gap-1 rounded-surface border px-2 py-1")
        .style({ borderColor: c.permission })
        .children(
          h.span.style({ color: c.permission, fontWeight: "700" }).children("Bash command"),
          h.span.children("  bun test packages/ui"),
          h.span.children("Do you want to proceed?"),
          h.span.style({ color: c.permission }).children("❯ 1. Yes"),
          h.span.style({ color: c.subtle }).children("  2. Yes, and don't ask again"),
          h.span.style({ color: c.subtle }).children("  3. No, and tell Claude what to do"),
        ),
      row(
        h,
        "6",
        ink(h, c.warning, "⚠ "),
        ink(h, c.subtle, "Context left until auto-compact: 12%"),
      ),
      row(
        h,
        "7",
        ink(h, c.claude, "✻ "),
        ink(h, c.thinking, "Thinking… "),
        ink(h, c.subtle, "(4s · esc to interrupt)"),
      ),
      h.div
        .key("prompt")
        .class("my-1 truncate-1 rounded-input border px-2 py-1")
        .style({ borderColor: c.promptBorder })
        .children("> ", ink(h, c.inactive, 'Try "fix the theme"')),
      row(
        h,
        "8",
        ink(h, c.autoAccept, "⏵⏵ accept edits on"),
        ink(h, c.subtle, " · "),
        ink(h, c.planMode, "⏸ plan mode"),
        ink(h, c.subtle, " · "),
        ink(h, c.bashBorder, "! bash"),
        ink(h, c.subtle, " · "),
        ink(h, c.suggestion, "/theme"),
      ),
    )
}

/** One screen in one theme, at a device's width, under the pick layer. */
const Screen = (h: H, theme: ThemeDef, screen: PreviewScreen, phone: boolean, caption?: string) =>
  h.figure
    .key(`${caption ?? "this"}-${screen}`)
    .class("flex min-w-0 flex-col gap-1", phone && "mx-auto w-full")
    .style(phone ? { maxWidth: "390px" } : {})
    .children(
      caption !== undefined && h.figcaption.class("text-11 text-muted").children(caption),
      h.div
        .class("theme-preview-frame relative overflow-hidden rounded-surface border border-line")
        .children(
          h.div
            .class("app theme-preview-screen @container/panel min-w-0 text-14")
            .attr("aria-hidden", "true")
            .style({ ...themeVars(theme), "--muted": legibleMuted(theme) } as Record<
              string,
              string
            >)
            .children(
              screen === "home"
                ? Home(h, phone)
                : screen === "chat"
                  ? Chat(h)
                  : screen === "settings"
                    ? Settings(h)
                    : screen === "terminal"
                      ? Terminal(h, theme)
                      : ClaudeCode(h, theme),
            ),
          // Inert screens: a click picks the colour under it instead of acting.
          h.div
            .class("theme-preview-pick absolute inset-0 cursor-crosshair")
            .attr("title", "Click a colour to edit it")
            .on("click", ({ x, y }) => AppMessage.PickedInPreview({ x, y, id: theme.id })),
        ),
    )

/** The preview column: which screen, on what device, alone or before and after. */
export const ThemePreview = (h: H, model: AppModel, theme: ThemeDef) => {
  const p = model.themePreview
  const phone = p.device === "phone"
  const before =
    p.compare && model.themeOriginal !== null && model.themeOriginal.id === theme.id
      ? model.themeOriginal
      : undefined
  return h.div.class("theme-preview flex min-w-0 flex-col gap-2").children(
    h.div.class("flex flex-wrap items-center gap-2").children(
      label(h, "Preview"),
      Segmented(h, {
        label: "Preview screen",
        hook: "preview-screens",
        items: previewScreens.map((one) => ({
          label: one.label,
          on: p.screen === one.id,
          message: AppMessage.ChangedThemePreview({ screen: one.id }),
        })),
      }),
    ),
    h.div.class("flex flex-wrap items-center gap-2").children(
      Segmented(h, {
        label: "Device",
        items: [
          {
            label: "Desktop",
            on: !phone,
            message: AppMessage.ChangedThemePreview({ device: "desktop" }),
          },
          {
            label: "Phone",
            on: phone,
            message: AppMessage.ChangedThemePreview({ device: "phone" }),
          },
        ],
      }),
      Segmented(h, {
        label: "Compare",
        items: [
          {
            label: "This theme",
            on: !p.compare,
            message: AppMessage.ChangedThemePreview({ compare: false }),
          },
          {
            label: "Before | After",
            on: p.compare,
            message: AppMessage.ChangedThemePreview({ compare: true }),
          },
        ],
      }),
      h.span.class("text-12 text-muted").children("⌖ Click any colour to edit it."),
    ),
    before
      ? h.div
          .class("grid grid-cols-2 gap-2")
          .children(
            Screen(h, before, p.screen, phone, "Before"),
            Screen(h, theme, p.screen, phone, "After"),
          )
      : Screen(h, theme, p.screen, phone),
  )
}
