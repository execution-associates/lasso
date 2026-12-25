import { Component, Router } from "@effect/ui"
import { LoadJobRuns } from "./jobs/live.ts"
import { LoadNeedsMe, LoadPlan } from "./plan/commands.ts"
import { Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { App, holdMs, paletteItems, NoteLibrary } from "./App.ts"
import {
  AnswerAsk,
  AnswerPermission,
  AnswerQuestion,
  CloseTerminal,
  DropAskNow,
  FocusLanding,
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
  SavePane,
  SaveAgentView,
  ExchangeDraft,
  LoadSdkStream,
  LoadRemote,
  InterruptTerminal,
} from "./commands.ts"
import { blocked, bot, done, thrones, terminal, working } from "./domain/fleet.fixtures.ts"
import { type Fleet, waiting } from "./domain/fleet.ts"
import { ask } from "./domain/chat.fixtures.ts"
import { AppMessage } from "./messages.ts"
import { SaveDraft } from "./now/Creator.ts"
import { hasClaudeSession, shownWorld, viewOf } from "./model.ts"
import { groupMenuTarget } from "./shell/Rail.ts"
import { paneTabs } from "./agent/Pane.ts"
import {
  agentRoute,
  AppRoute,
  askRoute,
  botRoute,
  nowRoute,
  parkedRoute,
  settingsRoute,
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
      .resolve(LoadPlan, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
      .resolve(LoadNeedsMe, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
      .resolve(LoadJobRuns, AppMessage.LoadedJobRuns({ live: [], failed: 0 }))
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
        [botRoute("stub", "chat"), "/bot/stub/chat"],
        [botRoute("stub", "jobs"), "/bot/stub/jobs"],
        [settingsRoute(), "/settings"],
        [settingsRoute("appearance"), "/settings/appearance"],
        [settingsRoute("agents", "naming"), "/settings/agents/naming"],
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

  it.effect("a link to a section Settings used to have opens where it went", () =>
    Effect.gen(function* () {
      for (const [was, now] of [
        ["alerts", "/settings/notifications"],
        ["machines", "/settings/server/machines"],
        ["gateway", "/settings/connections/gateway"],
        ["calendar", "/settings/connections/calendar"],
        ["cloudflare", "/settings/connections/cloudflare"],
        ["secrets", "/settings/connections/secrets"],
      ] as const) {
        const old = yield* story(parse(`/settings/${was}`))
        assert.strictEqual(follow(old, Router.Replace), now)
      }
    }),
  )

  it.effect(
    "a bot's chat under its threads name, one of its conversations included, opens its Chat",
    () =>
      Effect.gen(function* () {
        const opened = yield* story(parse("/bot/stub/threads/t_9"))
        assert.strictEqual(follow(opened, Router.Replace), "/bot/stub/chat")
        const s = yield* story()
        s.send(AppMessage.ChangedRoute({ route: parse("/bot/stub/threads") }))
        assert.strictEqual(follow(s, Router.Replace), "/bot/stub/chat")
      }),
  )

  it.effect("counts what needs the person from the fleet and chat together", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({ fleet: fleetOf(question("t1"), working("t2"), terminal("t3")) }),
      )
      s.send(AppMessage.LoadedAsks({ rev: 0, asks: [ask("a1", 0)], now: 0 }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 2)
      s.expectNone()
    }),
  )

  it.effect("a toast's Open shows the Inbox at that ask, with every other ask still there", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const of = (id: string, title: string) =>
        ask(id, 0, { bot: "", agent: { address: title, title, source: "tool" } })
      const snapshot = [ask("b1", 0), of("t1a", "t1")]
      s.send(AppMessage.LoadedAsks({ rev: 0, asks: snapshot, now: 0 }))
      s.send(AppMessage.OpenedChatStream()).keepPending(LoadAsks)
      const rev = s.model.world.askRev
      s.send(AppMessage.ChangedAsk({ ask: of("t1b", "t1"), now: 0 }))
      // The reconnect read started before the second question arrived.
      s.resolve(LoadAsks, AppMessage.LoadedAsks({ rev, asks: snapshot, now: 1 }))
      const toast = s.model.toasts.at(-1)!
      s.send(AppMessage.OpenedToast({ n: toast.n, ask: "t1b" }))
      const ids = waiting(shownWorld(s.model)).map((one) => (one.kind === "ask" ? one.ask.id : ""))
      assert.strictEqual(ids.length, 3)
      assert.strictEqual(ids[s.model.focusCard], "t1b")
    }),
  )

  it.effect(
    "the Inbox opened on an agent's page starts at that agent's ask; with none waiting, at the first",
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
              rev: 0,
              asks: [ask("b1", 0), of("t2a", "t2"), of("t1a", "t1")],
              now: 0,
            }),
          )
          s.send(AppMessage.OpenedInbox())
          return s
        }
        const asked = yield* opened("t1")
        const ids = waiting(shownWorld(asked.model)).map((one) =>
          one.kind === "ask" ? one.ask.id : "",
        )
        assert.strictEqual(ids.filter((id) => id !== "").length, 3)
        assert.strictEqual(ids[asked.model.focusCard], "t1a")
        const quiet = yield* opened("t3")
        assert.strictEqual(quiet.model.focusCard, 0)
      }),
  )

  it.effect("the Inbox opened on a bot's page starts at that bot's ask", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("kit", "chat"))
      s.send(
        AppMessage.LoadedAsks({
          rev: 0,
          asks: [
            ask("o1", 0, { bot: "other" }),
            ask("k1", 0, { bot: "kit" }),
            ask("t1a", 0, { bot: "", agent: { address: "t1", title: "t1", source: "tool" } }),
          ],
          now: 0,
        }),
      )
      s.send(AppMessage.OpenedInbox())
      const ids = waiting(shownWorld(s.model)).map((one) => (one.kind === "ask" ? one.ask.id : ""))
      assert.strictEqual(ids.length, 3)
      assert.strictEqual(ids[s.model.focusCard], "k1")
    }),
  )

  it.effect("⌘U goes to Now from another page, closing the Inbox", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("kit", "chat"))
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
      s.send(AppMessage.LoadedAsks({ rev: 0, asks: [ask("a1", 0)], now: 0 }))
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
          labels: thrones,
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
          labels: thrones,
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
          labels: { "throne.kind": "agent", "throne.harness": "claude-sdk", "throne.sdk": "abc" },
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
    "an API-credits agent's reply streams in while its chat shows, and stays whole until the transcript has it",
    () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t5"))
        s.send(
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t5", {
                labels: {
                  "throne.kind": "agent",
                  "throne.harness": "claude-sdk",
                  "throne.sdk": "abc123def",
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
        assert.deepStrictEqual(s.model.sdkLive["t5"]?.blocks, [{ kind: "text", text: "Hi" }])
        assert.isTrue(s.model.sdkLive["t5"]?.done)
        // Its session read, then another (after /clear): the last one's reply is gone.
        s.send(
          AppMessage.LoadedSdkStream({
            address: "t5",
            from: 160,
            next: 160,
            busy: false,
            error: null,
            events: [],
            session: "s1",
          }),
        )
        assert.deepStrictEqual(s.model.sdkLive["t5"]?.blocks, [{ kind: "text", text: "Hi" }])
        s.send(
          AppMessage.LoadedSdkStream({
            address: "t5",
            from: 160,
            next: 0,
            busy: false,
            error: null,
            events: [],
            session: "s2",
          }),
        )
        assert.deepStrictEqual(s.model.sdkLive["t5"]?.blocks, [])
        assert.strictEqual(s.model.sdkLive["t5"]?.session, "s2")
        while (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
      }),
  )

  it.effect("an omp stream's prompt stays for its turn, and goes when it starts over", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t6"))
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t6", {
              program: "omp",
              labels: {
                "throne.kind": "agent",
                "throne.harness": "omp",
                "throne.ompStream": "1",
              },
            }),
          ),
        }),
      )
      while (s.pending.some((run) => run.command.name === LoadChanges.name))
        s.resolve(LoadChanges, Component.noop)
      const read = (fields: {
        from: number
        next: number
        events: ReadonlyArray<unknown>
        prompt?: string | null
        session?: string | null
      }) =>
        s.send(
          AppMessage.LoadedSdkStream({
            address: "t6",
            busy: true,
            error: null,
            ...fields,
          }),
        )
      const live = () => s.model.sdkLive["t6"]
      read({
        from: 0,
        next: 3,
        session: "omp-a",
        prompt: "Fix the login",
        events: [
          {
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "message_start", message: { id: "omp:1" } },
          },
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
      })
      assert.strictEqual(live()?.prompt, "Fix the login")
      // A read without it, in the same turn: the prompt it showed is still that turn's.
      read({
        from: 3,
        next: 5,
        events: [
          {
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "content_block_delta", delta: { type: "text_delta", text: " there" } },
          },
        ],
      })
      assert.strictEqual(live()?.prompt, "Fix the login")
      assert.deepStrictEqual(live()?.blocks, [{ kind: "text", text: "Hi there" }])
      // Another message: the last turn's prompt is not this one's.
      read({
        from: 5,
        next: 6,
        events: [
          {
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "message_start", message: { id: "omp:2" } },
          },
        ],
      })
      assert.strictEqual(live()?.prompt, null)
      read({ from: 6, next: 6, prompt: "Second ask", events: [] })
      assert.strictEqual(live()?.prompt, "Second ask")
      // The stream began again (a restart): its offset went back and nothing it had is shown.
      read({ from: 6, next: 0, events: [], prompt: null })
      assert.deepStrictEqual(live()?.blocks, [])
      assert.strictEqual(live()?.message, null)
      assert.strictEqual(live()?.prompt, null)
      read({ from: 0, next: 2, session: "omp-a", prompt: "Ask again", events: [] })
      assert.strictEqual(live()?.prompt, "Ask again")
      // Another session: its prompt is not this conversation's.
      read({ from: 2, next: 2, session: "omp-b", events: [] })
      assert.strictEqual(live()?.prompt, null)
    }),
  )

  it.effect("a group's fold is kept on the server like a section's", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ToggledRailSection({ section: "group:terminals:throne · box" }))
      assert.strictEqual(s.model.folded["group:terminals:throne · box"], true)
      const save = s.pending.find((run) => run.command.name === SaveUiState.name)!
      assert.deepStrictEqual(save.command.args, {
        folded: { "group:terminals:throne · box": true },
      })
      s.resolve(SaveUiState, Component.noop)
    }),
  )

  it.effect(
    "a pane is read once at load; another tab's change never moves it here, and a gesture here saves for this agent alone",
    () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        // The first read applied throne's (none here: an agent's starts with its Files, put away).
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files"])
        // Another tab opened its Changes and turned it: a later read changes nothing on this page.
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: null,
            panes: { t1: { tabs: ["files"], selected: "files", orientation: "below" } },
          }),
        )
        assert.deepStrictEqual(s.model.panes["t1"], undefined)
        // This page's own ⌘\ wins and is kept, for this agent and no other: its Files shown.
        s.send(AppMessage.PressedTogglePane())
        assert.strictEqual(s.model.panes["t1"]?.hidden, false)
        assert.strictEqual(s.model.panes["t2"], undefined)
        const save = s.pending.find((run) => run.command.name === SavePane.name)!
        assert.deepStrictEqual(save.command.args, { page: "t1", change: { hidden: false } })
        s.resolve(SavePane, Component.noop)
        // ⌘\ again puts the side area away, its tabs kept, and that is kept too.
        s.send(AppMessage.PressedTogglePane())
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files"])
        assert.strictEqual(s.model.panes["t1"]?.hidden, true)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === SavePane.name)!.command.args,
          { page: "t1", change: { hidden: true } },
        )
        s.resolve(SavePane, Component.noop)
        // And again shows it as it was.
        s.send(AppMessage.PressedTogglePane())
        assert.strictEqual(s.model.panes["t1"]?.hidden, false)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === SavePane.name)!.command.args,
          { page: "t1", change: { hidden: false } },
        )
        s.resolve(SavePane, Component.noop)
      }),
  )

  it.effect("a file an agent asks to show opens that agent's Files, and no other agent's", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(working("t1"), working("t2")) }))
      const settle = () => {
        for (const one of [MarkSeen, LoadChanges, LoadTranscript])
          while (s.pending.some((run) => run.command.name === one.name))
            s.resolve(one, Component.noop)
      }
      settle()
      // Another agent shows a file: its own Files open on it, kept by throne; this one is left alone.
      s.send(
        AppMessage.AskedOpenFile({
          seq: 1,
          path: "/work/app/report.md",
          host: null,
          line: 12,
          terminal: "t2",
        }),
      )
      assert.strictEqual(s.model.panes["t1"], undefined)
      assert.deepStrictEqual(paneTabs(s.model, "t2"), ["files"])
      assert.strictEqual(s.model.panes["t2"]?.selected, "files")
      assert.strictEqual(s.model.panes["t2"]?.hidden, false)
      assert.strictEqual(s.model.panes["t2"]?.file?.path, "/work/app/report.md")
      const save = s.pending.find((run) => run.command.name === SavePane.name)!
      assert.deepStrictEqual(save.command.args, {
        page: "t2",
        change: {
          tabs: ["files"],
          selected: "files",
          file: { path: "/work/app/report.md", line: 12 },
          filesView: "tree",
          hidden: false,
        },
      })
      s.resolve(SavePane, Component.noop)
      // A file the person opens in its Files is that agent's too.
      s.send(AppMessage.ShowedPaneFile({ page: "t1", path: "/work/app/a.ts" }))
      assert.strictEqual(s.model.panes["t1"]?.file?.path, "/work/app/a.ts")
      assert.strictEqual(s.model.panes["t2"]?.file?.path, "/work/app/report.md")
      s.resolve(SavePane, Component.noop)
      // One throne cannot place never takes over the page on screen: a notice says so.
      s.send(
        AppMessage.AskedOpenFile({
          seq: 2,
          path: "/elsewhere/notes.md",
          host: null,
          line: null,
          terminal: null,
        }),
      )
      assert.strictEqual(s.model.panes["t1"]?.file?.path, "/work/app/a.ts")
      assert.strictEqual(s.model.notice?.text, "An agent opened notes.md")
      assert.strictEqual(s.model.notice?.open, null)
      assert.isFalse(s.pending.some((run) => run.command.name === SavePane.name))
    }),
  )

  it.effect("a file a bot asks to show opens on its own page's Files", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("stub", "chat"))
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
      assert.strictEqual(s.model.panes["bot:stub"]?.file?.path, "/home/you/bots/stub/report.md")
      assert.strictEqual(s.model.panes["t5"], undefined)
      assert.strictEqual(s.model.notice?.text, undefined)
      s.resolve(SavePane, Component.noop)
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
      s.resolve(SavePane, Component.noop)
    }),
  )

  it.effect("a page loading reads the panes throne kept", () =>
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
            panes: {
              t1: {
                orientation: "below",
                size: 0.7,
                tabs: ["files"],
                selected: "files",
                file: { path: "/work/app/a.md", line: 3 },
              },
              "bot:stub": { tabs: ["files"] },
            },
          }),
        )
        .resolve(LoadModels, Component.noop)
        .resolve(LoadProviders, Component.noop)
        .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
        .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
        .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
        .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
        .resolve(LoadPlan, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
        .resolve(LoadNeedsMe, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
        .resolve(LoadJobRuns, AppMessage.LoadedJobRuns({ live: [], failed: 0 }))
      if (s.pending.some((run) => run.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
      assert.deepStrictEqual(s.model.panes["t1"], {
        orientation: "below",
        size: 0.7,
        tabs: ["files"],
        selected: "files",
        file: { seq: 1, path: "/work/app/a.md", line: 3 },
      })
      assert.deepStrictEqual(s.model.panes["bot:stub"], { tabs: ["files"] })
      assert.strictEqual(s.model.panes["t9"], undefined)
    }),
  )

  it.effect(
    "a page an agent opens is a tab of its own, beside it, and its Files stay as they were",
    () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(working("t1")) }))
        for (const one of [MarkSeen, LoadChanges, LoadTranscript])
          while (s.pending.some((run) => run.command.name === one.name))
            s.resolve(one, Component.noop)
        s.send(
          AppMessage.AskedOpenFile({
            seq: 1,
            path: "/w/report.html",
            host: null,
            line: null,
            terminal: "t1",
            page: { id: "abc123", title: "Report", openedAt: 42 },
          }),
        )
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "p:abc123"])
        assert.strictEqual(s.model.panes["t1"]?.selected, "p:abc123")
        assert.deepStrictEqual(s.model.panes["t1"]?.pages, {
          abc123: { path: "/w/report.html", title: "Report", openedAt: 42 },
        })
        assert.strictEqual(s.model.panes["t1"]?.file, undefined)
        // It joins the Library, which reads its pages again.
        s.resolve(NoteLibrary, undefined)
        // Its tab closed: nothing is held, nothing ends.
        s.send(AppMessage.ClosedPaneTab({ page: "t1", tab: "p:abc123" }))
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files"])
        assert.deepStrictEqual(s.model.held, {})
        s.resolve(SavePane, Component.noop)
      }),
  )

  it.effect("a missed page open reaches a running pane once, even across a close and reopen", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.OpenedPaneView({ page: "t1", view: "files" }))
      s.resolve(SavePane, Component.noop)
      const poll = (openedAt: number) =>
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: null,
            panes: {
              t1: {
                orientation: "below",
                tabs: ["p:a", "p:b"],
                selected: "p:a",
                pages: {
                  a: { title: "A", url: "https://example.org/", openedAt },
                  b: { title: "B", path: "/w/b.html", openedAt: 10 },
                },
              },
            },
          }),
        )
      poll(20)
      assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "p:a", "p:b"])
      assert.strictEqual(s.model.panes["t1"]?.selected, "p:a")
      assert.strictEqual(s.model.panes["t1"]?.orientation, undefined)
      s.send(AppMessage.ClosedPaneTab({ page: "t1", tab: "p:a" })).keepPending(SavePane)
      poll(20)
      assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "p:b"])
      s.resolve(SavePane, Component.noop)
      poll(30)
      assert.strictEqual(s.model.panes["t1"]?.selected, "p:a")
      assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "p:b", "p:a"])
    }),
  )

  it.effect("the Files tab's switch shows what changed, and is kept", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.OpenedPaneView({ page: "t1", view: "files" }))
      s.resolve(SavePane, Component.noop)
      s.send(AppMessage.PickedFilesView({ page: "t1", view: "changes" }))
      assert.strictEqual(s.model.panes["t1"]?.filesView, "changes")
      const save = s.pending.find((run) => run.command.name === SavePane.name)!
      assert.deepStrictEqual(save.command.args, { page: "t1", change: { filesView: "changes" } })
      s.resolve(SavePane, Component.noop)
      // Opening a file in Files goes back to the tree.
      s.send(AppMessage.OpenedChangeInFiles({ path: "/w/a.ts" }))
      assert.strictEqual(s.model.panes["t1"]?.filesView, "tree")
      assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files"])
      s.resolve(SavePane, Component.noop)
    }),
  )

  it.effect("an old link to an agent's Changes opens its Files, on what changed", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.ChangedRoute({ route: agentRoute("t1", "changes") }))
      assert.deepStrictEqual(s.model.panes["t1"]?.tabs, ["files"])
      assert.strictEqual(s.model.panes["t1"]?.selected, "files")
      assert.strictEqual(s.model.panes["t1"]?.filesView, "changes")
      const save = s.pending.find((run) => run.command.name === SavePane.name)!
      assert.deepStrictEqual(save.command.args, {
        page: "t1",
        change: { tabs: ["files"], selected: "files", filesView: "changes", hidden: false },
      })
      s.resolve(SavePane, Component.noop)
      // The address goes back to the agent's own.
      assert.strictEqual(follow(s, Router.Replace), "/agent/t1")
    }),
  )

  it.effect("a terminal group's right click closes all its terminals, held for one Undo", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t2"), terminal("t3")) }),
      )
      const target = groupMenuTarget("throne · box", ["t1", "t2"])
      s.send(AppMessage.OpenedMenu({ target, x: 10, y: 10 }))
      s.send(AppMessage.ChoseMenu({ target, id: "close-all" })).keepPending(Hold)
      assert.deepStrictEqual(
        shownWorld(s.model).terminals.map((one) => one.address),
        ["t3"],
      )
      assert.strictEqual(s.model.notice?.text, "Closed 2 terminals in throne · box.")
      assert.strictEqual(s.model.menu, null)
      s.send(AppMessage.ClickedUndo())
      assert.strictEqual(shownWorld(s.model).terminals.length, 3)
      // The holds run out with nothing held: nothing is closed.
      for (const run of s.pending.filter((one) => one.command.name === Hold.name))
        s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
      s.expectNone()
    }),
  )

  describe("an agent's pane", () => {
    // An agent with three child terminals.
    const kid = (address: string, createdMs: number) =>
      terminal(address, { program: "zsh", createdMs, labels: { "throne.parent": "t1" } })
    const kids = [kid("t2", 1), kid("t3", 2), kid("t4", 3)]
    const opened = function* () {
      const s = yield* story(agentRoute("t1"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids) }))
      s.resolve(LoadChanges, Component.noop)
      return s
    }

    it.effect("has its Files, then its children as tabs, the last shown, until one is picked", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "t:t2", "t:t3", "t:t4"])
        s.send(AppMessage.PickedPaneTab({ page: "t1", tab: "t:t3" }))
        assert.strictEqual(s.model.panes["t1"]?.selected, "t:t3")
        const save = s.pending.find((run) => run.command.name === SavePane.name)!
        assert.deepStrictEqual(save.command.args, { page: "t1", change: { selected: "t:t3" } })
        s.resolve(SavePane, Component.noop)
        // The picked terminal takes the keys.
        const land = s.pending.find((run) => run.command.name === FocusLanding.name)!
        assert.deepStrictEqual(land.command.args, { key: "t1", pane: "t3" })
        s.resolve(FocusLanding, Component.noop)
      }),
    )

    it.effect("a new terminal from the tab bar's + is a tab, shown once throne names it", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.ClickedNewTerminal({ page: "t1" }))
        assert.deepInclude(
          s.pending.find((one) => one.command.name === StartTerminal.name)?.command.args as object,
          { parent: "t1" },
        )
        s.resolve(
          StartTerminal,
          AppMessage.Started({ address: "t5", title: "shell", open: false, parent: "t1" }),
        )
        assert.deepStrictEqual(s.model.panes["t1"]?.tabs, ["files", "t:t2", "t:t3", "t:t4", "t:t5"])
        assert.strictEqual(s.model.panes["t1"]?.selected, "t:t5")
        s.resolve(SavePane, Component.noop)
      }),
    )

    it.effect("a child its agent starts is shown as it arrives", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids, kid("t6", 6)) }))
        assert.strictEqual(s.model.panes["t1"]?.selected, "t:t6")
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "t:t2", "t:t3", "t:t4", "t:t6"])
      }),
    )

    it.effect("closing a terminal's tab holds its close for the Undo and shows its neighbour", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.PickedPaneTab({ page: "t1", tab: "t:t3" }))
        s.resolve(SavePane, Component.noop)
        s.resolve(FocusLanding, Component.noop)
        s.send(AppMessage.ClosedPaneTab({ page: "t1", tab: "t:t3" })).keepPending(Hold)
        assert.strictEqual(s.model.notice?.text, "Closed t3.")
        assert.strictEqual(s.model.panes["t1"]?.selected, "t:t4")
        assert.isFalse(shownWorld(s.model).terminals.some((one) => one.address === "t3"))
        s.resolve(SavePane, Component.noop)
        s.send(AppMessage.ClickedUndo())
        for (const run of s.pending.filter((one) => one.command.name === Hold.name))
          s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
      }),
    )

    it.effect("a tab dragged onto another moves before or after it, and its order is kept", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.DraggedPaneTab({ page: "t1", onto: "t:t2", after: false }))
        assert.deepStrictEqual(s.model.tabDrop, { page: "t1", onto: "t:t2", after: false })
        s.send(AppMessage.DroppedPaneTab({ page: "t1", tab: "t:t4", onto: "t:t2", after: false }))
        assert.strictEqual(s.model.tabDrop, null)
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "t:t4", "t:t2", "t:t3"])
        const save = s.pending.find((run) => run.command.name === SavePane.name)!
        assert.deepStrictEqual(save.command.args, {
          page: "t1",
          change: { tabs: ["files", "t:t4", "t:t2", "t:t3"] },
        })
        s.resolve(SavePane, Component.noop)
        // Dropped on itself: nothing moves, nothing is saved.
        s.send(AppMessage.DroppedPaneTab({ page: "t1", tab: "t:t3", onto: "t:t3", after: true }))
        assert.isFalse(s.pending.some((run) => run.command.name === SavePane.name))
      }),
    )

    it.effect("put away, its tabs and terminals stay; a child its agent starts shows it here", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.ToggledPane({ page: "t1" }))
        assert.strictEqual(s.model.panes["t1"]?.hidden, true)
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "t:t2", "t:t3", "t:t4"])
        assert.deepStrictEqual(s.model.held, {})
        s.resolve(SavePane, Component.noop)
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), ...kids, kid("t6", 6)) }))
        assert.strictEqual(s.model.panes["t1"]?.hidden, false)
        assert.strictEqual(s.model.panes["t1"]?.selected, "t:t6")
      }),
    )

    it.effect("closing its last terminal leaves the side area open, on its Files", () =>
      Effect.gen(function* () {
        const s = yield* story(agentRoute("t1"))
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
        s.resolve(LoadChanges, Component.noop)
        s.send(AppMessage.ClickedNewTerminal({ page: "t1" }))
        s.resolve(
          StartTerminal,
          AppMessage.Started({ address: "t5", title: "shell", open: false, parent: "t1" }),
        )
        s.resolve(SavePane, Component.noop)
        s.send(
          AppMessage.ChangedFleet({
            fleet: fleetOf(terminal("t1"), kid("t5", 5)),
          }),
        )
        s.send(AppMessage.ClosedPaneTab({ page: "t1", tab: "t:t5" })).keepPending(Hold)
        assert.deepStrictEqual(s.model.panes["t1"]?.tabs, ["files"])
        assert.strictEqual(s.model.panes["t1"]?.hidden, false)
        assert.strictEqual(s.model.panes["t1"]?.selected, "files")
        s.resolve(SavePane, Component.noop)
        for (const run of s.pending.filter((one) => one.command.name === Hold.name))
          s.resolve(Hold, AppMessage.ElapsedHold({ id: (run.command.args as { id: number }).id }))
        s.resolve(CloseTerminal, AppMessage.ClosedTerminal({ title: "t5", kept: null }))
        // Gone for good: still open, on its Files.
        assert.strictEqual(s.model.panes["t1"]?.hidden, false)
      }),
    )

    it.effect("its Files never close: a close of their tab does nothing", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.OpenedPaneView({ page: "t1", view: "files" }))
        assert.strictEqual(s.model.panes["t1"]?.selected, "files")
        s.resolve(SavePane, Component.noop)
        s.send(AppMessage.ClosedPaneTab({ page: "t1", tab: "files" }))
        assert.deepStrictEqual(paneTabs(s.model, "t1"), ["files", "t:t2", "t:t3", "t:t4"])
        assert.strictEqual(s.model.panes["t1"]?.selected, "files")
        assert.deepStrictEqual(s.model.held, {})
        assert.isFalse(s.pending.some((run) => run.command.name === SavePane.name))
      }),
    )

    it.effect("turns beside or below, and keeps the way it was turned", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.TurnedPane({ page: "t1", orientation: "below" }))
        assert.strictEqual(s.model.panes["t1"]?.orientation, "below")
        const save = s.pending.find((run) => run.command.name === SavePane.name)!
        assert.deepStrictEqual(save.command.args, {
          page: "t1",
          change: { orientation: "below" },
        })
        s.resolve(SavePane, Component.noop)
        // ⌘⇧D turns the pane on screen the other way.
        s.send(AppMessage.PressedTurnPane())
        assert.strictEqual(s.model.panes["t1"]?.orientation, "beside")
        s.resolve(SavePane, Component.noop)
      }),
    )

    it.effect("the divider's arrows keep the agent's share within 30% and 80%", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.NudgedSplit({ id: "t1", by: 1 }))
        assert.strictEqual(s.model.panes["t1"]?.size, 0.8)
        s.resolve(SavePane, Component.noop)
        s.send(AppMessage.ResetPaneSize({ page: "t1" }))
        assert.isUndefined(s.model.panes["t1"]?.size)
        const save = s.pending.find((run) => run.command.name === SavePane.name)!
        assert.deepStrictEqual(save.command.args, { page: "t1", change: { size: null } })
        s.resolve(SavePane, Component.noop)
      }),
    )

    it.effect("a phone shows the agent or its tabs, one at a time", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.send(AppMessage.ChangedNarrow({ narrow: true }))
        s.send(AppMessage.PickedPaneTab({ page: "t1", tab: "t:t2" }))
        assert.strictEqual(s.model.panes["t1"]?.phone, "side")
        s.resolve(SavePane, Component.noop)
        s.send(AppMessage.PickedPaneTab({ page: "t1", tab: null }))
        assert.strictEqual(s.model.panes["t1"]?.phone, "agent")
      }),
    )

    it.effect("a tab's right click renames its terminal", () =>
      Effect.gen(function* () {
        const s = yield* opened()
        const target = "pane-tab:t3"
        s.send(AppMessage.OpenedMenu({ target, x: 10, y: 10 }))
        s.send(AppMessage.ChoseMenu({ target, id: "rename" }))
        // A shell's rename starts empty.
        assert.deepStrictEqual(s.model.renaming, { id: "child:t3", draft: "" })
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
  })

  it.effect("holds a close for its Undo, and sends it only when the Undo runs out", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5, { labels: thrones })) }))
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
          fleet: fleetOf(terminal("t1", { labels: thrones }), terminal("t2", { labels: thrones })),
        }),
      )
      const of = (id: string, address: string) =>
        ask(id, 0, { bot: "", agent: { address, title: address, source: "tool" } })
      s.send(AppMessage.LoadedAsks({ rev: 0, asks: [of("a1", "t1"), of("a2", "t2")], now: 0 }))
      assert.strictEqual(waiting(shownWorld(s.model)).length, 2)
      s.send(AppMessage.ClickedPark({ id: "t1" }))
      assert.deepStrictEqual(
        waiting(shownWorld(s.model)).map((one) => (one.kind === "ask" ? one.ask.id : "")),
        ["a2"],
      )
      // Still gone while throne archives it, before chat says the ask is withdrawn.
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
            terminal("t1", { labels: thrones }),
            terminal("t2", { labels: thrones }),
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

  it.effect("an old link to an archived agent opens it in Done, to be resumed", () =>
    Effect.gen(function* () {
      const s = yield* story(agentRoute("t1h6"))
      const parked = { title: "tidy", cwd: "/work", machine: null, labels: {}, summary: null }
      s.send(
        AppMessage.LoadedParked({
          parked: [
            { ...parked, id: 7, parkedMs: 2, address: "t1h6", name: null },
            { ...parked, id: 4, parkedMs: 1, address: "t1h6", name: null },
          ],
        }),
      )
      // Nothing moves until the fleet is read: a live terminal at that address would win.
      s.expectNone()
      // Nor on a fleet from a server still reaching herdr-core, which lists nothing.
      s.send(AppMessage.ChangedFleet({ fleet: { ...fleetOf(), connected: false } }))
      s.expectNone()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf() }))
      assert.strictEqual(follow(s, Router.Replace), AppRoute.print(parkedRoute(7)))
      s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "parked:7", absent: true }))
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
    "an agent opens on what Settings › Agents says until it is switched, a switched one on its own",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t1", { program: "claude" }),
              terminal("t2", { program: "claude" }),
            ),
          }),
        )
        const [t1, t2] = [() => s.model.world.terminals[0]!, () => s.model.world.terminals[1]!]
        // Until it is set, an agent opens on its Chat.
        assert.strictEqual(viewOf(s.model, t1()), "chat")
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: "priority",
            agentView: { t2: "chat" },
            newAgentView: "terminal",
          }),
        )
        assert.strictEqual(viewOf(s.model, t1()), "terminal")
        assert.strictEqual(viewOf(s.model, t2()), "chat")
      }),
  )

  it.effect("a draft moves only after the receiving editor has it; a racing edit keeps both", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const id = "t1"
      const key = "chat:t1"
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal(id)) }))
      const original = "one\n  two"
      s.send(AppMessage.UpdatedDraft({ key, value: original }))
      s.send(AppMessage.ToggledAgentView({ id, view: "terminal" }))
      assert.strictEqual(s.model.drafts[key], original)
      const reply = { id, terminal: id, original, cursor: 2, text: original, status: "ok" as const }
      s.resolve(ExchangeDraft, AppMessage.ExchangedDraft({ ...reply, action: "write" }))
      assert.strictEqual(s.model.drafts[key], "")
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      s.send(AppMessage.ToggledAgentView({ id, view: "chat" }))
      s.resolve(FocusLanding, Component.noop)
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      const edited = `${original}!`
      s.resolve(
        ExchangeDraft,
        AppMessage.ExchangedDraft({ ...reply, action: "read", original: "", text: edited }),
      )
      assert.strictEqual(s.model.drafts[key], edited)
      s.keepPending(ExchangeDraft)
      s.send(AppMessage.SentChat({ id }))
      assert.strictEqual(s.model.drafts[key], edited)
      s.resolve(
        ExchangeDraft,
        AppMessage.ExchangedDraft({
          ...reply,
          action: "clear",
          original: edited,
          text: `${edited}?`,
          status: "conflict",
        }),
      )
      s.send(AppMessage.SentChat({ id }))
      assert.strictEqual(s.model.drafts[key], edited)
      assert.strictEqual(s.model.draftTransfers[id], "conflict")
      s.expectNone()
    }),
  )

  it.effect("switching views during an omp review leaves drafts alone without a warning", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const id = "t1"
      const review = { ...blocked(id, 100), program: "omp" }
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(review) }))
      s.send(AppMessage.UpdatedDraft({ key: "chat:t1", value: "unsent" }))
      s.send(AppMessage.ToggledAgentView({ id, view: "terminal" }))
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      assert.strictEqual(s.model.agentView[id], "terminal")
      s.send(AppMessage.ToggledAgentView({ id, view: "chat" }))
      s.resolve(FocusLanding, Component.noop)
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      assert.strictEqual(s.model.agentView[id], "chat")
      assert.strictEqual(s.model.drafts["chat:t1"], "unsent")
      assert.isNotOk(s.model.notice)
      s.expectNone()
    }),
  )

  it.effect("a review opening while Chat reads the prompt is not an editor failure", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const id = "t1"
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal(id, { program: "omp" })) }))
      s.send(AppMessage.ToggledAgentView({ id, view: "terminal" }))
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      s.send(AppMessage.ToggledAgentView({ id, view: "chat" }))
      s.resolve(FocusLanding, Component.noop)
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      s.keepPending(ExchangeDraft)
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf({ ...blocked(id, 100), program: "omp" }) }))
      s.resolve(
        ExchangeDraft,
        AppMessage.ExchangedDraft({
          id,
          terminal: id,
          action: "read",
          original: "",
          text: "",
          cursor: 0,
          status: "unavailable",
        }),
      )
      assert.isNotOk(s.model.notice)
      assert.isUndefined(s.model.draftTransfers[id])
    }),
  )

  it.effect("an unavailable editor leaves the Chat draft intact and the terminal accessible", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const id = "t1"
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal(id, { program: "omp" })) }))
      s.send(AppMessage.UpdatedDraft({ key: "chat:t1", value: "unsent" }))
      s.send(AppMessage.ToggledAgentView({ id, view: "terminal" }))
      s.resolve(
        ExchangeDraft,
        AppMessage.ExchangedDraft({
          id,
          terminal: id,
          action: "write",
          original: "unsent",
          text: "",
          cursor: 0,
          status: "unavailable",
        }),
      )
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      assert.strictEqual(s.model.drafts["chat:t1"], "unsent")
      assert.strictEqual(s.model.agentView[id], "terminal")
      s.send(AppMessage.ToggledAgentView({ id, view: "chat" }))
      s.resolve(FocusLanding, Component.noop)
      s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id, ok: true }))
      s.resolve(
        ExchangeDraft,
        AppMessage.ExchangedDraft({
          id,
          terminal: id,
          action: "read",
          original: "unsent",
          text: "",
          cursor: 0,
          status: "unavailable",
        }),
      )
      assert.strictEqual(s.model.drafts["chat:t1"], "unsent")
      assert.match(s.model.notice?.text ?? "", /Check Terminal/)
    }),
  )

  it.effect(
    "each agent's Chat or Terminal is throne's: restored on load, kept on a switch, not undone by a poll",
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
        // A poll that read throne before the switch reached it leaves the switch alone.
        s.send(
          AppMessage.LoadedUiState({
            folded: {},
            agentOrder: "priority",
            agentView: { t1: "chat" },
          }),
        )
        assert.strictEqual(viewOf(s.model, t1()), "terminal")
        s.resolve(SaveAgentView, AppMessage.SavedAgentView({ id: "t1", ok: true }))
        // Kept: throne's word holds again, for this tab and every other.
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
    "a bot's Chat or Terminal is kept by throne: a bare link opens the last pick, ⌘⇧J switches it",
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
        s.send(AppMessage.ChangedRoute({ route: botRoute("jessica", "chat") })).keepPending(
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
      s.send(AppMessage.ChangedRoute({ route: botRoute("jessica", "chat") }))
      s.expectNone()
      assert.deepStrictEqual(s.model.agentView, { t1: "terminal", "bot:jessica": "terminal" })
    }),
  )

  it.effect(
    "a bot opened with no tab before throne's kept views arrive moves to its kept view when they do",
    () =>
      Effect.gen(function* () {
        const s = yield* story(botRoute("jessica"), {}, { "bot:jessica": "terminal" })
        assert.strictEqual(follow(s, Router.Replace), "/bot/jessica/terminal")
        s.expectNone()
      }),
  )

  it.effect(
    "an ask's link opens its bot in the view picked for it, and leaves the pick alone",
    () =>
      Effect.gen(function* () {
        const s = yield* story(undefined, {}, { "bot:jessica": "terminal" })
        s.send(AppMessage.ChangedRoute({ route: askRoute({ bot: "jessica" }) }))
        assert.strictEqual(follow(s, Router.Replace), "/bot/jessica/terminal")
        s.expectNone()
        assert.deepStrictEqual(s.model.agentView, { "bot:jessica": "terminal" })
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
      // A desktop opens it on its Chat until Settings says the Terminal; a phone always does.
      assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "chat")
      s.send(AppMessage.ChangedNarrow({ narrow: true }))
      assert.strictEqual(viewOf(s.model, s.model.world.terminals[0]!), "chat")
    }),
  )

  it.effect("an omp agent has a chat as a Claude Code one does, the only view on a phone", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const omp = done("t5", 5, {
        program: "omp",
        labels: { "throne.kind": "agent", "throne.harness": "omp" },
      })
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(omp) }))
      const shown = s.model.world.terminals[0]!
      assert.isTrue(hasClaudeSession(shown))
      assert.strictEqual(viewOf(s.model, shown), "chat")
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
        updateBase: false,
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
      // A refused Create saves nothing; one that starts saves its picks as throne's defaults.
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
            profile: null,
            harness: "claude",
            extraArgs: null,
            project: "/w/app",
            for_project: "/w/app",
            base: "origin/main",
            prefix: "you",
          },
        },
      )
      s.resolve(SaveAgentDefaults, Component.noop)
      // Its prompt went with it: throne's draft of it is cleared.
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
            updateBase: false,
          }),
        )
        s.resolve(StartTerminal, AppMessage.Started({ address: "t4", title: "htop", open: false }))
        assert.strictEqual(s.model.creator.open, true)
        assert.strictEqual(s.model.creator.busy, false)
        assert.strictEqual(s.model.creator.made, 1)
        assert.isNull(s.model.awaiting)
        assert.strictEqual(s.model.notice?.text, "Started htop")
        assert.strictEqual(s.model.notice?.open, "t4")
        assert.isFalse(s.pending.some((one) => one.command.name === SaveAgentDefaults.name))
        s.send(AppMessage.ClosedCreator())
        s.send(AppMessage.OpenedCreator({ kind: "last", path: "" }))
        assert.strictEqual(s.model.creator.kind, "git")
        s.resolve(LoadProjects, Component.noop).resolve(LoadMachines, Component.noop)
      }),
  )

  it.effect("a resumed agent the fleet already lists is opened as the resume answers", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t4")) }))
      if (s.pending.some((one) => one.command.name === LoadChanges.name))
        s.resolve(LoadChanges, Component.noop)
      s.send(AppMessage.Resumed({ address: "t4", title: "Survey" }))
      s.resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      assert.strictEqual(follow(s), "/agent/t4")
      assert.isNull(s.model.awaiting)
      // Its page reads what it shows.
      for (const command of [MarkSeen, LoadChanges, LoadTranscript])
        if (s.pending.some((one) => one.command.name === command.name))
          s.resolve(command, Component.noop)
    }),
  )

  it.effect("a bot's Chat reads its own session, as an agent's Chat does", () =>
    Effect.gen(function* () {
      const s = yield* story(botRoute("stub", "chat"))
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
    "the sidebar's folds and order are throne's: read, written a field at a time, seeded once from this browser",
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
      s.send(AppMessage.LoadedAsks({ rev: 0, asks: [ask("a1", 0)], now: 0 }))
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
      assert.include(labels, "Appearance")
      assert.include(labels, "Naming")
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

  it.effect("switching texture off while the first image renders discards the late result", () =>
    Effect.gen(function* () {
      const s = yield* story()
      const id = s.model.appearance.dark
      s.send(AppMessage.PickedTexture({ id, texture: "full" })).keepPending(RenderTexture)
      const draw = s.pending.find((one) => one.command.name === RenderTexture.name)
      assert.ok(draw)
      const { key } = draw.command.args as { key: string }
      s.send(AppMessage.PickedTexture({ id, texture: "off" }))
      s.resolve(RenderTexture, AppMessage.TexturesDrawn({ key, glow: "", grain: "" }))
      assert.strictEqual(s.model.fx.key, "")
      assert.isFalse(s.pending.some((one) => one.command.name === RenderTexture.name))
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
