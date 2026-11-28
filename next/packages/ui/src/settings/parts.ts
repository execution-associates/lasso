// The pieces every Settings section draws the same way: a refusal, an empty
// or waiting line, a status with its mark, an inline confirm and an
// add-a-thing form.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Mark, type MarkKind } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { Form, FormRow } from "../ui/FormRow.ts"

/** The server's refusal, in its own words. */
export const ErrorLine = <M>(h: Html.H<M>, text: string) =>
  h.p.class("hint text-13 text-bad").attr("role", "alert").children(text)

/** A line where a list or a table would be: nothing yet, or still reading. `status` speaks it. */
export const Empty = <M>(h: Html.H<M>, text: string, status = false) =>
  h.p
    .class("empty text-13 text-muted")
    .attr("role", status ? "status" : undefined)
    .children(text)

/** A status: its mark, then its words, on one line. */
export const State = <M>(h: Html.H<M>, kind: MarkKind | null, ...text: View.Children<M, never>) =>
  h.span
    .class("state inline-flex items-center gap-2 whitespace-nowrap")
    .children(kind === null ? false : Mark(h, kind), ...text)

/** "Remove x?" with its two answers, on the line of the thing it removes. */
export const Confirm = <M>(
  h: Html.H<M>,
  options: {
    readonly question: string
    readonly yes: string
    readonly confirm: M
    readonly no: string
    readonly cancel: M
  },
) =>
  h.span
    .class("inline-confirm flex flex-wrap items-center gap-2 text-13 text-ink")
    .children(
      options.question,
      Button(h, { kind: "primary", label: options.yes }).on("click", options.confirm),
      Button(h, { kind: "quiet", label: options.no }).on("click", options.cancel),
    )

/** An add-a-thing form: one form row, its fields and button side by side, a hint or a refusal under them. */
export const AddForm = <M>(
  h: Html.H<M>,
  options: {
    readonly label: string
    readonly for: string
    readonly submit: M
    /** The form's own name, when it needs one. */
    readonly name?: string
    readonly hint?: View.Content<M, never> | string | false
  },
  ...controls: View.Children<M, never>
) =>
  h.form
    .class("inline-form border-t border-line pt-3")
    .attr("novalidate", "")
    .attr("aria-label", options.name)
    .on("submit", options.submit, { preventDefault: true })
    .children(
      Form(
        h,
        FormRow(
          h,
          { label: options.label, for: options.for },
          h.div
            .class("inline-form-row flex w-full max-w-field min-w-0 items-center gap-2")
            .children(...controls),
          options.hint ?? false,
        ),
      ),
    )
