import { expect, test } from "bun:test"
import { fromLoginShell, programEnv } from "../src/launch.ts"

test("a program starts from the login shell with its arguments untouched", async () => {
  const argv = fromLoginShell(["printf", "%s|", "a b", "$HOME", "it's", '"q"'])
  expect(argv.slice(0, 4)).toEqual(["bash", "-lic", 'exec "$@"', "lasso"])
  const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
  expect(await new Response(child.stdout).text()).toBe('a b|$HOME|it\'s|"q"|')
})

test("with stay, a shell takes the program's place when it exits", async () => {
  const argv = fromLoginShell(["printf", "%s|", "a b"], { stay: true })
  expect(argv.slice(0, 4)).toEqual(["bash", "-lic", '"$@"; exec bash -li', "lasso"])
  // The shell after it reads its commands from stdin: here one echo, then EOF.
  const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "pipe" })
  child.stdin.write("echo after\n")
  child.stdin.end()
  expect(await new Response(child.stdout).text()).toContain("a b|")
  expect(await child.exited).toBe(0)
})

test("programs are told to draw pictures without kitty's Unicode placeholders", () => {
  expect(programEnv(undefined)).toEqual({ PI_NO_KITTY_PLACEHOLDERS: "1" })
  expect(programEnv({ A: "b" })).toEqual({ PI_NO_KITTY_PLACEHOLDERS: "1", A: "b" })
  expect(programEnv({ PI_NO_KITTY_PLACEHOLDERS: "0" }).PI_NO_KITTY_PLACEHOLDERS).toBe("0")
})
