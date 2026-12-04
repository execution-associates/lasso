// The Inbox, opened from the footer's tray: everything that needs the person
// (an agent's question or permission, a bot's ask), one card at a time, in
// Now's order. The cards sit on an Embla carousel: a touch drag, a trackpad's
// two-finger swipe (its wheel-gestures plugin), the arrow keys or the buttons
// at the foot move one card, wrapping at either end: back from the first card
// is the last one. The cards are Now's own, so the digits, y and d
// answer the one on screen, x drops an ask (⌘Z brings it back while chat
// lets it), and answering takes it out of the list, which
// brings the next one into its place. The ui-kit's Dialog closes it on
// Escape, a press outside it or the close button.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import EmblaCarousel from "embla-carousel"
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures"
import { Effect, Queue, Schema, Stream } from "effect"
import { agentAsks } from "../domain/agentAsks.ts"
import { agentById, inboxFacets, waiting } from "../domain/fleet.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, inboxFilterOf, shownWorld } from "../model.ts"
import { placeOf } from "../routes.ts"
import { CardStrip, waitingKey } from "../now/Cards.ts"
import { buttonClass } from "../ui/Button.ts"
import { Badge } from "../ui/Badge.ts"
import { Kicker } from "../ui/Kicker.ts"
import { Loading } from "../ui/Loading.ts"
import { Modal } from "../ui/Modal.ts"
import { Tip } from "../ui/Tip.ts"

/**
 * A looping carousel on a slide strip: says which card is selected each time
 * a drag or a swipe settles on one, and scrolls to the card the model asks
 * for (the arrows, the dots, a key) when that differs. Embla watches its
 * slides, so a card answered away re-measures the strip by itself. `whole`
 * is a media query under which it stands still and leaves the strip to CSS
 * (Now's two columns).
 */
const carousel = (name: string, whole?: string) =>
  Mount.makeStream(
    name,
    { args: { index: Schema.Number } },
    (node: HTMLElement, { index }, changes) =>
      Stream.callback<number>(
        Effect.fnUntraced(function* (selected) {
          const embla = yield* Effect.acquireRelease(
            Effect.sync(() =>
              EmblaCarousel(
                node,
                {
                  startIndex: index,
                  duration: 20,
                  loop: true,
                  ...(whole === undefined ? {} : { breakpoints: { [whole]: { active: false } } }),
                },
                [WheelGesturesPlugin()],
              ),
            ),
            (one) => Effect.sync(() => one.destroy()),
          )
          embla.on("select", () => Queue.offerUnsafe(selected, embla.selectedScrollSnap()))
          yield* changes.pipe(
            Stream.runForEach(({ index }) =>
              Effect.sync(() => {
                if (embla.selectedScrollSnap() !== index) embla.scrollTo(index)
              }),
            ),
            Effect.forkScoped,
          )
        }),
      ),
  )

/** The Inbox's carousel, and the threads' asks. */
export const InboxCarousel = carousel("InboxCarousel")

/** Now's cards: a carousel while they stand in one column, a grid of two from lg up. */
export const NowCarousel = carousel("NowCarousel", "(min-width: 1200px)")

/**
 * How many asks the agent or bot on screen has open: what the Inbox's door
 * shows, and what the Inbox opens on (OpenedInbox). None on any other page.
 */
export const focusedAsks = (model: AppModel): number => {
  const place = placeOf(model.route)
  const shown = shownWorld(model)
  if (place.kind === "agent") {
    const terminal = agentById(model.world, place.id)
    return terminal ? agentAsks(shown, terminal).open.length : 0
  }
  if (place.kind === "bot")
    return shown.asks.filter(
      (ask) => ask.state === "open" && ask.agent === undefined && ask.bot === place.name,
    ).length
  return 0
}

/**
 * The Inbox's door, at the right of the rail's header, and in its folded strip.
 * `waiting` is everything in the Inbox: the rail shows it as a count beside
 * the icon (the strip is one icon wide and leaves it to the label).
 * `asks` says whether the agent or bot on screen has asks open: then its icon
 * is the accent, heavier (app.css, `.inbox-full`), and the Inbox opens on
 * them. Hovering it says ⌘J opens the Inbox too.
 */
export const InboxButton = (
  h: Html.H<AppMessage>,
  asks: number,
  tip: string | null,
  place: string,
  waiting = 0,
) =>
  Tip(h, {
    id: `inbox:${place}`,
    shown: tip,
    onOpen: AppMessage.OpenedTip({ id: `inbox:${place}` }),
    onClose: AppMessage.ClosedTip({ id: `inbox:${place}` }),
    trigger: (tooltip) =>
      tooltip
        .trigger(
          // The icon button's shape without its ink colour, which would fight the accent.
          h.button.class(
            "inbox-button relative inline-flex flex-none cursor-pointer items-center justify-center gap-1 rounded-control p-0",
            place === "rail" && waiting > 0 ? "h-control px-1" : "size-control",
            place !== "rail" && "border border-faint",
            asks > 0 ? "inbox-full text-accent hover:text-strong" : "text-muted hover:text-strong",
            place === "rail" && "hover:bg-hover",
          ),
        )
        .attr("type", "button")
        .attr(
          "aria-label",
          [
            waiting > 0 ? `Inbox, ${waiting} need you` : "Inbox",
            asks > 0 && `${asks} ${asks === 1 ? "ask" : "asks"} from this one`,
          ]
            .filter(Boolean)
            .join(": ") + " · ⌘J",
        )
        .attr("aria-keyshortcuts", "Meta+J Control+J")
        .on("click", AppMessage.OpenedInbox())
        .children(
          Icon(h, "inbox"),
          waiting > 0 &&
            place === "rail" &&
            Badge(h, String(waiting), "accent", "row-count").attr("aria-hidden", "true"),
        ),
    content: [
      asks > 0 ? `Inbox, ${asks} ${asks === 1 ? "ask" : "asks"} here · ` : "Inbox · ",
      h.kbd.children("⌘J"),
    ],
  })

export const Inbox = (h: Html.H<AppMessage>, model: AppModel) => {
  const all = waiting(model.world)
  const count = all.length
  // Agents' questions come with the fleet, bots' asks from chat: empty is said only once both have answered.
  const loading = !model.world.fleetLoaded || model.world.chat === "unknown"
  const at = Math.min(model.focusCard, Math.max(0, count - 1))
  return Modal(h, {
    key: "inbox",
    open: model.inbox,
    onClose: AppMessage.ClosedInbox(),
    // A definite height, so the strip and each card below it can be bounded by
    // it: a card taller than what is left scrolls on its own.
    popupClass: "inbox flex h-full max-h-full flex-col overflow-hidden",
    content: (dialog) => [
      h.div
        .class("inbox-head flex flex-none items-center gap-3 border-b border-line py-2 pl-4 pr-2")
        .children(
          dialog.title(h.h2.class("min-w-0 flex-1")).children(Kicker(h, "Inbox", count)),
          count > 0 &&
            h.span
              .class("inbox-counter font-mono text-12 tabular text-muted")
              .attr("aria-live", "polite")
              .children(`${at + 1} of ${count}`),
          dialog.close(h.button.class("inbox-close", buttonClass("quiet"))).children("Close"),
        ),
      InboxFilters(h, model),
      count === 0 && loading
        ? h.div
            .class("inbox-loading px-4 py-8")
            .children(Loading(h, "Loading what is waiting on you…", { center: true }))
        : count === 0
          ? h.div
              .class("inbox-empty flex flex-col items-center gap-3 px-4 py-8 text-center")
              .children(
                h.p
                  .class("flex items-center gap-2 text-16 text-strong")
                  .children(
                    Icon(h, "check"),
                    inboxFilterOf(model) === null
                      ? "Nothing is waiting on you."
                      : "Nothing waiting under this filter.",
                  ),
                h.p
                  .class("text-13 text-muted")
                  .children(
                    "Questions from agents, asks from bots and bots that are down land here.",
                  ),
              )
          : // The strip: Embla moves the inner row; a vertical drag still scrolls a card.
            h.div
              .class("inbox-slide carousel min-h-0 flex-1 overflow-hidden overscroll-x-none")
              .attr("aria-roledescription", "carousel")
              .onMount(
                InboxCarousel({ index: at }).pipe(Mount.map((to) => AppMessage.WentInbox({ to }))),
              )
              .children(
                CardStrip(h, model, {
                  items: all,
                  focus: at,
                  refs: false,
                  hideOthers: true,
                  stripClass: "inbox-strip h-full",
                  slideClass: "inbox-card max-h-full p-4",
                }),
              ),
      count > 0 &&
        h.div
          .class(
            "inbox-foot grid flex-none grid-cols-3 items-center gap-3 border-t border-line px-2 py-1",
          )
          .children(
            h.div.class("flex items-center").children(
              h.button
                .class("inbox-prev", buttonClass("icon"))
                .attr("type", "button")
                .attr("aria-label", "Previous")
                .disabled(count < 2)
                .on("click", AppMessage.MovedInbox({ by: -1 }))
                .children(Icon(h, "left")),
            ),
            h.div.class("inbox-dots flex min-w-0 items-center justify-center gap-1").children(
              count <= 12 &&
                all.map((item, index) =>
                  h.button
                    .key(waitingKey(item))
                    .class(
                      "inbox-dot size-mark cursor-pointer",
                      index === at ? "bg-strong" : "bg-badge hover:bg-muted",
                    )
                    .attr("type", "button")
                    .attr("aria-label", `Card ${index + 1}`)
                    .attr("aria-current", index === at ? "true" : undefined)
                    .on("click", AppMessage.WentInbox({ to: index })),
                ),
            ),
            h.div.class("flex items-center justify-end gap-2").children(
              h.button
                .class("inbox-next", buttonClass("icon"))
                .attr("type", "button")
                .attr("aria-label", "Next")
                .disabled(count < 2)
                .on("click", AppMessage.MovedInbox({ by: 1 }))
                .children(Icon(h, "chevron")),
            ),
          ),
    ],
  })
}

/**
 * A row of chips under the Inbox's head: each label the asks carry, and each
 * bot or agent that asked, a press showing only those (pressed again, everything).
 * Nothing when the asks carry no labels and come from one asker at most.
 */
const InboxFilters = (h: Html.H<AppMessage>, model: AppModel) => {
  const facets = inboxFacets({ ...model.world, filter: null })
  const filter = inboxFilterOf(model)
  if (facets.labels.length === 0 && facets.askers.length < 2 && filter === null) return false
  const chip = (text: string, on: boolean, message: AppMessage, hook: string, title: string) =>
    h.button
      .key(`${hook}:${text}`)
      .class(
        hook,
        "cursor-pointer border px-1 font-mono text-11 whitespace-nowrap",
        on ? "border-accent bg-accent text-surface" : "border-faint text-muted hover:text-accent",
      )
      .attr("type", "button")
      .attr("aria-pressed", on ? "true" : "false")
      .attr("title", title)
      .on("click", message)
      .children(text)
  return h.div
    .class(
      "inbox-filters flex flex-none flex-wrap items-center gap-1 border-b border-line px-4 py-1",
    )
    .attr("role", "toolbar")
    .attr("aria-label", "Filter the Inbox")
    .children(
      chip(
        "all",
        filter === null,
        AppMessage.FilteredInbox({ label: null, asker: null }),
        "inbox-filter-all",
        "Show everything",
      ),
      ...facets.askers.map((asker) =>
        chip(
          asker,
          filter?.asker === asker,
          AppMessage.FilteredInbox({ label: null, asker }),
          "inbox-filter-asker",
          `Only what ${asker} asks`,
        ),
      ),
      ...facets.labels.map((label) =>
        chip(
          `#${label}`,
          filter?.label === label,
          AppMessage.FilteredInbox({ label, asker: null }),
          "inbox-filter-label",
          `Only asks labelled ${label}`,
        ),
      ),
    )
}
