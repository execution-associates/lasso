// The next meeting on Now: a line in its bar (a phone's app bar, the desktop's
// sentence row) saying when and what, which opens its details: the link to
// join it, where, and what the invitation says.
import type { Html } from "@effect/ui/html"
import type { Meeting } from "@throne/protocol"
import {
  isSoon,
  linkHost,
  linkPieces,
  meetingSpan,
  meetingWhen,
  upcoming,
} from "../domain/meeting.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { buttonClass, ButtonLink } from "../ui/Button.ts"
import { Modal } from "../ui/Modal.ts"

/** The meeting Now shows: the next one, until it ends. */
export const shownMeeting = (model: AppModel): Meeting | null =>
  upcoming(model.now, model.world.meeting)

/** When and what, one line; pressed, its details. Marked from a quarter of an hour before. */
export const MeetingLine = (
  h: Html.H<AppMessage>,
  model: AppModel,
  meeting: Meeting,
  hook: string,
) => {
  const when = meetingWhen(model.now, meeting)
  const soon = isSoon(model.now, meeting)
  return h.button
    .class(
      "meeting-line flex w-full min-w-0 cursor-pointer items-center gap-2 text-left text-14 hover:text-strong",
      hook,
    )
    .attr("type", "button")
    .attr("aria-haspopup", "dialog")
    .attr("title", `${when} · ${meeting.title}`)
    .attr("aria-label", `Next meeting, ${when}: ${meeting.title}. Show its details`)
    .on("click", AppMessage.OpenedMeeting())
    .children(
      h.span
        .class("flex flex-none", soon ? "text-accent" : "text-muted")
        .children(Icon(h, "calendar")),
      h.span
        .class(
          "meeting-when flex-none font-mono text-12 tabular",
          soon ? "text-accent" : "text-muted",
        )
        .children(when),
      h.span.class("meeting-title truncate-1 font-medium text-strong").children(meeting.title),
    )
}

/** Text with its web links drawn as links, each opening in a tab of its own. */
const Linked = (h: Html.H<AppMessage>, text: string) =>
  linkPieces(text).map((piece) =>
    piece.link
      ? h.a
          .class("break-all text-accent underline underline-offset-4")
          .attr("href", piece.text)
          .attr("target", "_blank")
          .attr("rel", "noopener noreferrer")
          .children(piece.text)
      : piece.text,
  )

/** The next meeting's details: when, the way to join, where, and the invitation's words. */
export const MeetingDetails = (h: Html.H<AppMessage>, model: AppModel) => {
  const meeting = shownMeeting(model)
  return Modal(h, {
    key: "meeting",
    open: model.meetingOpen && meeting !== null,
    onClose: AppMessage.ClosedMeeting(),
    popupClass: "meeting-details flex max-h-full flex-col overflow-hidden",
    content: (dialog) => {
      if (meeting === null) return []
      const when = meetingWhen(model.now, meeting)
      const soon = isSoon(model.now, meeting)
      // A location that is only the link again says nothing more.
      const place =
        meeting.location !== null &&
        meeting.location.trim() !== "" &&
        !(meeting.link !== null && meeting.location.includes(meeting.link))
          ? meeting.location
          : null
      return [
        h.div
          .class(
            "meeting-head flex flex-none items-start gap-3 border-b border-line py-3 pl-4 pr-2",
          )
          .children(
            h.div
              .class("flex min-w-0 flex-1 flex-col gap-1")
              .children(
                dialog
                  .title(h.h2.class("text-16 font-medium text-strong wrap-anywhere"))
                  .children(meeting.title),
                h.p
                  .class("meeting-span font-mono text-12 text-muted")
                  .children(
                    meetingSpan(model.now, meeting),
                    " · ",
                    h.span.class(soon ? "text-accent" : false).children(when),
                  ),
              ),
            dialog.close(h.button.class("meeting-close", buttonClass("quiet"))).children("Close"),
          ),
        h.div.class("meeting-body flex min-h-0 flex-col gap-4 overflow-y-auto p-4").children(
          meeting.link !== null &&
            h.div.class("flex flex-col items-start gap-1").children(
              ButtonLink(h, meeting.link, {
                kind: "primary",
                icon: "external",
                label: `Join on ${linkHost(meeting.link)}`,
                hook: "meeting-join",
              })
                .attr("target", "_blank")
                .attr("rel", "noopener noreferrer"),
              h.p
                .class("meeting-link break-all font-mono text-11 text-muted")
                .children(meeting.link),
            ),
          place !== null &&
            h.p
              .class("meeting-place text-13 text-ink wrap-anywhere")
              .children(h.span.class("text-muted").children("Where: "), ...Linked(h, place)),
          meeting.description !== null &&
            meeting.description.trim() !== "" &&
            h.p
              .class("meeting-description whitespace-pre-wrap text-13 text-ink wrap-anywhere")
              .children(...Linked(h, meeting.description.trim())),
          meeting.link === null &&
            place === null &&
            (meeting.description ?? "").trim() === "" &&
            h.p.class("text-13 text-muted").children("The invitation says nothing more."),
        ),
      ]
    },
  })
}
