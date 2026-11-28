// The small uppercase label that heads a section (Now's lists, the rail's
// Bots and Agents) and names a group: the label face, 11px, tracked, muted,
// so the rows under it carry the weight. A count sits beside it in the same
// face.
import type { Html } from "@effect/ui/html"

export const kickerClass = "font-label text-11 font-bold uppercase tracking-label text-muted"

export const Kicker = <M>(h: Html.H<M>, label: string, count?: number, hook?: string) =>
  h.span
    .class("kicker inline-flex items-baseline gap-2", hook ?? false)
    .children(
      h.span.class(kickerClass).children(label),
      count !== undefined
        ? h.span.class("kicker-count font-mono text-11 tabular text-accent").children(String(count))
        : false,
    )

/**
 * A group's name, "project · machine": the project in the text face at
 * weight, the machine after it small and muted, so the project reads first.
 */
export const GroupName = <M>(h: Html.H<M>, name: string) => {
  const [project, ...rest] = name.split(" · ")
  return h.span
    .class("group-name flex min-w-0 items-baseline gap-2")
    .children(
      h.span.class("truncate-1 text-12 font-bold text-ink").children(project ?? name),
      rest.length > 0
        ? h.span.class("truncate-1 font-mono text-11 text-muted").children(rest.join(" · "))
        : false,
    )
}
