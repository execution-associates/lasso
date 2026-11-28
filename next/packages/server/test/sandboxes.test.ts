import { expect, test } from "bun:test"
import {
  ensureSandbox,
  parseForward,
  guestFnox,
  type RunCommand,
  sandboxPlace,
  sandboxVia,
  sandboxYaml,
} from "../src/sandboxes.ts"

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
  const inputs: Array<string> = []
  let hasClaude = false
  let hasFnox = false
  let machines: Array<{ name: string }> = []
  const run: RunCommand = async (argv, _cwd, stdin) => {
    const line = argv.join(" ")
    calls.push(line)
    if (stdin !== undefined) inputs.push(stdin)
    if (line.includes(`test -x ${guestFnox}`)) return { code: hasFnox ? 0 : 1, output: "" }
    if (line.includes("mise use -g fnox")) {
      hasFnox = true
      return { code: 0, output: "" }
    }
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
  const keyed = { ...spec, ageIdentity: "AGE-SECRET-KEY-1TEST" }
  expect(await ensureSandbox(keyed, run)).toBe("lasso-bot-jess")
  expect(await ensureSandbox(keyed, run)).toBe("lasso-bot-jess")
  expect(calls.filter((line) => line.includes("install.sh")).length).toBe(1)
  expect(calls.filter((line) => line.includes("mise use -g fnox")).length).toBe(1)
  // The key goes in on stdin, to fnox's default place in the sandbox's home.
  expect(inputs).toEqual(["AGE-SECRET-KEY-1TEST\n", "AGE-SECRET-KEY-1TEST\n"])
  expect(calls.some((line) => line.includes("AGE-SECRET-KEY"))).toBe(false)
  expect(calls.filter((line) => line.includes(".config/fnox/age.txt")).length).toBe(2)
  const added = calls.filter((line) => line.startsWith("hc machine add"))
  expect(added.length).toBe(1)
  expect(added[0]).toContain(`--via ${sandboxVia("jess")}`)
  await Bun.$`rm -rf ${process.env.LASSO_STATE_DIR}`.quiet()
})

test("a sandboxed bot's store is driven inside its sandbox, the value on stdin", async () => {
  const calls: Array<{ line: string; stdin: string | undefined }> = []
  let ensured = 0
  const place = sandboxPlace(
    "jess",
    "/home/x/bots/jess",
    async () => ensured++,
    async (argv, _cwd, stdin) => {
      calls.push({ line: argv.join(" "), stdin })
      return { code: 0, output: "noise", stdout: "{}" }
    },
  )
  expect(place.file).toBe("/home/x/bots/jess/fnox.toml")
  expect(place.config).toBe("/home/dev/bot/fnox.toml")
  await place.prepare?.()
  const ran = await place.run(["set", "A"], "v")
  expect(ensured).toBe(1)
  expect(ran.stdout).toBe("{}")
  expect(calls[0]?.line).toBe(
    `isb exec -T -q -u dev -w /home/dev/bot -e FNOX_NON_INTERACTIVE=1 lasso-bot-jess -- ${guestFnox} set A`,
  )
  expect(calls[0]?.stdin).toBe("v")
  await place.run(["list"])
  expect(calls[1]?.line.startsWith("isb exec -n -q")).toBe(true)
})

test("a forward can open a sandbox port onto another address this machine reaches", () => {
  const yaml = sandboxYaml({ ...spec, forwards: [8397, "8481:10.83.115.1:8481"] })
  expect(yaml).toContain("listen: tcp:127.0.0.1:8397\n        connect: tcp:127.0.0.1:8397")
  expect(yaml).toContain("listen: tcp:127.0.0.1:8481\n        connect: tcp:10.83.115.1:8481")
  expect(parseForward("8481:10.83.115.1:8481")).toEqual({
    port: 8481,
    host: "10.83.115.1",
    hostPort: 8481,
  })
  expect(parseForward("nope")).toBeNull()
  expect(parseForward("1:host:99999")).toBeNull()
  expect(parseForward(0)).toBeNull()
})
