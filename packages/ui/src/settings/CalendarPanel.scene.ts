import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  CalendarPanel,
  CalendarPanelMessage,
  CheckCalendar,
  LoadCalendar,
  SaveCalendar,
} from "./CalendarPanel.ts"
import { SettingsSectionEvents } from "./events.ts"

const field = (name: string) => HtmlLocator.role("textbox", { name })
const none = { url: "", user: "", passwordSet: false }
const set = {
  url: "https://mail.example.com/dav/cal/me@example.com/default/",
  user: "me@example.com",
  passwordSet: true,
}
const password = HtmlLocator.label("Password")

describe("Settings › Connections › Calendar", () => {
  it.effect(
    "saves the address, the login and the password's reference, then reads the calendar",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CalendarPanel, { now: 0 })
        s.resolve(LoadCalendar, CalendarPanelMessage.Loaded({ calendar: none }))
        // Nothing set up: nothing is read.
        s.expectNone()
        s.type(field("Address"), ` ${set.url} `)
        s.type(field("Login"), set.user)
        s.type(password, "an app password")
        s.click(HtmlLocator.role("button", { name: "Save" })).expectExact(SaveCalendar)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          url: set.url,
          user: set.user,
          password: "an app password",
        })
        s.resolve(SaveCalendar, CalendarPanelMessage.SucceededSave({ calendar: set }))
          .emitted(SettingsSectionEvents.Noticed({ text: "Saved the calendar." }))
          .emitted(SettingsSectionEvents.Changed({ what: "calendar" }))
        s.expectExact(CheckCalendar)
        s.expect(Locator.text("Reading the calendar…")).toExist()
        s.resolve(
          CheckCalendar,
          CalendarPanelMessage.Checked({
            check: {
              state: "read",
              meeting: {
                title: "Weekly sync",
                start: "1970-01-01T00:25:00.000Z",
                end: "1970-01-01T00:55:00.000Z",
                location: null,
                link: "https://meet.example/abc",
                description: null,
              },
            },
          }),
        )
        s.expect(HtmlLocator.role("status")).toHaveText(/^It works\. Next: Weekly sync, /)
      }),
  )

  it.effect(
    "says why a calendar could not be read; a save without a new password keeps the saved one",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CalendarPanel, { now: 0 })
        s.resolve(LoadCalendar, CalendarPanelMessage.Loaded({ calendar: set }))
        // Set up: read at once, so the panel says whether it works.
        s.resolve(
          CheckCalendar,
          CalendarPanelMessage.Checked({
            check: {
              state: "failed",
              reason: "the calendar could not be read: the calendar answered 401",
            },
          }),
        )
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "the calendar could not be read: the calendar answered 401",
        )
        // Saved before: the field is empty, says so, and a new one replaces it.
        s.expect(password).toHaveAttribute("placeholder", "Saved · type a new one to replace it")
        s.expect(password).toHaveAttribute("type", "password")
        s.type(field("Login"), "you@example.com")
        s.click(HtmlLocator.role("button", { name: "Save" })).expectExact(SaveCalendar)
        // No password typed: none is sent, so the saved one stays.
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          url: set.url,
          user: "you@example.com",
          password: "",
        })
        s.resolve(
          SaveCalendar,
          CalendarPanelMessage.FailedSave({ reason: "url is the calendar's https address" }),
        )
        s.expect(Locator.text("url is the calendar's https address")).toExist()
      }),
  )
})
