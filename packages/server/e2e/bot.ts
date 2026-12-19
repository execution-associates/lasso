import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import type { Bot } from "@lasso/protocol"
import { expect } from "bun:test"
import { askEvent, chooseMenu, installCli, type System } from "./system.ts"

interface Message {
  id: string
  role: string
  text: string
  in_reply_to?: string
  done: boolean
}

export async function run(s: System) {
  await installCli(s.home, "bot")
  const folder = `${s.home}/bots/echo`
  await mkdir(folder)
  await s.api("bots", { name: "echo", folder, autostart: false })
  const { page } = s
  await page.goto(`${s.base}/bot/echo/chat`)
  const connect = 'xpath///button[normalize-space(.)="Connect"]'
  await page.waitForSelector(connect)
  await page.focus(connect)
  await page.keyboard.press("Enter")
  await page.waitForFunction(() =>
    document.body.innerText.includes("echo is connected to lasso's chat"),
  )

  async function launch(action: "Start" | "Restart", previous?: string) {
    await chooseMenu(page, 'button[aria-label="More for echo"]', action)
    return s.until(async () => {
      const { bot } = await s.api<{ bot: Bot }>("bots/echo")
      if (!bot.terminal || bot.terminal === previous) return false
      const { bots } = await s.api<{ bots: Array<{ name: string; connected: boolean }> }>(
        "chat/bots",
      )
      return bots.some((one) => one.name === "echo" && one.connected) && bot.terminal
    }, `${action}: new bot session connected through relay`)
  }

  const path = "chat/bots/echo/messages"
  async function reply(text: string) {
    const { message } = await s.api<{ message: Message }>(path, { text })
    return s.until(async () => {
      const { messages } = await s.api<{ messages: Message[] }>(path)
      return messages.find((one) => one.in_reply_to === message.id && one.done)
    }, `relay reply to ${text}`)
  }
  async function exchange(text: string, expected: string) {
    const got = await reply(text)
    assert.equal(got.text, expected)
    await page.waitForFunction((answer) => document.body.innerText.includes(answer), {}, expected)
  }

  const terminal = await launch("Start")
  await exchange("first message", "Received: first message")
  await launch("Restart", terminal)
  await page.reload()
  await page.waitForFunction(() => document.body.innerText.includes("Received: first message"))
  await exchange("second message", "After first message: second message")
  const { messages } = await s.api<{ messages: Message[] }>(path)
  assert.deepEqual(
    messages.map((one) => [one.role, one.text]),
    [
      ["person", "first message"],
      ["bot", "Received: first message"],
      ["person", "second message"],
      ["bot", "After first message: second message"],
    ],
  )

  // The bot asks twice through its relay; the person answers one and
  // dismisses the other, and the ask event log has each change.
  const askOf = async (question: string) => {
    const { text } = await reply(`ASK: ${question}`)
    const id = /^Asked (\S+)$/.exec(text)?.[1]
    assert.ok(id, text)
    return id
  }
  // The person answers them in the bot page's Asks pane, beside the chat.
  const press = async (selector: string) => {
    const button = await page.waitForSelector(selector, { visible: true })
    await button!.click()
  }
  const answered = await askOf("Which tide should we sail on?")
  await press('xpath///button[contains(normalize-space(.),"Alpha")]')
  await s.until(async () => !(await page.$("button.ask-drop")), "answered ask to leave the pane")
  const dropped = await askOf("Should we paint the hull?")
  await press("button.ask-drop")
  const bot = { bot: "echo" }
  expect(await askEvent(s.home, answered, "raised")).toMatchObject({
    source: "bot",
    asker: bot,
    question: "Which tide should we sail on?",
    why: "The journey needs a decision.",
    category: "other",
    options: [
      { id: "alpha", label: "Alpha" },
      { id: "beta", label: "Beta" },
    ],
    state: "open",
    revision: 1,
  })
  expect(await askEvent(s.home, answered, "answered")).toMatchObject({
    asker: bot,
    state: "answered",
    answer: { choice: "alpha", label: "Alpha" },
    settled_by: "person",
  })
  expect(await askEvent(s.home, dropped, "raised")).toMatchObject({ asker: bot, state: "open" })
  expect(await askEvent(s.home, dropped, "dismissed")).toMatchObject({
    asker: bot,
    question: "Should we paint the hull?",
    state: "dismissed",
    settled_by: "person",
  })
}
