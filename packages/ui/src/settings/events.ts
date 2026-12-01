import { UiSchema } from "@effect/ui"
import { Schema } from "effect"

/** The parts of the shell's world a section can change, so it reads them again. */
export const SettingsPart = Schema.Literals([
  "models",
  "providers",
  "machines",
  "projects",
  "usage",
  "calendar",
])
export type SettingsPart = typeof SettingsPart.Type

/**
 * What every Settings section tells the shell: a line for the notice at the
 * foot, and which part of the world it changed.
 */
export const SettingsSectionEvents = UiSchema.TaggedEnum({
  Noticed: { text: Schema.String },
  Changed: { what: SettingsPart },
})
export type SettingsSectionEvents = typeof SettingsSectionEvents.Type
