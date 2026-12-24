import { defaultKinds, type Terminal } from "@throne/protocol"
import { afterEach, describe, expect, it } from "vitest"
import {
  allowNotifications,
  noticeKey,
  newTabHref,
  noticesOf,
  notificationPermission,
  raise,
  toRaise,
} from "./desktop.ts"

const terminal = (over: Partial<Terminal>): Terminal => ({
  address: "t1",
  name: "t1",
  title: "Fix the build",
  cwd: "/work",
  program: "claude",
  live: true,
  status: { state: "blocked", kind: "permission", msg: "approve Bash(rm -rf dist)" },
  statusMs: 2_000,
  turn: 1,
  labels: {},
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...over,
})

const ask = {
  id: "ask_1",
  bot: "jessica",
  question: "Pay the invoice?",
  state: "open",
  category: "money",
  created_at: new Date(3_000).toISOString(),
}

describe("desktop notices", () => {
  it("say what the server's push says", () => {
    const all = noticesOf([
      { kind: "agent", terminal: terminal({}), at: 2_000 },
      { kind: "ask", ask, at: 3_000 },
      {
        kind: "ask",
        ask: {
          ...ask,
          id: "aask_2",
          bot: "",
          agent: { address: "t2", source: "tool", title: "Ship it", page: "/agent/t2" },
        },
        at: 3_000,
      },
      {
        kind: "bot",
        bot: {
          name: "stub",
          held: false,
          health: { down: true, since: null, state: "gone", reason: "its terminal ended" },
        },
        at: 4_000,
      },
    ])
    expect(all.map((one) => [one.kind, one.notice.title, one.notice.body, one.notice.tag])).toEqual(
      [
        ["agent_permission", "Fix the build wants to run", "Bash(rm -rf dist)", "agent:t1"],
        ["bot_ask", "jessica", "Pay the invoice?", "ask:ask_1"],
        ["agent_question", "Ship it asks", "Pay the invoice?", "ask:aask_2"],
        ["bot_down", "stub is gone", "its terminal ended", "bot-alert:stub"],
      ],
    )
  })

  it("raise only what is new, arrived after the page opened, of a chosen kind", () => {
    const [agent, bot] = noticesOf([
      { kind: "agent", terminal: terminal({}), at: 2_000 },
      { kind: "ask", ask, at: 3_000 },
    ])
    if (!agent || !bot) throw new Error("expected two notices")
    // Waiting before the page opened: on the screen already.
    expect(toRaise(new Set(), [agent, bot], defaultKinds, 2_500)).toEqual([bot])
    // Shown last time: not again.
    expect(toRaise(new Set([noticeKey(bot)]), [agent, bot], defaultKinds, 0)).toEqual([agent])
    // A kind turned off here.
    expect(toRaise(new Set(), [agent, bot], { ...defaultKinds, bot_ask: false }, 0)).toEqual([
      agent,
    ])
  })

  it("raise a dialog again when it asks something else", () => {
    const [first] = noticesOf([{ kind: "agent", terminal: terminal({}), at: 2_000 }])
    const [next] = noticesOf([
      {
        kind: "agent",
        terminal: terminal({
          status: { state: "blocked", kind: "permission", msg: "approve Bash(ls)" },
        }),
        at: 2_000,
      },
    ])
    if (!first || !next) throw new Error("expected notices")
    expect(toRaise(new Set([noticeKey(first)]), [next], defaultKinds, 0)).toEqual([next])
  })

  describe("raise", () => {
    const calls: Array<[string, unknown]> = []
    const app = globalThis as { __TAURI_INTERNALS__?: unknown }
    afterEach(() => {
      delete app.__TAURI_INTERNALS__
      calls.length = 0
    })

    it("hands the app the item's page, which a click opens", async () => {
      app.__TAURI_INTERNALS__ = {
        invoke: (command: string, args: unknown) => (
          calls.push([command, args]),
          Promise.resolve()
        ),
      }
      await raise({
        title: "Fix the build asks",
        body: "Ship it?",
        url: "/agent/t1",
        tag: "ask:a1",
      })
      expect(calls).toEqual([
        [
          "notify",
          { title: "Fix the build asks", body: "Ship it?", url: "/agent/t1", tag: "ask:a1" },
        ],
      ])
    })

    it("falls back to the notification plugin in an app without notify", async () => {
      app.__TAURI_INTERNALS__ = {
        invoke: (command: string, args: unknown) => {
          calls.push([command, args])
          return command === "notify"
            ? Promise.reject(new Error("unknown command"))
            : Promise.resolve()
        },
      }
      await raise({ title: "Fix the build asks", body: "Ship it?", url: "/agent/t1" })
      expect(calls[1]).toEqual([
        "plugin:notification|notify",
        { options: { title: "Fix the build asks", body: "Ship it?", extra: { url: "/agent/t1" } } },
      ])
    })
  })

  describe("permission", () => {
    const app = globalThis as { __TAURI_INTERNALS__?: unknown }
    const answering = (answers: Record<string, unknown>) => {
      const asked: Array<string> = []
      app.__TAURI_INTERNALS__ = {
        invoke: (command: string) => {
          asked.push(command)
          return command in answers
            ? Promise.resolve(answers[command])
            : Promise.reject(new Error("unknown command"))
        },
      }
      return asked
    }
    afterEach(() => {
      delete app.__TAURI_INTERNALS__
    })

    it("reads what the system allows, and unknown from an app that cannot say", async () => {
      answering({ notify_permission: "blocked" })
      expect(await notificationPermission()).toBe("blocked")
      answering({})
      expect(await notificationPermission()).toBe("unknown")
      delete app.__TAURI_INTERNALS__
      expect(await notificationPermission()).toBe("unknown")
    })

    it("does not ask again when the system blocks it", async () => {
      const asked = answering({
        notify_permission: "blocked",
        "plugin:notification|request_permission": "granted",
      })
      expect(await allowNotifications()).toBe(false)
      expect(asked).toEqual(["notify_permission"])
    })

    it("asks the plugin in an app without notify_permission", async () => {
      answering({
        "plugin:notification|is_permission_granted": false,
        "plugin:notification|request_permission": "granted",
      })
      expect(await allowNotifications()).toBe(true)
    })
  })
})

describe("newTabHref", () => {
  const click = (html: string, init: MouseEventInit = {}) => {
    document.body.innerHTML = html
    const target = document.querySelector("[data-hit]") ?? document.body
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
    Object.defineProperty(event, "target", { value: target })
    return event
  }

  it("opens a target=_blank link, from inside it too", () => {
    expect(
      newTabHref(
        click(`<a href="https://claude.ai/artifact/x" target="_blank"><span data-hit>x</span></a>`),
      ),
    ).toBe("https://claude.ai/artifact/x")
  })

  it("leaves a link that stays in the page to the page", () => {
    expect(newTabHref(click(`<a data-hit href="/agent/t1">t1</a>`))).toBeNull()
  })

  it("opens any link clicked with the middle button or a modifier", () => {
    expect(
      newTabHref(click(`<a data-hit href="https://example.com/">x</a>`, { metaKey: true })),
    ).toBe("https://example.com/")
    expect(newTabHref(click(`<a data-hit href="https://example.com/">x</a>`, { button: 1 }))).toBe(
      "https://example.com/",
    )
  })

  it("leaves a download to the app, even clicked with a modifier", () => {
    expect(
      newTabHref(
        click(`<a data-hit href="https://throne.example/api/file/raw?download=1" download>x</a>`, {
          metaKey: true,
        }),
      ),
    ).toBeNull()
  })

  it("never opens what a browser tab cannot show safely", () => {
    expect(
      newTabHref(click(`<a data-hit href="javascript:alert(1)" target="_blank">x</a>`)),
    ).toBeNull()
  })

  it("leaves a click the page already handled, and the right button", () => {
    const handled = click(`<a data-hit href="https://example.com/" target="_blank">x</a>`)
    handled.preventDefault()
    expect(newTabHref(handled)).toBeNull()
    expect(
      newTabHref(
        click(`<a data-hit href="https://example.com/" target="_blank">x</a>`, { button: 2 }),
      ),
    ).toBeNull()
  })
})
