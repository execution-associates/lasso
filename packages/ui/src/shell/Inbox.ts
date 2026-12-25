// The Inbox, opened from the top of the sidebar: everything that needs the person
// (an agent's question or permission, a bot's ask), one card at a time, in
// Now's order. The cards sit on an Embla carousel: a touch drag, a trackpad's
// two-finger swipe (its wheel-gestures plugin), the arrow keys or the buttons
// at the foot move one card, wrapping at either end: back from the first card
// is the last one. The cards are Now's own, so the digits, y and d
// answer the one on screen, x drops an ask (⌘Z brings it back while chat
// lets it), and answering takes it out of the list, which
// brings the next one into its place. The ui-kit's Dialog closes it on
// Escape, a press outside it or the close button.
import { ariaKeys, keyLabel, withKey } from "../domain/shortcuts.ts"
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import EmblaCarousel from "embla-carousel"
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures"
import { Effect, Queue, Schema, Stream } from "effect"
import { paneAsks } from "../agent/Pane.ts"
import { needsCount, waiting } from "../domain/fleet.ts"
import { botPage } from "../domain/pane.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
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
 * slides, so a card answered away re-measures the strip by itself.
 */
const carousel = (name: string) =>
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
                  breakpoints: { "(prefers-reduced-motion: reduce)": { duration: 0 } },
                },
                // Its wheel listener (not passive) cancels a sideways swipe
                // over the strip, so the swipe turns a card and never reaches
                // the browser's Back, which works everywhere else.
                [WheelGesturesPlugin()],
              ),
            ),
            (one) => Effect.sync(() => one.destroy()),
          )
          // The card the model asks for. A card asked for in the same change
          // that adds it (a notification's ask, once the asks are read) is past
          // the end until Embla has measured the new slides: it goes there then.
          let wanted = index
          embla.on("select", () => {
            wanted = embla.selectedScrollSnap()
            Queue.offerUnsafe(selected, wanted)
          })
          embla.on("reInit", () => {
            if (wanted < embla.scrollSnapList().length && embla.selectedScrollSnap() !== wanted)
              embla.scrollTo(wanted, true)
          })
          yield* changes.pipe(
            Stream.runForEach(({ index }) =>
              Effect.sync(() => {
                wanted = index
                if (index < embla.scrollSnapList().length && embla.selectedScrollSnap() !== index)
                  embla.scrollTo(index)
              }),
            ),
            Effect.forkScoped,
          )
        }),
      ),
  )

/** The Inbox's carousel. */
export const InboxCarousel = carousel("InboxCarousel")

/** Now's cards: a looping carousel like the Inbox's. */
export const NowCarousel = carousel("NowCarousel")

/**
 * How many asks the agent or bot on screen has open: what the Inbox's door
 * shows, and what the Inbox opens on (OpenedInbox). None on any other page.
 */
const focusedAsks = (model: AppModel): number => {
  const place = placeOf(model.route)
  return place.kind === "agent"
    ? paneAsks(model, place.id).length
    : place.kind === "bot"
      ? paneAsks(model, botPage(place.name)).length
      : 0
}

/** Count the whole Inbox, highlighting asks from the agent or bot on screen. */
export const InboxButton = (h: Html.H<AppMessage>, model: AppModel, strip = false) => {
  const asks = focusedAsks(model)
  const count = needsCount(model.world)
  return Tip(h, {
    id: "inbox",
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: "inbox" }),
    onClose: AppMessage.ClosedTip({ id: "inbox" }),
    align: strip ? "start" : "end",
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.button.class(
            "inbox-button relative flex-none normal-case tracking-normal",
            strip ? "size-control" : "ml-auto",
            buttonClass(strip ? "icon" : "quiet"),
            asks > 0 ? "inbox-full text-accent" : "text-strong",
          ),
        )
        .attr("type", "button")
        .attr(
          "aria-label",
          withKey(
            [
              count > 0 ? `Inbox, ${count} need you` : "Inbox",
              asks > 0 && `${asks} ${asks === 1 ? "ask" : "asks"} from this one`,
            ]
              .filter(Boolean)
              .join(": "),
            "inbox",
          ),
        )
        .attr("aria-keyshortcuts", ariaKeys("inbox"))
        .on("click", AppMessage.OpenedInbox())
        .children(
          Icon(h, "inbox"),
          !strip && "Inbox",
          count > 0 &&
            Badge(
              h,
              String(count),
              "accent",
              strip ? "row-count absolute right-0 top-0" : "row-count",
            ).attr("aria-hidden", "true"),
        ),
    content: [
      asks > 0 ? `Inbox, ${asks} ${asks === 1 ? "ask" : "asks"} here` : "Inbox",
      keyLabel("inbox") !== "" && " · ",
      keyLabel("inbox") !== "" && h.kbd.children(keyLabel("inbox")),
    ],
  })
}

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
                  .children(Icon(h, "check"), "Nothing is waiting on you."),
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
            "inbox-foot grid flex-none grid-cols-3 items-center gap-3 border-t border-line px-4 py-3",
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
