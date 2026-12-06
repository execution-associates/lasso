import { Component, Router } from "@effect/ui"
import { Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { App, holdMs, paletteItems } from "./App.ts"
import {
  AnswerAsk,
  AnswerPermission,
  AnswerQuestion,
  CloseTerminal,
  DropAskNow,
  Hold,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadChanges,
  LoadMachines,
  LoadModels,
  LoadProviders,
  LoadParked,
  LoadProjects,
  LoadUiState,
  LoadSeen,
  LoadThreads,
  LoadOlderTranscript,
  LoadTranscript,
  LoadUsage,
  LoadMeeting,
  MarkSeen,
  ParkTerminal,
  RenderTexture,
  RenameTerminal,
  ReopenAskNow,
  StartAgent,
  StartTerminal,
  TrustFolder,
  SaveAgentDefaults,
  SaveUiState,
  SavePageSidebar,
  SaveAgentView,
  LoadSdkStream,
  LoadRemote,
  InterruptTerminal,
} from "./commands.ts"
import { blocked, bot, done, lassos, terminal, working } from "./domain/fleet.fixtures.ts"
import { type Fleet, needsCount, waiting } from "./domain/fleet.ts"
import { ask } from "./domain/chat.fixtures.ts"
import { AppMessage } from "./messages.ts"
import { SaveDraft } from "./now/Creator.ts"
import { hasClaudeSession, inboxFilterOf, shownWorld, viewOf } from "./model.ts"
import { groupMenuTarget } from "./shell/Rail.ts"
import { agentTabOf, botPage, pageOpen } from "./shell/RightSidebar.ts"
import {
  agentRoute,
  AppRoute,
  botRoute,
  nowRoute,
  parkedRoute,
  settingsRoute,
  threadRoute,
} from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "devbox",
  connected: true,
  terminals,
})

const parse = (url: string): AppRoute => Option.getOrThrow(AppRoute.parse(url))

/** The app once the server has answered its first reads: no chat, no usage, no stored appearance. */
const story = (
  route: AppRoute = nowRoute,
  seen: Record<string, number> = {},
  agentView: Record<string, "chat" | "terminal"> = {},
) =>
  Effect.map(Story.make(App, { route, now: 0 }), (s) => {
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen }))
      .resolve(LoadAsks, AppMessage.LostAsks({ absent: true }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null, agentView }))
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    if (s.pending.some((run) => run.command.name === RenderTexture.name))
      s.resolve(RenderTexture, Component.noop)
    return s
  })
type AppStory = Effect.Success<ReturnType<typeof story>>

/** Stands in for the Router: ends the one navigation pending and reports its route. Returns the URL. */
const follow = (s: AppStory, kind: typeof Router.Push | typeof Router.Replace = Router.Push) => {
  const run = s.pending.find(
    (one) => (one.command.args as { route?: unknown } | undefined)?.route !== undefined,
  )
  assert.ok(
    run,
    `a navigation is pending among ${s.pending.map((one) => one.command.name).join(", ")}`,
  )
  const route = (run.command.args as { readonly route: AppRoute }).route
  s.resolve(kind, "navigated").send(AppMessage.ChangedRoute({ route }))
  return AppRoute.print(route)
}

const question = (address: string, ms = 10) =>
  blocked(address, ms, "answer: Keep POST /api/host? (Keep it · Remove it)")

describe("the app", () => {
  it.effect("every screen has a URL that parses back to it", () =>
    Effect.sync(() => {
      const urls = [
        [nowRoute, "/now"],
        [agentRoute("fix-login"), "/agent/fix-login"],
        [agentRoute("laptop~t7", "changes"), "/agent/laptop~t7/changes"],
        [botRoute("stub"), "/bot/stub"],
        [botRoute("stub", "threads"), "/bot/stub/threads"],
        [botRoute("stub", "jobs"), "/bot/stub/jobs"],
        [threadRoute("stub", "t_9"), "/bot/stub/threads/t_9"],
        [settingsRoute("appearance"), "/settings/appearance"],
      ] as const
      for (const [route, url] of urls) {
        assert.strictEqual(AppRoute.print(route), url)
        assert.deepStrictEqual(parse(url), route)
      }
      assert.strictEqual(parse("/nowhere/at/all")._tag, "NotFound")
      assert.strictEqual(parse("/bot/stub/secrets")._tag, "NotFound")
    }),
  )

  it.effect("opens Now for the bare and the unknown URL", () =>
    Effect.gen(function* () {
      const home = yield* story(parse("/"))
      assert.strictEqual(follow(home, Router.Replace), "/now")
      const lost = yield* story(parse("/nowhere"))
      assert.strictEqual(follow(lost, Router.Replace), "/now")
    }),
  )

  it.effect("an old Settings › Alerts link opens Settings › Notifications", () =>
    Effect.gen(function* () {
      const old = yield* story(parse("/settings/alerts"))
      assert.strictEqual(follow(old, Router.Replace), "/settings/notifications")
    }),
  )

  it.effect("counts what needs the person from the fleet and chat together", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({ fleet: fleetOf(question("t1"), working("t2"), terminal("t3")) }),
      )
      s.send(AppMessage.LoadedAsks({ asks: [ask("a1", 0)], now: 0 }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 2)
      // Chat answered, so its threads are read too.
      s.resolve(LoadThreads, Component.noop)
      s.expectNone()
    }),
  )

  it.effect("filtering the Inbox by a label leaves the rail's count at the total", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.LoadedAsks({
          asks: [ask("a1", 0, { labels: ["pr-84"] }), ask("a2", 0), ask("a3", 0)],
          now: 0,
        }),
      )
      s.resolve(LoadThreads, Component.noop)
      s.send(AppMessage.FilteredInbox({ label: "pr-84", asker: null }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 1)
      assert.strictEqual(needsCount(shownWorld(s.model)), 3)
    }),
  )

  it.effect(
    "a toast for an agent's ask opens the Inbox on that agent's asks, and the filter lifts once they are answered",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        const of = (id: string, title: string, state: "open" | "answered" = "open") =>
          ask(id, 0, {
            bot: "",
            state,
            revision: state === "open" ? 1 : 2,
            agent: { address: title, title, source: "tool" },
          })
        s.send(AppMessage.LoadedAsks({ asks: [ask("b1", 0), of("t1a", "t1")], now: 0 }))
        s.resolve(LoadThreads, Component.noop)
        s.send(AppMessage.ChangedAsk({ ask: of("t1b", "t1"), now: 0 }))
        const toast = s.model.toasts.at(-1)!
        s.send(AppMessage.OpenedToast({ n: toast.n, ask: "t1b" }))
        assert.deepStrictEqual(s.model.inboxFilter, { asker: "t1" })
        assert.deepStrictEqual(
          waiting(shownWorld(s.model)).map((one) => (one.kind === "ask" ? one.ask.id : "")),
          ["t1a", "t1b"],
        )
        // Both answered: everything else shows, and a later ask of t1's does not bring the filter back.
        s.send(AppMessage.ChangedAsk({ ask: of("t1a", "t1", "answered"), now: 0 }))
        s.send(AppMessage.ChangedAsk({ ask: of("t1b", "t1", "answered"), now: 0 }))
        assert.strictEqual(inboxFilterOf(s.model), null)
        s.send(AppMessage.ChangedAsk({ ask: of("t1c", "t1"), now: 0 }))
        assert.strictEqual(s.model.inboxFilter, null)
        assert.strictEqual(waiting(shownWorld(s.model)).length, 2)
      }),
  )

  it.effect(
    "the Inbox opened on an agent's page shows that agent's asks; with none waiting, everything",
    () =>
      Effect.gen(function* () {
        const of = (id: string, title: string) =>
          ask(id, 0, { bot: "", agent: { address: title, title, source: "tool" } })
        const opened = function* (page: string) {
          const s = yield* story(agentRoute(page))
          s.send(
            AppMessage.ChangedFleet({
              fleet: fleetOf(working("t1"), working("t2"), working("t3")),
            }),
          )
          for (const one of [MarkSeen, LoadChanges, LoadTranscript])
            while (s.pending.some((run) => run.command.name === one.name))
              s.resolve(one, Component.noop)
          s.send(
            AppMessage.LoadedAsks({
              asks: [ask("b1", 0), of("t2a", "t2"), of("t1a", "t1")],
              now: 0,
            }),
          )
          s.resolve(LoadThreads, Component.noop)
          s.send(AppMessage.OpenedInbox())
          return s
        }
        const asked = yield* opened("t1")
        assert.deepStrictEqual(asked.model.inboxFilter, { asker: "t1" })
        assert.deepStrictEqual(
          waiting(shownWorld(asked.model)).map((one) => (one.kind === "ask" ? one.ask.id : "")),
          ["t1a"],
        )
        // On a page whose agent asked nothing, the Inbox opens on everything.
        const quiet = yield* opened("t3")
        assert.strictEqual(inboxFilterOf(quiet.model), null)
        assert.strictEqual(
          waiting(shownWorld(quiet.model)).filter((one) => one.kind === "ask").length,
          3,
        )
      }),
  )

  it.effect("the Inbox opened on a bot's page shows that bot's asks, as an agent's page does", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("kit", "threads"))
      s.send(
        AppMessage.LoadedAsks({
          asks: [
            ask("k1", 0, { bot: "kit" }),
            ask("o1", 0, { bot: "other" }),
            ask("t1a", 0, { bot: "", agent: { address: "t1", title: "t1", source: "tool" } }),
          ],
          now: 0,
        }),
      )
      s.resolve(LoadThreads, Component.noop)
      s.send(AppMessage.OpenedInbox())
      assert.deepStrictEqual(s.model.inboxFilter, { asker: "kit" })
      assert.deepStrictEqual(
        waiting(shownWorld(s.model)).map((one) => (one.kind === "ask" ? one.ask.id : "")),
        ["k1"],
      )
    }),
  )

  it.effect("⌘U goes to Now from another page, closing the Inbox", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("kit", "threads"))
      s.send(AppMessage.OpenedInbox())
      assert.strictEqual(s.model.inbox, true)
      s.send(AppMessage.PressedNowKey())
      assert.strictEqual(s.model.inbox, false)
      assert.strictEqual(follow(s), "/now")
    }),
  )

  it.effect("x drops the focused ask; the notice's Undo, or ⌘Z, brings it back", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.LoadedAsks({ asks: [ask("a1", 0)], now: 0 }))
      s.resolve(LoadThreads, Component.noop)
      s.send(AppMessage.PressedDrop())
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === DropAskNow.name)?.command.args,
        { id: "a1" },
      )
      // Gone from the Inbox at once, with an Undo at the foot.
      assert.strictEqual(waiting(shownWorld(s.model)).length, 0)
      assert.strictEqual(s.model.notice?.reopen, "a1")
      const until = new Date(Date.now() + 60_000).toISOString()
      const dropped = ask("a1", 0, { state: "dropped", reopen_until: until, revision: 2 })
      s.resolve(DropAskNow, AppMessage.SettledDrop({ ask: dropped }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 0)
      assert.strictEqual(s.model.lastDrop?.ask, "a1")
      s.send(AppMessage.ClickedUndo())
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === ReopenAskNow.name)?.command.args,
        { id: "a1" },
      )
      s.resolve(ReopenAskNow, AppMessage.SettledAsk({ ask: ask("a1", 0, { revision: 3 }) }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 1)
      // Dropped again, then ⌘Z.
      s.send(AppMessage.DroppedAsk({ ask: "a1" }))
      s.resolve(DropAskNow, AppMessage.SettledDrop({ ask: { ...dropped, revision: 4 } }))
      s.send(AppMessage.PressedUndoDrop())
      s.expectHas(ReopenAskNow)
      s.resolve(ReopenAskNow, AppMessage.SettledAsk({ ask: ask("a1", 0, { revision: 5 }) }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 1)
      assert.strictEqual(s.model.lastDrop, null)
    }),
  )

  it.effect("a bot that is down is in the Inbox until it is back, stopped or held", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const luna = {
        name: "luna",
        folder: "/bots/luna",
        machine: null,
        model: null,
        channel: null,
        channels: [],
        args: [],
        ownMcpOnly: true,
        profile: null,
        autostart: true,
        held: false,
        terminal: null,
        status: null,
        health: { state: "gone", reason: "no terminal", since: null, down: true },
      }
      s.send(AppMessage.LoadedBots({ bots: [luna] as never }))
      assert.deepStrictEqual(
        waiting(shownWorld(s.model)).map((one) => one.kind),
        ["bot"],
      )
      s.send(
        AppMessage.LoadedBots({
          bots: [{ ...luna, hold: { until: null, reason: "migration" } }] as never,
        }),
      )
      assert.strictEqual(waiting(shownWorld(s.model)).length, 0)
    }),
  )

  it.effect(
    "answers a question from its card, hides it at once, and brings it back on a refusal",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(question("t1")) }))
        s.send(AppMessage.AnsweredQuestion({ id: "t1", choice: 2 }))
        const run = s.pending.find((one) => one.command.name === AnswerQuestion.name)
        assert.deepStrictEqual(run?.command.args, {
          terminal: "t1",
          choice: 2,
          expect: "answer: Keep POST /api/host? (Keep it · Remove it)",
        })
        assert.strictEqual(waiting(shownWorld(s.model)).length, 0)
        // Out of the Inbox, but its status is still herdr-core's: blocked, not a guessed "working".
        assert.strictEqual(shownWorld(s.model).terminals[0]?.status?.state, "blocked")
        s.resolve(
          AnswerQuestion,
          AppMessage.FailedAnswer({
            terminal: "t1",
            reason: "that question is no longer on screen",
          }),
        )
        assert.strictEqual(waiting(shownWorld(s.model)).length, 1)
        assert.strictEqual(s.model.notice?.error, true)
      }),
  )

  it.effect(
    "keys on Now answer the focused card: y allows a permission, d on a trust dialog closes",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        const bash = terminal("t1", {
          labels: lassos,
          status: { state: "blocked", kind: "permission", msg: "Bash(rm -rf build)" },
          statusMs: 1,
        })
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(bash) }))
        s.send(AppMessage.PressedYes())
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === AnswerPermission.name)?.command.args,
          {
            terminal: "t1",
            allow: true,
            expect: "Bash(rm -rf build)",
          },
        )
        // The server cannot answer permissions yet: the card comes back with a line that says so.
        s.resolve(
          AnswerPermission,
          AppMessage.FailedAnswer({ terminal: "t1", reason: "not available yet" }),
        )
        assert.match(s.model.notice?.text ?? "", /not available yet/)

        const trust = terminal("t2", {
          labels: lassos,
          status: { state: "blocked", kind: "permission", msg: "trust this folder" },
          statusMs: 1,
        })
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(trust) }))
        s.send(AppMessage.PressedYes())
        s.expectHas(TrustFolder)
        s.resolve(TrustFolder, Component.noop)
      }),
  )

  it.effect("an API-credits agent is stopped only while herdr-core says it works", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t5"))
      const settle = () => {
        while (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
      }
      const sdk = (status: Fleet["terminals"][number]["status"]) =>
        terminal("t5", {
          labels: { "lasso.kind": "agent", "lasso.harness": "claude-sdk", "lasso.sdk": "abc" },
          status,
        })
      s.send(
        AppMessage.ChangedFleet({ fleet: fleetOf(sdk({ state: "done", kind: null, msg: null })) }),
      )
      settle()
      // Its runner's stream saying busy is no status: herdr-core's word decides.
      s.send(
        AppMessage.LoadedSdkStream({
          address: "t5",
          from: 0,
          next: 10,
          busy: true,
          error: null,
          events: [],
        }),
      )
      s.send(AppMessage.InterruptedAgent({ id: "t5" }))
      assert.isFalse(s.pending.some((run) => run.command.name === InterruptTerminal.name))
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(sdk({ state: "working", kind: null, msg: null })),
        }),
      )
      settle()
      s.send(AppMessage.InterruptedAgent({ id: "t5" }))
      s.expectHas(InterruptTerminal)
      s.resolve(InterruptTerminal, Component.noop)
    }),
  )

  it.effect(
    "an API-credits agent's reply streams in while its chat shows, then gives way to the transcript",
    () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t5"))
        s.send(
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t5", {
                labels: {
                  "lasso.kind": "agent",
                  "lasso.harness": "claude-sdk",
                  "lasso.sdk": "abc123def",
                },
              }),
            ),
          }),
        )
        while (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        s.send(AppMessage.TickedSdkStream())
        const load = s.pending.find((run) => run.command.name === LoadSdkStream.name)!
        assert.deepStrictEqual(load.command.args, { address: "t5", after: 0 })
        s.resolve(
          LoadSdkStream,
          AppMessage.LoadedSdkStream({
            address: "t5",
            from: 0,
            next: 120,
            busy: true,
            error: null,
            events: [
              {
                type: "stream_event",
                parent_tool_use_id: null,
                event: { type: "content_block_start", content_block: { type: "text", text: "" } },
              },
              {
                type: "stream_event",
                parent_tool_use_id: null,
                event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } },
              },
            ],
          }),
        )
        assert.deepStrictEqual(s.model.sdkLive["t5"]?.blocks, [{ kind: "text", text: "Hi" }])
        // A read from an offset that moved on is a repeat.
        s.send(
          AppMessage.LoadedSdkStream({
            address: "t5",
            from: 0,
            next: 120,
            busy: true,
            error: null,
            events: [],
          }),
        )
        assert.strictEqual(s.model.sdkLive["t5"]?.next, 120)
        s.send(
          AppMessage.LoadedSdkStream({
            address: "t5",
            from: 120,
            next: 160,
            busy: false,
            error: null,
            events: [{ type: "assistant", parent_tool_use_id: null }],
          }),
        )
        assert.deepStrictEqual(s.model.sdkLive["t5"]?.blocks, [])
        while (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
      }),
  )

  it.effect("a group's fold is kept on the server like a section's", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ToggledRailSection({ section: "group:terminals:lasso · box" }))
      assert.strictEqual(s.model.folded["group:terminals:lasso · box"], true)
      const save = s.pending.find((run) => run.command.name === SaveUiState.name)!
      assert.deepStrictEqual(save.command.args, {
        folded: { "group:terminals:lasso · box": true },
      })
      s.resolve(SaveUiState, Component.noop)
    }),
  )

  it.effect(
    "the sidebar is read once at load; another tab's change never moves it here, and a gesture here saves for this agent alone",
    () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        // The first read applied lasso's (none here: an agent's starts closed, 380px wide).
        assert.strictEqual(pageOpen(s.model, "t1"), false)
        // Another tab opened it and widened it: a later read changes nothing on this page.
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: null,
            sidebar: { width: 900 },
            sidebars: { t1: { open: true, tab: "changes" } },
          }),
        )
        assert.deepStrictEqual(
          {
            open: pageOpen(s.model, "t1"),
            width: s.model.sidebar.width,
            tab: agentTabOf(s.model, "t1"),
          },
          { open: false, width: 380, tab: "files" },
        )
        // This page's own toggle wins and is kept, for this agent and no other.
        s.send(AppMessage.ToggledSidebar())
        assert.strictEqual(pageOpen(s.model, "t1"), true)
        assert.strictEqual(pageOpen(s.model, "t2"), false)
        const save = s.pending.find((run) => run.command.name === SavePageSidebar.name)!
        assert.deepStrictEqual(save.command.args, { page: "t1", change: { open: true } })
        s.resolve(SavePageSidebar, AppMessage.SavedSidebar({ ok: true }))
      }),
  )

  it.effect("a file an agent asks to show opens that agent's sidebar, and no other agent's", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(working("t1"), working("t2")) }))
      const settle = () => {
        for (const one of [MarkSeen, LoadChanges, LoadTranscript])
          while (s.pending.some((run) => run.command.name === one.name))
            s.resolve(one, Component.noop)
      }
      settle()
      // The agent on screen has its sidebar closed, as every agent starts.
      assert.strictEqual(pageOpen(s.model, "t1"), false)
      assert.strictEqual(pageOpen(s.model, "t2"), false)
      // Another agent shows a file: its own sidebar opens on it, kept by lasso; this one stays closed.
      s.send(
        AppMessage.AskedOpenFile({
          seq: 1,
          path: "/work/app/report.md",
          host: null,
          line: 12,
          terminal: "t2",
        }),
      )
      assert.strictEqual(pageOpen(s.model, "t1"), false)
      assert.strictEqual(pageOpen(s.model, "t2"), true)
      assert.strictEqual(agentTabOf(s.model, "t2"), "files")
      assert.strictEqual(s.model.sidebars["t2"]?.file?.path, "/work/app/report.md")
      assert.strictEqual(s.model.sidebars["t1"]?.file, undefined)
      const save = s.pending.find((run) => run.command.name === SavePageSidebar.name)!
      assert.deepStrictEqual(save.command.args, {
        page: "t2",
        change: { open: true, tab: "files", file: { path: "/work/app/report.md", line: 12 } },
      })
      s.resolve(SavePageSidebar, AppMessage.SavedSidebar({ ok: true }))
      // Going to that agent finds it open on the file; coming back finds this one still closed.
      s.send(AppMessage.ChangedRoute({ route: agentRoute("t2") }))
      settle()
      assert.strictEqual(pageOpen(s.model, "t2"), true)
      s.send(AppMessage.ChangedRoute({ route: agentRoute("t1") }))
      settle()
      assert.strictEqual(pageOpen(s.model, "t1"), false)
      // A file the person opens in its Files is that agent's too.
      s.send(AppMessage.ShowedSidebarFile({ id: "t1", path: "/work/app/a.ts" }))
      assert.strictEqual(s.model.sidebars["t1"]?.file?.path, "/work/app/a.ts")
      assert.strictEqual(s.model.sidebars["t2"]?.file?.path, "/work/app/report.md")
      assert.strictEqual(pageOpen(s.model, "t1"), false)
      s.resolve(SavePageSidebar, AppMessage.SavedSidebar({ ok: true }))
    }),
  )

  it.effect("a file a bot asks to show opens on its own page's Files", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("stub", "threads"))
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(bot("stub", "t5", terminal("t5", { program: "claude" }))),
        }),
      )
      s.send(
        AppMessage.AskedOpenFile({
          seq: 1,
          path: "/home/you/bots/stub/report.md",
          host: null,
          line: null,
          terminal: "t5",
        }),
      )
      // The bot's page is `bot:stub`, never its terminal's id, and it is on screen: no notice.
      assert.strictEqual(s.model.sidebars["bot:stub"]?.file?.path, "/home/you/bots/stub/report.md")
      assert.strictEqual(s.model.sidebars["t5"], undefined)
      assert.strictEqual(s.model.notice?.text, undefined)
      const save = s.pending.find((run) => run.command.name === SavePageSidebar.name)!
      assert.deepStrictEqual(save.command.args, {
        page: "bot:stub",
        change: {
          open: true,
          tab: "files",
          file: { path: "/home/you/bots/stub/report.md", line: null },
        },
      })
      s.resolve(SavePageSidebar, AppMessage.SavedSidebar({ ok: true }))
      // Away from its page, a notice offers to go there.
      s.send(AppMessage.ChangedRoute({ route: nowRoute }))
      s.send(
        AppMessage.AskedOpenFile({
          seq: 2,
          path: "/home/you/bots/stub/b.md",
          host: null,
          line: null,
          terminal: "t5",
        }),
      )
      assert.strictEqual(s.model.notice?.text, "stub opened b.md")
      assert.strictEqual(s.model.notice?.open, "t5")
      s.resolve(SavePageSidebar, AppMessage.SavedSidebar({ ok: true }))
    }),
  )

  it.effect("a page loading reads the sidebar lasso kept", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, { route: nowRoute, now: 0 })
      s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
        .resolve(LoadAsks, AppMessage.LostAsks({ absent: true }))
        .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
        .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
        .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
        .resolve(
          LoadUiState,
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: null,
            sidebar: { width: 520 },
            sidebars: {
              t1: { open: true, tab: "files", file: { path: "/work/app/a.md", line: 3 } },
              "bot:stub": { tab: "files" },
            },
          }),
        )
        .resolve(LoadModels, Component.noop)
        .resolve(LoadProviders, Component.noop)
        .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
        .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
        .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
        .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
      if (s.pending.some((run) => run.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
      assert.deepStrictEqual(s.model.sidebar, { width: 520 })
      // Each page's own, over what a page with nothing kept starts from.
      assert.strictEqual(pageOpen(s.model, "t1"), true)
      assert.strictEqual(agentTabOf(s.model, "t1"), "files")
      assert.strictEqual(s.model.sidebars["t1"]?.file?.path, "/work/app/a.md")
      assert.strictEqual(s.model.sidebars["t1"]?.file?.line, 3)
      assert.strictEqual(pageOpen(s.model, "t9"), false)
      assert.strictEqual(agentTabOf(s.model, "t9"), "files")
      // A bot that kept nothing starts closed too: its threads are the rail's.
      assert.strictEqual(pageOpen(s.model, botPage("other")), false)
    }),
  )

  it.effect("a terminal group's right click closes all its terminals, held for one Undo", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t2"), terminal("t3")) }),
      )
      const target = groupMenuTarget("lasso · box", ["t1", "t2"])
      s.send(AppMessage.OpenedMenu({ target, x: 10, y: 10 }))
      s.send(AppMessage.ChoseMenu({ target, id: "close-all" })).keepPending(Hold)
      assert.deepStrictEqual(
        shownWorld(s.model).terminals.map((one) => one.address),
        ["t3"],
      )
      assert.strictEqual(s.model.notice?.text, "Closed 2 terminals in lasso · box.")
      assert.strictEqual(s.model.menu, null)
      s.send(AppMessage.ClickedUndo())
      assert.strictEqual(shownWorld(s.model).terminals.length, 3)
      // The holds run out with nothing held: nothing is closed.
      for (const run of s.pending.filter((one) => one.command.name === Hold.name))
        s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
      s.expectNone()
    }),
  )

  describe("a split that turned the terminals the other way", () => {
    // An agent with three child terminals, tabbed beside it as a wide screen puts them.
    const kid = (address: string, createdMs: number) =>
      terminal(address, { program: "zsh", createdMs, labels: { "lasso.parent": "t1" } })
    const kids = [kid("t2", 1), kid("t3", 2), kid("t4", 3)]
    const shell = kid("t5", 4)
    const split = (s: Effect.Success<ReturnType<typeof story>>, target: string, id: string) => {
      s.send(AppMessage.OpenedMenu({ target, x: 10, y: 10 }))
      s.send(AppMessage.ChoseMenu({ target, id }))
      s.resolve(
        StartTerminal,
        AppMessage.Started({ address: "t5", title: "shell", open: false, parent: "t1" }),
      )
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids, shell) }))
    }

    it.effect("turns them back when its shell is closed (the Split button's right click)", () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
        s.resolve(LoadChanges, Component.noop)
        assert.isUndefined(s.model.splits["t1"]?.orientation)
        // The same menu opens from the agent's header and from a child's strip.
        split(s, "split:t1", "below")
        assert.strictEqual(s.model.splits["t1"]?.orientation, "below")
        s.send(AppMessage.ClosedChild({ address: "t5" })).keepPending(Hold)
        // Beside again, by the width as before; nothing left to undo.
        assert.isUndefined(s.model.splits["t1"]?.orientation)
        assert.isUndefined(s.model.splits["t1"]?.flipped)
        s.send(AppMessage.ClickedUndo())
        for (const run of s.pending.filter((one) => one.command.name === Hold.name))
          s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
      }),
    )

    it.effect(
      "turns them back the way the person chose when its shell exits (the header's menu)",
      () =>
        Effect.gen(function* () {
          const s = yield* story(agentRoute("t1"))
          s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
          s.resolve(LoadChanges, Component.noop)
          s.send(AppMessage.FlippedSplit({ id: "t1", orientation: "beside" }))
          split(s, "agent:t1", "split:below")
          assert.strictEqual(s.model.splits["t1"]?.orientation, "below")
          // The shell left (exit, ctrl+d): the fleet no longer has it.
          s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
          assert.strictEqual(s.model.splits["t1"]?.orientation, "beside")
          assert.isUndefined(s.model.splits["t1"]?.flipped)
        }),
    )

    it.effect("a pane's + adds a tab to it; its split adds a pane of its own after it", () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
        s.resolve(LoadChanges, Component.noop)
        // The three are tabs of one pane; its + starts a shell there.
        s.send(AppMessage.ClickedSplit({ id: "t1", group: 0, as: "tab" }))
        s.resolve(
          StartTerminal,
          AppMessage.Started({ address: "t5", title: "shell", open: false, parent: "t1" }),
        )
        assert.deepStrictEqual(s.model.splits["t1"]?.groups, [
          { kids: ["t2", "t3", "t4", "t5"], on: "t5" },
        ])
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids, shell) }))
        // The split button starts one in a pane below it.
        s.send(AppMessage.ClickedSplit({ id: "t1", group: 0, as: "split" }))
        s.resolve(
          StartTerminal,
          AppMessage.Started({ address: "t6", title: "shell", open: false, parent: "t1" }),
        )
        assert.deepStrictEqual(s.model.splits["t1"]?.groups, [
          { kids: ["t2", "t3", "t4", "t5"], on: "t5" },
          { kids: ["t6"], on: "t6" },
        ])
        assert.isUndefined(s.model.splits["t1"]?.adding)
        s.send(AppMessage.PickedSplitTab({ id: "t1", address: "t3" }))
        assert.strictEqual(s.model.splits["t1"]?.groups?.[0]?.on, "t3")
      }),
    )

    it.effect("a tab's right click closes its terminal, held for its Undo", () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
        s.resolve(LoadChanges, Component.noop)
        const target = "pane-tab:t3"
        s.send(AppMessage.OpenedMenu({ target, x: 10, y: 10 }))
        s.send(AppMessage.ChoseMenu({ target, id: "close" })).keepPending(Hold)
        assert.strictEqual(s.model.notice?.text, "Closed t3.")
        assert.strictEqual(s.model.menu, null)
        assert.isFalse(shownWorld(s.model).terminals.some((one) => one.address === "t3"))
        s.send(AppMessage.ClickedUndo())
        for (const run of s.pending.filter((one) => one.command.name === Hold.name))
          s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
      }),
    )

    it.effect("a tab's right click renames its terminal", () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
        s.resolve(LoadChanges, Component.noop)
        const target = "pane-tab:t3"
        s.send(AppMessage.OpenedMenu({ target, x: 10, y: 10 }))
        s.send(AppMessage.ChoseMenu({ target, id: "rename" }))
        assert.deepStrictEqual(s.model.renaming, { id: "child:t3", draft: "t3" })
        s.send(AppMessage.TypedRename({ text: "logs" }))
        s.send(AppMessage.SubmittedRename())
        assert.deepInclude(
          s.pending.find((one) => one.command.name === RenameTerminal.name)?.command.args as object,
          { terminal: "t3", title: "logs" },
        )
        s.resolve(RenameTerminal, AppMessage.Noticed({ text: "Renamed to logs" }))
        assert.isNull(s.model.renaming)
      }),
    )

    it.effect("leaves the way alone for another child's close, or a split the same way", () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
        s.resolve(LoadChanges, Component.noop)
        split(s, "split:t1", "beside")
        assert.isUndefined(s.model.splits["t1"]?.flipped)
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
        split(s, "split:t1", "below")
        s.send(AppMessage.ClosedChild({ address: "t2" })).keepPending(Hold)
        assert.strictEqual(s.model.splits["t1"]?.orientation, "below")
        // Chosen outright, the way stays even once the shell goes.
        s.send(AppMessage.FlippedSplit({ id: "t1", orientation: "below" }))
        s.send(AppMessage.ClosedChild({ address: "t5" })).keepPending(Hold)
        assert.strictEqual(s.model.splits["t1"]?.orientation, "below")
        s.send(AppMessage.ClickedUndo())
        for (const run of s.pending.filter((one) => one.command.name === Hold.name))
          s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
        // t2's Undo had run out by then: its close goes.
        s.resolve(CloseTerminal, AppMessage.ClosedTerminal({ title: "t2", kept: null }))
      }),
    )
  })

  it.effect("holds a close for its Undo, and sends it only when the Undo runs out", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5, { labels: lassos })) }))
      // Close always asks first; nothing goes until it is confirmed.
      s.send(AppMessage.ClickedClose({ id: "t1" }))
      assert.strictEqual(s.model.confirm, "t1")
      assert.strictEqual(shownWorld(s.model).terminals.length, 1)
      s.send(AppMessage.ConfirmedClose({ id: "t1" })).keepPending(Hold)
      // Gone from the screen at once, with an Undo.
      assert.strictEqual(shownWorld(s.model).terminals.length, 0)
      assert.strictEqual(s.model.notice?.undo.length, 1)
      const hold = s.pending.find((run) => run.command.name === Hold.name)!
      assert.strictEqual((hold.command.args as { ms: number }).ms, holdMs)
      s.send(AppMessage.ClickedUndo())
      assert.strictEqual(shownWorld(s.model).terminals.length, 1)
      // The hold runs out with nothing held: nothing is sent.
      s.resolve(Hold, AppMessage.ElapsedHold({ id: (hold.command.args as { id: number }).id }))
      s.expectNone()

      s.send(AppMessage.ClickedClose({ id: "t1" }))
      s.send(AppMessage.ConfirmedClose({ id: "t1" }))
      const again = s.pending.find((run) => run.command.name === Hold.name)!
      s.resolve(Hold, AppMessage.ElapsedHold({ id: (again.command.args as { id: number }).id }))
      s.resolve(
        CloseTerminal,
        AppMessage.ClosedTerminal({ title: "t1", kept: "it holds 2 commits" }),
      )
      assert.strictEqual(s.model.notice?.text, "Worktree kept: it holds 2 commits")
    }),
  )

  it.effect("an agent being archived takes its asks out of the Inbox and its count at once", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(terminal("t1", { labels: lassos }), terminal("t2", { labels: lassos })),
        }),
      )
      const of = (id: string, address: string) =>
        ask(id, 0, { bot: "", agent: { address, title: address, source: "tool" } })
      s.send(AppMessage.LoadedAsks({ asks: [of("a1", "t1"), of("a2", "t2")], now: 0 }))
      s.resolve(LoadThreads, Component.noop)
      assert.strictEqual(waiting(shownWorld(s.model)).length, 2)
      s.send(AppMessage.ClickedPark({ id: "t1" }))
      assert.deepStrictEqual(
        waiting(shownWorld(s.model)).map((one) => (one.kind === "ask" ? one.ask.id : "")),
        ["a2"],
      )
      // Still gone while lasso archives it, before chat says the ask is withdrawn.
      s.resolve(Hold, AppMessage.ElapsedHold({ id: 1 }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 1)
      s.resolve(ParkTerminal, AppMessage.ParkedTerminal()).resolve(LoadParked, Component.noop)
    }),
  )

  it.effect("parks all quiet agents as one held action each", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t1", { labels: lassos }),
            terminal("t2", { labels: lassos }),
            terminal("t3"),
          ),
        }),
      )
      s.send(AppMessage.ClickedParkAllQuiet())
      assert.strictEqual(s.model.notice?.text, "Archived 2 agents. Resume them from Done.")
      const holds = s.pending.filter((run) => run.command.name === Hold.name)
      assert.strictEqual(holds.length, 2)
      for (const run of holds)
        s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
      assert.strictEqual(
        s.pending.filter((run) => run.command.name === ParkTerminal.name).length,
        2,
      )
      s.resolve(ParkTerminal, AppMessage.ParkedTerminal()).resolve(LoadParked, Component.noop)
      s.resolve(ParkTerminal, AppMessage.ParkedTerminal()).resolve(LoadParked, Component.noop)
    }),
  )

  it.effect("opening a done agent reads its kept session, with no terminal to ask", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedRoute({ route: parkedRoute(3) }))
      assert.deepInclude(
        s.pending.find((one) => one.command.name === LoadTranscript.name)?.command.args as object,
        { address: "parked:3", after: "" },
      )
      s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "parked:3", absent: false }))
      // A read that failed is tried again while its page shows.
      s.send(AppMessage.TickedTranscript())
      s.expectHas(LoadTranscript)
      s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "parked:3", absent: true }))
      s.expectNone()
    }),
  )

  it.effect("a page opened on a done agent reads its kept session at once", () =>
    Effect.gen(function* () {
      const s = yield* story(parkedRoute(3))
      assert.deepInclude(
        s.pending.find((one) => one.command.name === LoadTranscript.name)?.command.args as object,
        { address: "parked:3", after: "" },
      )
      s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "parked:3", absent: true }))
      s.expectNone()
    }),
  )

  it.effect("opening an agent marks its turn seen, reads its changes and its session", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5)) }))
      s.send(AppMessage.ChangedRoute({ route: agentRoute("t1") }))
      s.expectHas(MarkSeen).expectHas(LoadChanges).expectHas(LoadTranscript)
      // With no transcript endpoint, the agent shows its terminal.
      s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: true }))
      assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "terminal")
      s.resolve(MarkSeen, AppMessage.MarkedSeen({ terminal: "t1", turn: 1, seen: { t1: 1 } }))
      s.resolve(LoadChanges, Component.noop)
      s.expectNone()
    }),
  )

  it.effect("a chat opens on its newest page and reads back from its top, keeping the newest", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(working("t1")) }))
      s.send(
        AppMessage.LoadedTranscript({
          address: "t1",
          records: [{ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } }],
          cursor: "s:451",
          from: "",
          older: "s:252",
        }),
      )
      assert.strictEqual(s.model.world.transcripts.t1?.older, "s:252")
      s.send(AppMessage.ReachedChatTop({ address: "t1" })).expectExact(LoadOlderTranscript)
      assert.deepStrictEqual(s.pending[0]?.command.args, { address: "t1", before: "s:252" })
      // While that page is on its way the chat says so, and asks for nothing more.
      assert.strictEqual(s.model.world.transcripts.t1?.loadingOlder, true)
      s.resolve(
        LoadOlderTranscript,
        AppMessage.LoadedOlderTranscript({
          address: "t1",
          before: "s:252",
          records: [{ type: "user", message: { role: "user", content: "Fix it" } }],
          older: null,
          failed: false,
        }),
      )
      const held = s.model.world.transcripts.t1!
      assert.strictEqual(held.records.length, 2)
      assert.deepStrictEqual(held.records[0], {
        type: "user",
        message: { role: "user", content: "Fix it" },
      })
      assert.strictEqual(held.older, null)
      assert.strictEqual(held.cursor, "s:451")
      s.send(AppMessage.ReachedChatTop({ address: "t1" }))
      s.expectNone()
    }),
  )

  it.effect("reading back goes on by itself until the oldest turn's start is shown", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(working("t1")) }))
      const work = (id: string) => ({
        type: "assistant",
        message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] },
      })
      s.send(
        AppMessage.LoadedTranscript({
          address: "t1",
          records: [work("c3")],
          cursor: "s:900",
          from: "",
          older: "s:700",
        }),
      )
      s.send(AppMessage.ReachedChatTop({ address: "t1" })).expectExact(LoadOlderTranscript)
      // A page of more work in the same turn: nothing new to see, so the next is asked for.
      s.resolve(
        LoadOlderTranscript,
        AppMessage.LoadedOlderTranscript({
          address: "t1",
          before: "s:700",
          records: [work("c2")],
          older: "s:500",
          failed: false,
        }),
      ).expectExact(LoadOlderTranscript)
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, { address: "t1", before: "s:500" })
      assert.strictEqual(s.model.world.transcripts.t1?.loadingOlder, true)
      // The page with the turn's ask: it shows, and reading back stops there.
      s.resolve(
        LoadOlderTranscript,
        AppMessage.LoadedOlderTranscript({
          address: "t1",
          before: "s:500",
          records: [
            { type: "user", message: { role: "user", content: "Tidy the repo" } },
            work("c1"),
          ],
          older: "s:300",
          failed: false,
        }),
      )
      s.expectNone()
      assert.strictEqual(s.model.world.transcripts.t1?.loadingOlder, false)
      assert.strictEqual(s.model.world.transcripts.t1?.older, "s:300")
    }),
  )

  it.effect(
    "an agent on its Chat whose Claude Code was closed (ctrl+c) shows the shell left in its terminal",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { program: "claude" })) }))
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: "priority",
            agentView: { t1: "chat" },
          }),
        )
        s.send(AppMessage.ChangedRoute({ route: agentRoute("t1") }))
          .keepPending(MarkSeen)
          .keepPending(LoadChanges)
          .keepPending(LoadTranscript)
        assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "chat")
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { program: "bash" })) }))
        s.expectHas(SaveAgentView)
        s.resolve(MarkSeen, AppMessage.MarkedSeen({ terminal: "t1", turn: 0, seen: { t1: 0 } }))
        s.resolve(LoadChanges, Component.noop)
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: true }))
        s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id: "t1", ok: true }))
        assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "terminal")
      }),
  )

  it.effect(
    "each agent's Chat or Terminal is lasso's: restored on load, kept on a switch, not undone by a poll",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { program: "claude" })) }))
        const t1 = () => s.model.world.terminals[0]!
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: "priority",
            agentView: { t1: "chat" },
          }),
        )
        assert.strictEqual(viewOf(s.model, t1()), "chat")
        s.send(AppMessage.ToggledAgentView({ id: "t1", view: "terminal" })).keepPending(
          SaveAgentView,
        )
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, { id: "t1", view: "terminal" })
        // A poll that read lasso before the switch reached it leaves the switch alone.
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: "priority",
            agentView: { t1: "chat" },
          }),
        )
        assert.strictEqual(viewOf(s.model, t1()), "terminal")
        s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id: "t1", ok: true }))
        // Kept: lasso's word holds again, for this tab and every other.
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: "priority",
            agentView: { t1: "terminal" },
          }),
        )
        assert.strictEqual(viewOf(s.model, t1()), "terminal")
      }),
  )

  it.effect(
    "a bot's Chat or Terminal is kept by lasso: a bare link opens the last pick, ⌘⇧J switches it",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.ChangedRoute({ route: botRoute("jessica", "terminal") })).keepPending(
          SaveAgentView,
        )
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          id: "bot:jessica",
          view: "terminal",
        })
        s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id: "bot:jessica", ok: true }))
        // Back to the bot from the rail, Now or the palette: its Terminal again.
        s.send(AppMessage.ChangedRoute({ route: botRoute("jessica") }))
        assert.strictEqual(follow(s, Router.Replace), "/bot/jessica/terminal")
        s.expectNone()
        // ⌘⇧J on a bot's page goes to its Chat, and that is kept in turn.
        s.send(AppMessage.PressedAgentView())
        s.resolve(Router.Push, "navigated")
        s.send(AppMessage.ChangedRoute({ route: botRoute("jessica", "threads") })).keepPending(
          SaveAgentView,
        )
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, { id: "bot:jessica", view: "chat" })
        s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id: "bot:jessica", ok: true }))
      }),
  )

  it.effect("a phone keeps no Chat or Terminal pick: the desktop's stays as it was", () =>
    Effect.gen(function* () {
      const s = yield* story(undefined, {}, { t1: "terminal", "bot:jessica": "terminal" })
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { program: "claude" })) }))
      s.send(AppMessage.ChangedNarrow({ narrow: true }))
      s.send(AppMessage.ToggledAgentView({ id: "t1", view: "chat" }))
      s.send(AppMessage.ChangedRoute({ route: botRoute("jessica", "threads") }))
      s.expectNone()
      assert.deepStrictEqual(s.model.agentView, { t1: "terminal", "bot:jessica": "terminal" })
    }),
  )

  it.effect(
    "a bot opened with no tab before lasso's kept views arrive moves to its kept view when they do",
    () =>
      Effect.gen(function* () {
        const s = yield* story(botRoute("jessica"), {}, { "bot:jessica": "terminal" })
        assert.strictEqual(follow(s, Router.Replace), "/bot/jessica/terminal")
        s.expectNone()
      }),
  )

  it.effect("reads a session page by page into its chat", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(working("t1")) }))
      s.send(
        AppMessage.LoadedTranscript({
          address: "t1",
          records: [{ type: "user", message: { role: "user", content: "Fix it" } }],
          cursor: "1",
          from: "",
        }),
      )
      s.send(
        AppMessage.LoadedTranscript({
          address: "t1",
          records: [{ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } }],
          cursor: "2",
          from: "1",
        }),
      )
      // A page from an old cursor is a repeat and is dropped.
      s.send(
        AppMessage.LoadedTranscript({
          address: "t1",
          records: [{ type: "user", message: { content: "x" } }],
          cursor: "9",
          from: "1",
        }),
      )
      assert.deepStrictEqual(
        s.model.world.transcripts.t1?.events.map((event) => event.text),
        ["Fix it", "Done."],
      )
      assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "terminal")
      // A phone opens it on its Chat; a desktop on its Terminal.
      s.send(AppMessage.ChangedNarrow({ narrow: true }))
      assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "chat")
    }),
  )

  it.effect("an omp agent has a chat as a Claude Code one does, the only view on a phone", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const omp = done("t5", 5, {
        program: "omp",
        labels: { "lasso.kind": "agent", "lasso.harness": "omp" },
      })
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(omp) }))
      const shown = s.model.world.terminals[0]!
      assert.isTrue(hasClaudeSession(shown))
      assert.strictEqual(viewOf(s.model, shown), "terminal")
      s.send(AppMessage.ChangedNarrow({ narrow: true }))
      assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "chat")
    }),
  )

  it.effect("starts an agent from the dialog and closes it once the server answers", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf() }))
      s.send(AppMessage.OpenedCreator({ kind: "git", path: "" }))
      s.resolve(LoadProjects, Component.noop).resolve(LoadMachines, Component.noop)
      const created = AppMessage.CreatedAgent({
        kind: "git",
        title: "Fix login",
        prompt: "Fix login",
        project: "app",
        cwd: "/w/app",
        branch: "you/fix-login-ab12",
        base: "origin/main",
        worktree: true,
        machine: "devbox",
        profile: "",
        command: "",
        prefix: "you",
        pickedProfile: "",
        browser: "",
        harness: "claude",
        model: "",
        effort: "",
        preset: "",
        planMode: false,
        archiveWhenFinished: false,
        autoTitle: null,
        named: false,
        extraArgs: "",
        attachments: [],
        openAfter: true,
      })
      s.send(created)
      assert.strictEqual(s.model.creator.busy, true)
      const run = s.pending.find((one) => one.command.name === StartAgent.name)
      assert.deepInclude(run?.command.args as object, {
        cwd: "/w/app",
        prompt: "Fix login",
        worktree: true,
        title: "Fix login",
        machine: null,
        profile: null,
        branch: "you/fix-login-ab12",
        base: "origin/main",
        scratch: false,
        // Auto-titled (Settings' default): the title is only shown here, never sent,
        // so the server names it from its prompt.
        named: false,
        // Claude Code paints its session for the scheme this screen shows.
        scheme: "dark",
      })
      s.resolve(StartAgent, AppMessage.FailedStart({ reason: "the prompt is empty" }))
      assert.strictEqual(s.model.creator.problem, "the prompt is empty")
      assert.strictEqual(s.model.creator.open, true)
      // A refused Create saves nothing; one that starts saves its picks as lasso's defaults.
      assert.isUndefined(s.pending.find((one) => one.command.name === SaveAgentDefaults.name))
      s.send(created)
      s.resolve(StartAgent, AppMessage.Started({ address: "t9", title: "Fix login", open: false }))
      assert.strictEqual(s.model.creator.open, false)
      // It opens what it made, so no notice repeats it over the page.
      assert.strictEqual(s.model.notice?.text, undefined)
      assert.deepStrictEqual(
        s.pending.find((one) => one.command.name === SaveAgentDefaults.name)?.command.args,
        {
          change: {
            kind: "git",
            machine: null,
            profile: null,
            harness: "claude",
            extraArgs: null,
            claudeModel: null,
            claudeEffort: null,
            project: "/w/app",
            for_project: "/w/app",
            base: "origin/main",
            prefix: "you",
          },
        },
      )
      s.resolve(SaveAgentDefaults, Component.noop)
      // Its prompt went with it: lasso's draft of it is cleared.
      assert.deepStrictEqual(
        s.pending.find((one) => one.command.name === SaveDraft.name)?.command.args,
        { draft: "" },
      )
      s.resolve(SaveDraft, Component.noop)
      assert.strictEqual(s.model.lastKind, "git")
      // It goes to the agent it made, as a new history entry, which shows Starting until listed.
      assert.strictEqual(follow(s), "/agent/t9")
      assert.strictEqual(s.model.awaiting, "t9")
    }),
  )

  it.effect(
    "with Go to off, the dialog stays open for the next and a notice offers to open it",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf() }))
        s.send(AppMessage.OpenedCreator({ kind: "terminal", path: "" }))
        s.resolve(LoadProjects, Component.noop).resolve(LoadMachines, Component.noop)
        s.send(
          AppMessage.CreatedAgent({
            kind: "terminal",
            title: "htop",
            prompt: "",
            project: "~",
            cwd: "",
            branch: null,
            base: "",
            worktree: false,
            machine: "",
            profile: "",
            command: "htop",
            prefix: "",
            pickedProfile: "",
            browser: "",
            harness: "claude",
            model: "",
            effort: "",
            preset: "",
            planMode: false,
            archiveWhenFinished: false,
            autoTitle: null,
            named: true,
            extraArgs: "",
            attachments: [],
            openAfter: false,
          }),
        )
        s.resolve(StartTerminal, AppMessage.Started({ address: "t4", title: "htop", open: false }))
        assert.strictEqual(s.model.creator.open, true)
        assert.strictEqual(s.model.creator.busy, false)
        assert.strictEqual(s.model.creator.made, 1)
        assert.isNull(s.model.awaiting)
        assert.strictEqual(s.model.notice?.text, "Started htop")
        assert.strictEqual(s.model.notice?.open, "t4")
        assert.deepInclude(
          s.pending.find((one) => one.command.name === SaveAgentDefaults.name)?.command
            .args as object,
          { change: { kind: "terminal", machine: null } },
        )
        s.resolve(SaveAgentDefaults, Component.noop)
      }),
  )

  it.effect(
    "a bot's Chat with no thread picked reads its own session, as an agent's Chat does",
    () =>
      Effect.gen(function* () {
        const s = yield* story(botRoute("stub", "threads"))
        s.send(
          AppMessage.ChangedFleet({
            fleet: fleetOf(bot("stub", "t5", terminal("t5", { program: "claude" }))),
          }),
        )
        s.send(AppMessage.TickedTranscript())
        assert.deepInclude(
          s.pending.find((one) => one.command.name === LoadTranscript.name)?.command.args as object,
          { address: "t5" },
        )
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t5", absent: true }))
      }),
  )

  it.effect(
    "the sidebar's folds and order are lasso's: read, written a field at a time, seeded once from this browser",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.LoadedUiState({ folded: { bots: true }, agentOrder: "grouped" }))
        assert.deepStrictEqual(s.model.folded, { bots: true })
        assert.strictEqual(s.model.agentOrder, "grouped")
        s.send(AppMessage.ToggledRailSection({ section: "agents" }))
        assert.deepStrictEqual(
          s.pending.find((one) => one.command.name === SaveUiState.name)?.command.args,
          { folded: { agents: true } },
        )
        s.resolve(SaveUiState, Component.noop)
        // Another tab's change arrives with the next read; the last write wins.
        s.send(AppMessage.LoadedUiState({ folded: {}, agentOrder: "priority" }))
        assert.deepStrictEqual(s.model.folded, {})
        assert.strictEqual(s.model.agentOrder, "priority")
      }),
  )

  it.effect("an agent's page asks for its claude.ai link, and keeps what it hears", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { program: "claude" })) }))
      s.resolve(LoadChanges, Component.noop)
      s.send(AppMessage.TickedRemote())
      assert.deepStrictEqual(
        s.pending.find((one) => one.command.name === LoadRemote.name)?.command.args,
        { address: "t1" },
      )
      s.resolve(
        LoadRemote,
        AppMessage.LoadedRemote({ address: "t1", url: "https://claude.ai/code/session_x" }),
      )
      assert.strictEqual(s.model.remote.t1, "https://claude.ai/code/session_x")
    }),
  )

  it.effect("the backdrop across the whole window is on until switched off, for every theme", () =>
    Effect.gen(function* () {
      const s = yield* story()
      assert.notStrictEqual(s.model.appearance.whole, false)
      s.send(AppMessage.ToggledWholeBackdrop())
      assert.strictEqual(s.model.appearance.whole, false)
      for (const _ of s.pending.filter((one) => one.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
      s.send(AppMessage.ToggledWholeBackdrop())
      assert.strictEqual(s.model.appearance.whole, true)
      for (const _ of s.pending.filter((one) => one.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
    }),
  )

  it.effect("liquid glass is on until switched off, for every theme", () =>
    Effect.gen(function* () {
      const s = yield* story()
      assert.notStrictEqual(s.model.appearance.glass, false)
      s.send(AppMessage.ToggledGlass())
      assert.strictEqual(s.model.appearance.glass, false)
      for (const _ of s.pending.filter((one) => one.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
      s.send(AppMessage.ToggledGlass())
      assert.strictEqual(s.model.appearance.glass, true)
      for (const _ of s.pending.filter((one) => one.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
    }),
  )

  it.effect("answers a bot's ask and keeps it hidden until chat says what became of it", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.LoadedAsks({ asks: [ask("a1", 0)], now: 0 }))
      s.resolve(LoadThreads, Component.noop)
      s.send(AppMessage.AnsweredAsk({ ask: "a1", option: "yes" }))
      assert.strictEqual(shownWorld(s.model).asks.length, 0)
      s.resolve(
        AnswerAsk,
        AppMessage.SettledAsk({ ask: ask("a1", 0, { state: "answered", revision: 2 }) }),
      )
      assert.strictEqual(s.model.world.asks.length, 0)
    }),
  )

  it.effect("the palette reaches agents, bots, settings and actions", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(question("t1"), terminal("t2", { title: "Docs" })),
        }),
      )
      const items = paletteItems(s.model)
      const labels = items.map((item) => item.label)
      // What needs you leads, under its own group, with its mark.
      assert.deepInclude(items[0], { label: "t1", group: "Needs you", mark: "needs-you" })
      assert.include(labels, "Docs")
      assert.include(labels, "Appearance: themes and texture")
      assert.include(labels, "Archive all quiet agents")
    }),
  )

  it.effect("a click from System goes first to the opposite of what System shows", () =>
    Effect.gen(function* () {
      for (const [dark, first, second] of [
        [true, "light", "dark"],
        [false, "dark", "light"],
      ] as const) {
        const s = yield* story()
        const settle = () => {
          while (s.pending.some((run) => run.command.name === RenderTexture.name))
            s.resolve(RenderTexture, Component.noop)
        }
        s.send(AppMessage.ChangedSystemDark({ dark }))
        settle()
        const steps: Array<string> = []
        for (let i = 0; i < 3; i += 1) {
          s.send(AppMessage.CycledMode())
          steps.push(s.model.appearance.mode)
          settle()
        }
        assert.deepStrictEqual(steps, [first, second, "system"])
      }
    }),
  )

  it.effect("text settings change one field within range, and Reset drops a part", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const send = (message: Parameters<typeof s.send>[0]) => {
        s.send(message)
        while (s.pending.some((run) => run.command.name === RenderTexture.name))
          s.resolve(RenderTexture, Component.noop)
      }
      send(AppMessage.ChangedText({ part: "terminal", key: "weight", value: 600 }))
      send(AppMessage.ChangedText({ part: "terminal", key: "weight", value: 5000 }))
      send(AppMessage.ChangedText({ part: "chat", key: "font", value: "comic-sans" }))
      send(AppMessage.ChangedText({ part: "chat", key: "size", value: 16 }))
      assert.deepStrictEqual(s.model.appearance.text, {
        terminal: { weight: 600 },
        chat: { size: 16 },
      })
      send(AppMessage.ResetText({ part: "terminal" }))
      assert.deepStrictEqual(s.model.appearance.text, { chat: { size: 16 } })
    }),
  )

  it.effect("cycles the appearance in memory while the server cannot keep it", () =>
    Effect.gen(function* () {
      const s = yield* story()
      assert.strictEqual(s.model.appearanceStored, "absent")
      s.send(AppMessage.CycledMode())
      assert.strictEqual(s.model.appearance.mode, "light")
      if (s.pending.some((run) => run.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
      // Nothing is sent: there is nowhere to save it yet.
      assert.isFalse(s.pending.some((run) => run.command.name === "app/SaveAppearance"))
    }),
  )
})
