// A row of Settings: its name and what it is set to now, on one line. A row
// opens in place, one at a time, and which one is open is in the URL
// (/settings/<section>/<row>), so a row can be linked and Back closes it. What
// is too big for that is a row that leads to its own page; what is one choice
// has its control on the row.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { href, type SettingsSection, settingsRoute } from "../routes.ts"
import { Intro, Panel, type PanelOptions } from "../ui/Panel.ts"
import { settingsRowOf } from "./rows.ts"

/**
 * The section's open row, null when all are closed. Without it a setting stands
 * on its own as a panel: a page of its own.
 */
export const OpenRow = Schema.optional(Schema.NullOr(Schema.String))

export interface SettingOptions<M> extends PanelOptions<M> {
  readonly section: SettingsSection
  readonly row: string
  readonly open: string | null | undefined
  /** What it is set to now; null while that is being read. */
  readonly summary: string | null
  /** The summary says something needs the person. */
  readonly warn?: boolean
}

const headClass = "setting-head grid grid-setting items-center gap-x-4 px-panel py-2 text-left"

const Head = <M>(
  h: Html.H<M>,
  options: {
    readonly section: SettingsSection
    readonly row: string
    readonly summary: string | null
    readonly warn: boolean
    readonly open: boolean | null
  },
) => {
  const row = settingsRowOf(options.section, options.row)
  const to = options.open === true ? undefined : options.row
  return h.a
    .class(headClass, "row-link no-underline hover:bg-hover", options.open === true && "bg-hover")
    .attr("href", href(settingsRoute(options.section, to)))
    .attr("aria-expanded", options.open === null ? undefined : options.open ? "true" : "false")
    .children(
      h.span.class("setting-name text-14 font-medium text-strong").children(row?.title ?? ""),
      h.span
        .class(
          "setting-value min-w-0 text-13 wrap-anywhere",
          options.warn ? "text-warn" : "text-muted",
        )
        .children(options.summary ?? ""),
      h.span
        .class("setting-chevron", options.open === null && "setting-chevron-page")
        .attr("aria-hidden", "true"),
    )
}

/** A setting: a row that opens in place, or a panel where there is no list of rows around it. */
export const Setting = <M>(
  h: Html.H<M>,
  options: SettingOptions<M>,
  ...body: View.Children<M, never>
) => {
  if (options.open === undefined) return Panel(h, options, ...body)
  const open = options.open === options.row
  const path = `${options.section}/${options.row}`
  return h.div
    .key(path)
    .class("setting", options.hook ?? false, "min-w-0")
    .attr("data-setting", path)
    .children(
      Head(h, { ...options, warn: options.warn === true, open }),
      open &&
        h.div
          .class(
            "setting-body @container/panel flex min-w-0 flex-col gap-3 border-t border-line bg-plate-deep p-panel",
          )
          .attr("role", "region")
          .attr("aria-label", settingsRowOf(options.section, options.row)?.title)
          .children(
            typeof options.description === "string"
              ? Intro(h, options.description)
              : (options.description ?? false),
            ...body,
            options.actions && options.actions.length > 0
              ? h.div.class("flex flex-wrap items-center gap-2").children(options.actions)
              : false,
          ),
    )
}

/** A row that leads to its own page. */
export const SettingPage = <M>(
  h: Html.H<M>,
  options: {
    readonly section: SettingsSection
    readonly row: string
    readonly summary: string | null
    readonly warn?: boolean
  },
) =>
  h.div
    .key(`${options.section}/${options.row}`)
    .class("setting min-w-0")
    .attr("data-setting", `${options.section}/${options.row}`)
    .children(Head(h, { ...options, warn: options.warn === true, open: null }))

/** A row that is one choice: its control sits on it. The URL's row is marked for a moment. */
export const SettingControl = <M>(
  h: Html.H<M>,
  options: {
    readonly section: SettingsSection
    readonly row: string
    readonly open: string | null
    readonly hint?: string
    readonly hook?: string
  },
  control: View.Input<M, never>,
) =>
  h.div
    .key(`${options.section}/${options.row}`)
    .class("setting min-w-0", options.hook ?? false, options.open === options.row && "setting-hit")
    .attr("data-setting", `${options.section}/${options.row}`)
    .children(
      h.div
        .class(headClass)
        .children(
          h.span
            .class("setting-name text-14 font-medium text-strong")
            .children(settingsRowOf(options.section, options.row)?.title ?? ""),
          h.div
            .class("setting-value flex min-w-0 flex-col items-start gap-1 text-13")
            .children(
              control,
              options.hint !== undefined &&
                h.span.class("hint text-12 text-muted").children(options.hint),
            ),
        ),
    )

/** A section's rows in one plate, a hairline between them. */
export const SettingList = <M>(h: Html.H<M>, ...rows: View.Children<M, never>) =>
  h.div
    .class(
      "setting-list flex min-w-0 flex-col divide-y divide-line rounded-surface border border-line bg-plate shadow-lift",
    )
    .children(rows)

/** Several rows one component draws, inside a SettingList. */
export const SettingRows = <M>(h: Html.H<M>, ...rows: View.Children<M, never>) =>
  h.div.class("setting-rows flex min-w-0 flex-col divide-y divide-line").children(rows)

/** "1 folder", "2 folders", "no folders". */
export const count = (n: number, one: string, many = `${one}s`): string =>
  n === 0 ? `no ${many}` : `${n} ${n === 1 ? one : many}`

/** What a row says before its setting is known: nothing while it is read, or that it could not be. */
export const unread = (error: string | null): string | null =>
  error === null ? null : "Could not be read"
