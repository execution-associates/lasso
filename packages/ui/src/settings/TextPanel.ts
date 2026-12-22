// Settings › Appearance › Chat text and Terminal text.
// Each change is kept with the appearance on the server, at once; Reset goes
// back to the defaults (domain/text.ts), set heavier than the faces' regular.
import type { Html } from "@effect/ui/html"
import { chatSpec, chatTextOf, fontLabels, terminalSpec, terminalTextOf } from "../domain/text.ts"
import { AppMessage } from "../messages.ts"
import { activeTheme, type AppModel } from "../model.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Setting, SettingControl } from "./Setting.ts"

type Part = "chat" | "terminal"

const shown = (value: number, unit: string) =>
  `${Number.isInteger(value) ? value : value.toFixed(unit === "em" ? 3 : 2)}${unit}`

const labels: Readonly<Record<string, string>> = {
  size: "Size",
  weight: "Weight",
  boldWeight: "Bold weight",
  lineHeight: "Line height",
  letterSpacing: "Letter spacing",
  width: "Line length",
}

const slider = (
  h: Html.H<AppMessage>,
  part: Part,
  key: string,
  value: number,
  spec: {
    readonly min: number
    readonly max: number
    readonly step: number
    readonly unit: string
  },
) => {
  const id = `text-${part}-${key}`
  return FormRow(
    h,
    { label: labels[key] ?? key, for: id, hook: `text-row text-${key}` },
    h.input
      .id(id)
      .class("w-label max-w-full cursor-pointer accent-accent")
      .attr("type", "range")
      .attr("min", String(spec.min))
      .attr("max", String(spec.max))
      .attr("step", String(spec.step))
      .attr("aria-valuetext", shown(value, spec.unit))
      .value(String(value))
      .on("input", ({ value: next }) => AppMessage.ChangedText({ part, key, value: Number(next) })),
    h.span.class("font-mono text-12 text-strong tabular").children(shown(value, spec.unit)),
  )
}

const fontRow = (
  h: Html.H<AppMessage>,
  part: Part,
  current: string,
  fonts: ReadonlyArray<string>,
) => {
  const id = `text-${part}-font`
  return FormRow(
    h,
    { label: "Font", for: id, hook: "text-row text-font" },
    h.select
      .id(id)
      .class(fieldClass("max-w-field"))
      .on("change", ({ value }) => AppMessage.ChangedText({ part, key: "font", value }))
      .children(
        fonts.map((font) =>
          h.option
            .key(font)
            .attr("value", font)
            .attr("selected", font === current ? "" : undefined)
            .children(fontLabels[font] ?? font),
        ),
      ),
  )
}

/** The chat's text, the terminal's, and what sends a message: three rows of Appearance. */
export const TextRows = (h: Html.H<AppMessage>, model: AppModel, open: string | null) => {
  const theme = activeTheme(model)
  const text = model.appearance.text
  const chat = chatTextOf(text, theme.fonts.sans)
  const terminal = terminalTextOf(text, theme.fonts.mono, theme.terminal)
  const fontOf = (font: string) =>
    font === "theme" ? "The theme's font" : (fontLabels[font] ?? font)
  const kept = "Kept for every browser."
  return [
    Setting(
      h,
      {
        section: "appearance",
        row: "chat-text",
        open,
        title: "Chat text",
        hook: "text-panel",
        summary: `${fontOf(chat.font)}, ${chat.size}px`,
        description: kept,
      },
      Form(
        h,
        fontRow(h, "chat", chat.font, ["theme", "space-grotesk", "jetbrains-mono", "system"]),
        ...(["size", "weight", "lineHeight", "letterSpacing", "width"] as const).map((key) =>
          slider(h, "chat", key, chat[key], chatSpec[key]),
        ),
        FormRow(
          h,
          { label: "Preview", hook: "text-row text-preview" },
          h.p
            .class("text-preview-chat text-ink")
            .style({
              fontFamily: chat.family,
              fontSize: `${chat.size}px`,
              fontWeight: String(chat.weight),
              lineHeight: String(chat.lineHeight),
              letterSpacing: `${chat.letterSpacing}em`,
              maxWidth: `${chat.width}ch`,
            })
            .children(
              "Pinned to commit 77391ee. Reading usage for the remaining components from the repo's own examples.",
            ),
          Hint(h, "Agents' and bots' chats."),
        ),
        FormRow(
          h,
          { label: "" },
          Button(h, {
            label: "Reset chat text",
            kind: "quiet",
            hook: "text-reset-chat",
          }).on("click", AppMessage.ResetText({ part: "chat" })),
        ),
      ),
    ),
    Setting(
      h,
      {
        section: "appearance",
        row: "terminal-text",
        open,
        title: "Terminal text",
        hook: "text-panel",
        summary: `${fontOf(terminal.font)}, ${terminal.size}px`,
        description: kept,
      },
      Form(
        h,
        fontRow(h, "terminal", terminal.font, ["theme", "jetbrains-mono", "space-mono", "system"]),
        ...(["size", "weight", "boldWeight", "lineHeight", "letterSpacing"] as const).map((key) =>
          slider(h, "terminal", key, terminal[key], terminalSpec[key]),
        ),
        FormRow(
          h,
          { label: "Preview", hook: "text-row text-preview" },
          h.pre
            .class("text-preview-terminal whitespace-pre-wrap text-ink")
            .style({
              fontFamily: terminal.family,
              fontSize: `${terminal.size}px`,
              fontWeight: String(terminal.weight),
              lineHeight: String(terminal.lineHeight),
              letterSpacing: `${terminal.letterSpacing}px`,
            })
            .children(
              "❯ git log -1 --format='%H %cd'\n",
              h.b
                .style({ fontWeight: String(terminal.boldWeight) })
                .children("Ran 3 shell commands"),
            ),
          Hint(h, "Every terminal, at once."),
        ),
        FormRow(
          h,
          { label: "" },
          Button(h, {
            label: "Reset terminal text",
            kind: "quiet",
            hook: "text-reset-terminal",
          }).on("click", AppMessage.ResetText({ part: "terminal" })),
        ),
      ),
    ),
    SettingControl(
      h,
      {
        section: "appearance",
        row: "send",
        open,
        hook: "send-key",
        hint:
          model.appearance.send === "mod-enter"
            ? "Enter starts a new line and the box grows with what you write; ⌘/Ctrl+Enter sends."
            : "Enter sends a reply; Shift+Enter starts a new line. On a phone's keyboard, return starts a new line and the Send button sends.",
      },
      Segmented(h, {
        label: "Send with",
        items: [
          {
            label: "Enter",
            on: model.appearance.send !== "mod-enter",
            message: AppMessage.PickedSendKey({ send: "enter" }),
          },
          {
            label: "⌘/Ctrl+Enter",
            on: model.appearance.send === "mod-enter",
            message: AppMessage.PickedSendKey({ send: "mod-enter" }),
          },
        ],
      }),
    ),
  ]
}
