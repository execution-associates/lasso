import { Option } from "effect"
import { describe, expect, test } from "vitest"
import {
  AppRoute,
  askRoute,
  botRoute,
  chatLinkOf,
  docRoute,
  docsRoute,
  href,
  jobNewRoute,
  jobRoute,
  oldLinkOf,
  placeOf,
  planRoute,
  runRoute,
} from "./routes.ts"

test("Library links open the index and document, old /docs links too", () => {
  expect(href(docsRoute)).toBe("/library")
  expect(href(docRoute("d1"))).toBe("/library/d1")
  expect(placeOf(Option.getOrThrow(AppRoute.parse("/docs")))).toEqual({ kind: "docs" })
  expect(placeOf(Option.getOrThrow(AppRoute.parse("/docs/d1")))).toEqual({ kind: "doc", id: "d1" })
  expect(oldLinkOf(Option.getOrThrow(AppRoute.parse("/docs/d1")))).toEqual(docRoute("d1"))
  expect(oldLinkOf(Option.getOrThrow(AppRoute.parse("/docs")))).toEqual(docsRoute)
  expect(oldLinkOf(docsRoute)).toBeUndefined()
})

test("Plan's old Clients address opens Plan", () => {
  const old = Option.getOrThrow(AppRoute.parse("/plan/clients"))
  expect(oldLinkOf(old)).toEqual(AppRoute.Plan())
  expect(href(oldLinkOf(old)!)).toBe("/plan")
  expect(placeOf(old)).toEqual({ kind: "plan", lens: "upcoming" })
})

test("Plan opens on Upcoming, and Areas has its own address", () => {
  expect(href(planRoute())).toBe("/plan")
  expect(placeOf(Option.getOrThrow(AppRoute.parse("/plan")))).toEqual({
    kind: "plan",
    lens: "upcoming",
  })
  expect(href(planRoute("areas"))).toBe("/plan/areas")
  expect(placeOf(Option.getOrThrow(AppRoute.parse("/plan/areas")))).toEqual({
    kind: "plan",
    lens: "areas",
  })
})

describe("askRoute", () => {
  test("terminal asks follow the asking bot or agent", () => {
    const destination = (page: string) => href(askRoute({ bot: "", agent: { page } }))
    expect(destination("/bot/ledger")).toBe("/bot/ledger")
    expect(destination("/agent/box~t7")).toBe("/agent/box~t7")
  })
  test("a bot's ask opens the bot in its picked view", () => {
    expect(href(askRoute({ bot: "jessica" }))).toBe("/bot/jessica")
  })
})

describe("a bot's chat under its threads name", () => {
  const parse = (path: string) => Option.getOrThrow(AppRoute.parse(path))
  test("a link to one of its conversations lands on the bot's chat", () => {
    const route = parse("/bot/jessica/threads/t_posts")
    expect(placeOf(route)).toEqual({ kind: "bot", name: "jessica", tab: "chat" })
    const landing = chatLinkOf(route)
    expect(landing && href(landing)).toBe("/bot/jessica/chat")
  })
  test("its tab's old name opens the chat tab", () => {
    const route = parse("/bot/jessica/threads")
    expect(placeOf(route)).toEqual({ kind: "bot", name: "jessica", tab: "chat" })
    const landing = chatLinkOf(route)
    expect(landing && href(landing)).toBe("/bot/jessica/chat")
  })
  test("every other route is left as it is", () => {
    expect(chatLinkOf(botRoute("jessica", "chat"))).toBeUndefined()
    expect(chatLinkOf(botRoute("jessica"))).toBeUndefined()
  })
})

test("Jobs' addresses: tabs, a job and its tabs, a new one from a starter, a run", () => {
  const at = (path: string) => placeOf(Option.getOrThrow(AppRoute.parse(path)))
  expect(at("/jobs")).toEqual({ kind: "jobs", tab: "jobs" })
  expect(at("/runs")).toEqual({ kind: "jobs", tab: "runs" })
  // The old Triggers tab and editor still open somewhere.
  expect(at("/triggers")).toEqual({ kind: "jobs", tab: "jobs" })
  expect(at("/jobs/nightly-backup/edit")).toEqual({
    kind: "job",
    name: "nightly-backup",
    tab: "code",
  })
  expect(at("/jobs/new")).toEqual({ kind: "jobNew", starter: "blank" })
  expect(at("/jobs/new/bot")).toEqual({ kind: "jobNew", starter: "bot" })
  expect(at("/jobs/nightly-backup")).toEqual({
    kind: "job",
    name: "nightly-backup",
    tab: "overview",
  })
  expect(at("/jobs/nightly-backup/code")).toEqual({
    kind: "job",
    name: "nightly-backup",
    tab: "code",
  })
  expect(at("/runs/run_ab12")).toEqual({ kind: "run", id: "run_ab12" })
  // A name with a space goes out encoded and comes back as it was.
  const printed = href(jobRoute("morning brief", "runs"))
  expect(at(printed)).toEqual({ kind: "job", name: "morning brief", tab: "runs" })
  expect(href(jobNewRoute())).toBe("/jobs/new")
  expect(href(jobNewRoute("command"))).toBe("/jobs/new/command")
  expect(href(runRoute("run_1"))).toBe("/runs/run_1")
})
