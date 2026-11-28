import { expect, test } from "bun:test"
import { ensureSandbox, type RunCommand, sandboxVia, sandboxYaml } from "../src/sandboxes.ts"

const spec = { name: "jess", folder: "/home/x/bots/jess", forwards: [28787, 8731] }

test("the sandbox mounts only the bot's folder and forwards only the named ports", () => {
  const yaml = sandboxYaml(spec)
  expect(yaml).toContain("container_name: lasso-bot-jess")
  expect(yaml).toContain('- "/home/x/bots/jess:/home/dev/bot"')
  expect(yaml.match(/^ {6}- "/gm)?.length).toBe(1)
  expect(yaml).toContain("expires: never")
  expect(yaml).toContain("listen: tcp:127.0.0.1:28787")
  expect(yaml).toContain("connect: tcp:127.0.0.1:8731")
  expect(yaml.match(/bind: guest/g)?.length).toBe(2)
  expect(sandboxYaml({ ...spec, forwards: [] })).not.toContain("ports:")
})

test("ensuring twice installs and adds the machine only once", async () => {
  process.env.LASSO_STATE_DIR = `${import.meta.dir}/.tmp-state`
  const calls: Array<string> = []
  let hasClaude = false
  let machines: Array<{ name: string }> = []
  const run: RunCommand = async (argv) => {
    const line = argv.join(" ")
    calls.push(line)
    if (line.includes("command -v claude")) return { code: hasClaude ? 0 : 1, output: "" }
    if (line.includes("install.sh")) {
      hasClaude = true
      return { code: 0, output: "" }
    }
    if (line.startsWith("hc machine ls")) return { code: 0, output: JSON.stringify({ machines }) }
    if (line.startsWith("hc machine add")) {
      machines = [{ name: "lasso-bot-jess" }]
      return { code: 0, output: "{}" }
    }
    return { code: 0, output: "" }
  }
  expect(await ensureSandbox(spec, run)).toBe("lasso-bot-jess")
  expect(await ensureSandbox(spec, run)).toBe("lasso-bot-jess")
  expect(calls.filter((line) => line.includes("install.sh")).length).toBe(1)
  const added = calls.filter((line) => line.startsWith("hc machine add"))
  expect(added.length).toBe(1)
  expect(added[0]).toContain(`--via ${sandboxVia("jess")}`)
  await Bun.$`rm -rf ${process.env.LASSO_STATE_DIR}`.quiet()
})
