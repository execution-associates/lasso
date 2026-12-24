import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { at, epoch } from "../domain/chat.fixtures.ts"
import {
  BotEnv,
  BotEnvEvents,
  BotEnvMessage,
  BotMcp,
  BotMcpMessage,
  BotPeople,
  BotPeopleMessage,
  BotSkills,
  BotSkillsMessage,
  InvitePerson,
  LoadEnv,
  LoadMcp,
  LoadPeople,
  LoadSkills,
  PutEnv,
  RevealEnv,
} from "./Sections.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const absent = { absent: true, reason: "not available yet" }

describe("Setup sections", () => {
  it.effect("each says not available yet while the server has no such endpoint", () =>
    Effect.gen(function* () {
      const people = yield* HtmlScene.make(BotPeople, { bot: "stub", now: epoch })
      people
        .resolve(LoadPeople, BotPeopleMessage.FailedLoadPeople(absent))
        .expect(HtmlLocator.role("note"))
        .toHaveText("Inviting people to a bot: not available yet.")
        .expect(HtmlLocator.role("textbox"))
        .toBeAbsent()
      const mcp = yield* HtmlScene.make(BotMcp, { bot: "stub" })
      mcp
        .resolve(LoadMcp, BotMcpMessage.FailedLoadMcp(absent))
        .expect(HtmlLocator.role("note"))
        .toHaveText("The bot's MCP servers: not available yet.")
      const skills = yield* HtmlScene.make(BotSkills, { bot: "stub" })
      skills
        .resolve(LoadSkills, BotSkillsMessage.FailedLoadSkills(absent))
        .expect(HtmlLocator.role("note"))
        .toHaveText("The bot's skills: not available yet.")
      const env = yield* HtmlScene.make(BotEnv, { bot: "stub", running: true, now: epoch })
      env
        .resolve(LoadEnv, BotEnvMessage.FailedLoadEnv(absent))
        .expect(HtmlLocator.role("note"))
        .toHaveText("The bot's environment: not available yet.")
        .expect(button("Add variable"))
        .toBeAbsent()
      // Any other refusal says why.
      const refused = yield* HtmlScene.make(BotSkills, { bot: "stub" })
      refused
        .resolve(
          LoadSkills,
          BotSkillsMessage.FailedLoadSkills({ absent: false, reason: "throne did not answer" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("throne did not answer")
    }),
  )

  it.effect("people: the admin, those invited, and an invite that hands over the link", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotPeople, { bot: "stub", now: epoch + 3600_000 })
      const listed = {
        people: [{ email: "dana@example.com", invited_at: at(0) }],
        url: "https://throne.example.com/b/stub/",
        access: { app: "throne-bot-stub", drifted: false },
      }
      s.resolve(LoadPeople, BotPeopleMessage.SucceededLoadPeople({ people: listed }))
        .expect(HtmlLocator.role("region", { name: "People" }))
        .toHaveText(/Access app in step.*you.*admin.*dana@example\.com.*client.*invited 1 h ago/s)
        .expect(button("Invite"))
        .toBeDisabled()
        .type(HtmlLocator.role("textbox", { name: "Invite by email" }), "Lee@Example.com")
        .click(button("Invite"))
        .expectExact(InvitePerson)
      assert.deepStrictEqual(s.pending[0]?.command.args, { bot: "stub", email: "lee@example.com" })
      s.resolve(InvitePerson, BotPeopleMessage.SucceededInvitePerson({ email: "lee@example.com" }))
        .resolve(LoadPeople, BotPeopleMessage.SucceededLoadPeople({ people: listed }))
        .expect(Locator.text("https://throne.example.com/b/stub/"))
        .toExist()
    }),
  )

  it.effect("MCP servers: what each runs or where it is, and which throne wrote", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotMcp, { bot: "stub" })
      s.resolve(
        LoadMcp,
        BotMcpMessage.SucceededLoadMcp({
          servers: [
            {
              name: "chat",
              kind: "stdio",
              command: "throne",
              args: ["channel", "--bot", "stub"],
              url: null,
              env: {},
              headers: {},
              managed: true,
            },
            {
              name: "todoist",
              kind: "http",
              command: null,
              args: [],
              url: "https://ai.todoist.net/mcp",
              env: {},
              headers: { Authorization: "(set)" },
              managed: false,
            },
          ],
        }),
      )
        .expect(HtmlLocator.role("list"))
        .toHaveText(/chat.*stdio.*throne channel --bot stub.*written by throne/s)
        .expect(HtmlLocator.role("list"))
        .toHaveText(/todoist.*http.*https:\/\/ai\.todoist\.net\/mcp.*Authorization.*the bot's own/s)
        .expect(HtmlLocator.role("link", { name: "Ask the bot to change it" }))
        .toHaveAttribute("href", "/bot/stub")
    }),
  )

  it.effect(
    "environment: names masked, a value revealed for ten seconds, an edit typed again",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(BotEnv, { bot: "stub", running: true, now: epoch })
        s.resolve(
          LoadEnv,
          BotEnvMessage.SucceededLoadEnv({
            env: [{ name: "GITHUB_TOKEN", secret: true, provider: "age" }],
          }),
        )
          .expect(HtmlLocator.role("region", { name: "Environment" }))
          .toHaveText(/provider: age.*GITHUB_TOKEN.*••••••.*secret/s)
          .click(button("Reveal GITHUB_TOKEN"))
          .expectExact(RevealEnv)
          .resolve(
            RevealEnv,
            BotEnvMessage.SucceededRevealEnv({ name: "GITHUB_TOKEN", value: "ghp_x", at: epoch }),
          )
          .expect(button("Hide GITHUB_TOKEN"))
          .toHaveText("Hide (10s)")
          .expect(Locator.text("ghp_x"))
          .toExist()
        s.props({ bot: "stub", running: true, now: epoch + 10_001 })
          .expect(Locator.text("ghp_x"))
          .toBeAbsent()
          .click(button("Edit GITHUB_TOKEN"))
          .expect(HtmlLocator.label("Value"))
          .toHaveValue("")
          .type(HtmlLocator.label("Value"), "ghp_y")
          .click(button("Save"))
          .expectExact(PutEnv)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          bot: "stub",
          original: "GITHUB_TOKEN",
          name: "GITHUB_TOKEN",
          value: "ghp_y",
          secret: true,
        })
        s.resolve(PutEnv, BotEnvMessage.SucceededPutEnv({ name: "GITHUB_TOKEN" }))
          .emitted(
            BotEnvEvents.Noticed({ text: "Saved GITHUB_TOKEN. It applies when stub restarts." }),
          )
          .expectExact(LoadEnv)
          .resolve(LoadEnv, BotEnvMessage.SucceededLoadEnv({ env: [] }))
          .expect(Locator.text("No variables yet."))
          .toExist()
      }),
  )

  it.effect(
    "environment: a plain value shows as it is, with no Reveal, and an edit starts from it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(BotEnv, { bot: "fitty", running: true, now: epoch })
        s.resolve(
          LoadEnv,
          BotEnvMessage.SucceededLoadEnv({
            env: [
              {
                name: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
                secret: false,
                provider: "plain",
                value: "500000",
              },
            ],
          }),
        )
          .expect(HtmlLocator.role("region", { name: "Environment" }))
          .toHaveText(/CLAUDE_CODE_AUTO_COMPACT_WINDOW.*500000.*plain/s)
          .expect(button("Reveal CLAUDE_CODE_AUTO_COMPACT_WINDOW"))
          .toBeAbsent()
          .click(button("Edit CLAUDE_CODE_AUTO_COMPACT_WINDOW"))
          .expect(HtmlLocator.label("Value"))
          .toHaveValue("500000")
      }),
  )
})
