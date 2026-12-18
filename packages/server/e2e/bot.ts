import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import type { Bot } from "@lasso/protocol"
import { chooseMenu, installCli, type System } from "./system.ts"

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
  async function exchange(text: string, expected: string) {
    const { message } = await s.api<{ message: Message }>(path, { text })
    const reply = await s.until(async () => {
      const { messages } = await s.api<{ messages: Message[] }>(path)
      return messages.find((one) => one.in_reply_to === message.id && one.done)
    }, `relay reply to ${text}`)
    assert.equal(reply.text, expected)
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
}
