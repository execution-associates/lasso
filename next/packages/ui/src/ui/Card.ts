// Now's answer cards (and the same card inside a bot's chat): one plate, a
// 12px inset, a head line (mark, kind, who and where, the wait), the
// question, its detail, and a row of choices 8px apart. The focused card has
// an accent border.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Tag } from "./Badge.ts"
import { buttonClass } from "./Button.ts"
import { cx } from "./cx.ts"

export const cardClass = (focused: boolean, inline = false) =>
  cx(
    "card flex min-w-0 flex-col gap-2 border bg-plate-deep p-3",
    focused ? "card-focused border-accent" : "border-faint",
    inline && "card-inline max-w-dialog",
  )

export const CardHead = <M>(
  h: Html.H<M>,
  options: {
    readonly mark: View.Input<M, never>
    readonly kind: string
    readonly step?: string
    readonly who: string
    readonly where: string
    readonly link: string | null
    readonly age: string
    readonly stay?: () => undefined
  },
) =>
  h.header
    .class("card-head flex h-6 min-w-0 items-center gap-2")
    .children(
      options.mark,
      Tag(h, options.kind, { hook: "tag tag-kind", tone: "accent" }),
      options.step
        ? h.span
            .class("card-step font-mono text-11 text-muted whitespace-nowrap")
            .children(options.step)
        : false,
      options.link !== null
        ? h.a
            .class(
              "card-who group/who flex min-w-0 flex-1 items-baseline gap-2 no-underline whitespace-nowrap",
            )
            .attr("href", options.link)
            .attr("title", `${options.who} · ${options.where}`)
            .children(
              h.span
                .class("card-who-name truncate-1 text-13 text-ink group-hover/who:text-accent")
                .children(options.who),
              h.span
                .class("card-who-where truncate-1 font-mono text-11 text-muted max-md:hidden")
                .children(options.where),
            )
        : h.span
            .class("card-who flex min-w-0 flex-1")
            .children(
              h.span.class("card-who-name truncate-1 text-13 text-ink").children(options.who),
            ),
      h.span
        .class("card-age font-mono text-11 text-muted whitespace-nowrap")
        .attr("title", "Waiting for")
        .children(options.age),
    )

export const CardTitle = <M>(h: Html.H<M>, ...text: View.Children<M, never>) =>
  h.h2.class("card-title text-16 font-medium text-strong").children(text)

export const CardDetail = <M>(h: Html.H<M>, ...text: View.Children<M, never>) =>
  h.p.class("card-detail text-13 text-muted").children(text)

/** The choices: 28px buttons 8px apart, wrapping. */
export const CardActions = <M>(h: Html.H<M>, ...kids: View.Children<M, never>) =>
  h.div.class("card-choices flex flex-wrap items-center gap-2").children(kids)

/** A choice: the first is primary; a multi-select's picked ones are pressed. On the focused card its key shows. */
export const chipClass = (primary: boolean, pressed: boolean) =>
  cx(
    "chip",
    primary && "chip-primary",
    pressed && "chip-on",
    buttonClass(primary ? "primary" : "secondary", pressed),
    "text-13",
  )

/** A command or a path on a card: one mono line on the stage colour. */
export const codeClass =
  "code flex min-w-0 items-baseline gap-3 border border-line bg-stage px-2 py-1"
export const codeTextClass = "code-text min-w-0 flex-1 truncate-1 font-mono text-12 text-ink"
