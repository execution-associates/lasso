import { mkdir, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { AgentAskView } from "../src/agent-asks.ts"
import { installCli, type System } from "./system.ts"

export async function setupTargets(s: System) {
  const bot = "lookout"
  const folder = join(s.home, "bots", bot)
  await mkdir(folder)
  // Both sessions use the same PATH, including on a supervisor restart.
  const cli = join(s.home, "bin/claude")
  for (const kind of ["agent", "bot"] as const) {
    await installCli(s.home, kind)
    await rename(cli, `${cli}-${kind}`)
  }
  await writeFile(
    cli,
    `#!/bin/sh
if [ "$PWD" = "${folder}" ]; then exec "$0-bot" "$@"; fi
exec "$0-agent" "$@"
`,
    { mode: 0o755 },
  )

  const prompt = "Watch the harbor for incidents"
  const { address } = await s.tool<{ address: string }>("create_agent", {
    scratch: true,
    title: "Harbor watch",
    prompt,
  })
  await s.tool("create_bot", { name: bot, folder, autostart: false })
  await s.tool("connect_bot", { name: bot })
  await s.tool("start_bot", { name: bot })
  await s.until(async () => {
    const { bots } = await s.api<{ bots: Array<{ name: string; connected: boolean }> }>("chat/bots")
    return bots.some((one) => one.name === bot && one.connected)
  }, "lookout connected through the relay")
  const screen = () => s.tool<{ text: string }>("read_agent", { agent: address })
  await s.until(async () => (await screen()).text.includes(`Echo ${prompt}`), "agent's first turn")

  const command = "ls harbor-cache"
  const permission = async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
    return asks.find(
      (one) => one.agent.address === address && one.question === `Allow Bash: ${command}?`,
    )
  }
  return {
    address,
    bot,
    async block() {
      await s.tool("send_agent", {
        agent: address,
        message: `PERMIT: ${command}`,
        expect_reply: false,
      })
      await s.until(permission, "agent blocked on permission")
    },
    async unblock() {
      await s.until(permission, "permission still pending after restart")
      await Bun.$`hc keys ${address} 2`.env(s.env).quiet()
      await s.until(
        async () => (await screen()).text.includes(`Denied ${command}`),
        "dialog answered",
      )
    },
    async receipts() {
      // Only model inputs count, not terminal echoes, assistant output or queued chat events.
      const agent: string[] = []
      const relay: string[] = []
      const projects = join(s.home, ".claude/projects")
      for await (const file of new Bun.Glob("*/*.jsonl").scan({ cwd: projects, absolute: true })) {
        const transcript = await Bun.file(file).text()
        let target: string[] | undefined
        for (const line of transcript.split("\n")) {
          if (!line) continue
          const row = JSON.parse(line)
          if (row.type !== "user") continue
          const input: string = row.message.content
          if (row.cwd === folder) target = relay
          else if (input === prompt) target = agent
          if (target) {
            for (const text of input.split("\n")) {
              if (text.startsWith("[MCP event]")) target.push(text)
            }
          }
        }
      }
      return { agent, bot: relay }
    },
  }
}
