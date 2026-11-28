// Form rows: one grid for every label and control (a 200px label column,
// then the control), hairlines between rows, stacked when the panel is
// narrower than 560px.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"

export const Form = <M>(h: Html.H<M>, ...rows: View.Children<M, never>) =>
  h.dl.class("dl flex flex-col divide-y divide-line").children(rows)

export const FormRow = <M>(
  h: Html.H<M>,
  options: {
    readonly label: View.Input<M, never>
    readonly for?: string
    readonly key?: string
    readonly hook?: string
  },
  ...control: View.Children<M, never>
) => {
  const row = h.div
    .class(
      "dl-row",
      options.hook ?? false,
      "grid grid-form items-center gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0 @max-narrow/panel:grid-cols-1",
    )
    .children(
      h.dt
        .class("text-12 text-muted")
        .children(
          options.for ? h.label.attr("for", options.for).children(options.label) : options.label,
        ),
      h.dd.class("flex min-w-0 flex-wrap items-center gap-2 text-ink").children(control),
    )
  return options.key ? row.key(options.key) : row
}

/** A hint under a control, on the control's column. */
export const Hint = <M>(h: Html.H<M>, ...text: View.Children<M, never>) =>
  h.span.class("hint basis-full text-12 text-muted").children(text)
