import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { epoch } from "../domain/chat.fixtures.ts"
import type { BotConnection } from "./client.ts"
import {
  BotConnections,
  BotConnectionsEvents,
  BotConnectionsMessage,
  LoadConnections,
} from "./Connections.ts"
import {
  BotSettings,
  BotSettingsEvents,
  BotSettingsMessage,
  LoadBotBrowsers,
  SaveSettings,
} from "./Settings.ts"

const server = (name: string, command: string, args: Array<string>, env: Array<string> = []) => ({
  name,
  kind: "stdio" as const,
  command,
  args,
  url: null,
  env: Object.fromEntries(env.map((one) => [one, `\${${one}}`])),
  headers: {},
  managed: name === "lasso-chat",
})

// flaco's connections as the server sorts them.
const flaco: ReadonlyArray<BotConnection> = [
  {
    name: "lasso-chat",
    role: "channel",
    launched: true,
    capability: "declared",
    carries: "lasso's chat: people, messages, asks and jobs",
    live: null,
    note: "lasso reached its terminal 4 s ago",
    server: {
      ...server("lasso-chat", "", []),
      kind: "http" as const,
      command: null,
      url: "http://127.0.0.1:8390/mcp",
      headers: { Authorization: "${secret}" },
    },
  },
  {
    name: "whatsapp-channel",
    role: "channel",
    launched: true,
    capability: "declared",
    carries: "WhatsApp messages",
    live: "up",
    note: null,
    server: server("whatsapp-channel", "bun", ["run", "/x/whatsapp-channel.ts"], ["WA_SELF_JIDS"]),
  },
  {
    name: "gmail-channel",
    role: "channel",
    launched: false,
    capability: "declared",
    carries: "Gmail mail",
    live: "up",
    note: "can be a channel — off: it runs as a tool server only, and pushes nothing to the bot",
    server: server("gmail-channel", "bun", ["run", "/x/shim/server.ts"]),
  },
  {
    name: "mattermost-flaco",
    role: "tools",
    launched: false,
    capability: "unknown",
    carries: null,
    live: "down",
    note: "not running under the bot's session",
    server: server("mattermost-flaco", "/x/bin/mattermost-mcp", []),
  },
]

const props = {
  bot: "flaco",
  launched: ["lasso-chat", "whatsapp-channel"],
  running: true,
  chat: "present" as const,
  connected: true,
}

const card = (name: RegExp) => HtmlLocator.role("listitem", { name })

describe("a bot's connections", () => {
  it.effect("channels and tool servers are told apart, in words and by their mark", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotConnections, props)
      s.resolve(LoadConnections, BotConnectionsMessage.SucceededLoad({ connections: flaco }))
      // The Lasso channel panel lists what sends it messages now.
      s.expect(HtmlLocator.role("list", { name: "Sending flaco messages now" })).toHaveText(
        /lasso-chat.*whatsapp-channel.*WhatsApp messages · running.*gmail-channel.*Gmail mail · \(off\)/s,
      )
      s.expect(card(/^whatsapp-channel: channel$/)).toHaveText(
        /CHANNEL|channel.*stdio · bun run …\/whatsapp-channel\.ts.*Channel: delivers WhatsApp messages to flaco/is,
      )
      s.expect(card(/^gmail-channel: channel, off$/)).toHaveText(/Can be a channel — off/)
      s.expect(card(/^mattermost-flaco: tools$/)).toHaveText(
        /Tools only: the bot calls them; it delivers nothing.*not running/s,
      )
      // A tool server has no channel switch; lasso-chat is the panel's, not a card.
      s.expect(HtmlLocator.role("switch", { name: "mattermost-flaco as a channel" })).toBeAbsent()
      s.expect(card(/^lasso-chat/)).toBeAbsent()
      // The filter.
      s.click(HtmlLocator.role("radio", { name: "Tools 1" }))
      s.expect(card(/^whatsapp-channel/)).toBeAbsent()
      s.expect(card(/^mattermost-flaco/)).toExist()
      s.click(HtmlLocator.role("radio", { name: "Channels 2" }))
      s.expect(card(/^mattermost-flaco/)).toBeAbsent()
    }),
  )

  it.effect("a channel's switch is told to the settings", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotConnections, props)
      s.resolve(LoadConnections, BotConnectionsMessage.SucceededLoad({ connections: flaco }))
      s.click(HtmlLocator.role("switch", { name: "gmail-channel as a channel" })).emitted(
        BotConnectionsEvents.ToggledChannel({ server: "gmail-channel" }),
      )
    }),
  )

  it.effect("turning a channel on in Connections saves it in the launch, then restarts", () =>
    Effect.gen(function* () {
      const bot = {
        name: "flaco",
        folder: "/home/you/bots/flaco",
        machine: null,
        model: null,
        profile: null,
        channel: "lasso-chat",
        channels: ["lasso-chat", "whatsapp-channel"],
        args: [],
        ownMcpOnly: true,
        autostart: true,
        held: false,
        terminal: "t5",
        status: null,
      }
      const s = yield* HtmlScene.make(BotSettings, {
        bot,
        tab: "connections",
        state: "running",
        where: "devbox",
        reach: null,
        profiles: [],
        now: epoch,
        chat: "present",
        connected: true,
        pictureRev: 0,
      })
      s.resolve(LoadBotBrowsers, BotSettingsMessage.SucceededBrowsers({ names: [] }))
      s.expect(HtmlLocator.role("button", { name: "Save & restart" })).toBeDisabled()
      // The launch line already names its channels.
      s.childEmit(
        BotConnections,
        "flaco",
        BotConnectionsEvents.ToggledChannel({ server: "gmail-channel" }),
      )
      s.click(HtmlLocator.role("button", { name: "Save & restart" })).expectExact(SaveSettings)
      const { spec, restart } = s.pending[0]!.command.args as {
        spec: { channel: string | null; channels: Array<string> }
        restart: boolean
      }
      assert.strictEqual(restart, true)
      assert.strictEqual(spec.channel, "lasso-chat")
      assert.deepStrictEqual(spec.channels, ["whatsapp-channel", "gmail-channel"])
      s.resolve(
        SaveSettings,
        BotSettingsMessage.CompletedSave({ restart: true, reason: null }),
      ).emitted(
        BotSettingsEvents.ChangedBot(),
        BotSettingsEvents.Noticed({ text: "flaco saved and restarting" }),
      )
    }),
  )
})
