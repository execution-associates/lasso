import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fromLoginShell, programEnv } from "../src/launch.ts"
import { ompBashrc, ompShim } from "../src/omp-theme.ts"

test("a program starts from the login shell with its arguments untouched", async () => {
  const argv = fromLoginShell(["printf", "%s|", "a b", "$HOME", "it's", '"q"'])
  expect(argv.slice(0, 4)).toEqual(["bash", "-lic", 'exec "$@"', "lasso"])
  const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
  expect(await new Response(child.stdout).text()).toBe('a b|$HOME|it\'s|"q"|')
})

test("with stay, a shell takes the program's place when it exits", async () => {
  const argv = fromLoginShell(["printf", "%s|", "a b"], { stay: true })
  expect(argv.slice(0, 4)).toEqual([
    "bash",
    "-lic",
    '"$@"; if [ -n "$LASSO_OMP_CONFIG" ] && [ -f "$HOME/.lasso/omp/bashrc" ]; then exec bash --rcfile "$HOME/.lasso/omp/bashrc" -i; fi; exec bash -li',
    "lasso",
  ])
  // The shell after it reads its commands from stdin: here one echo, then EOF.
  const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "pipe" })
  child.stdin.write("echo after\n")
  child.stdin.end()
  expect(await new Response(child.stdout).text()).toContain("a b|")
  expect(await child.exited).toBe(0)
})

test("a claude typed in the shell that stays gets lasso's mod and servers again", async () => {
  const home = mkdtempSync(join(tmpdir(), "lasso-claude-again-"))
  const bin = join(home, "bin")
  const mod = join(home, "it's a mod")
  const servers = join(home, "servers.json")
  mkdirSync(bin)
  mkdirSync(mod)
  writeFileSync(servers, "{}")
  // Each run prints its arguments, then whether a claude of its own would get lasso's flags.
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nprintf '<%s>' "$@"\nenv | grep -q BASH_FUNC_claude && printf leaked\necho\n`,
  )
  chmodSync(join(bin, "claude"), 0o755)
  writeFileSync(
    join(home, ".bash_profile"),
    `PATH="${bin}:/usr/bin:/bin"\nshopt -s expand_aliases\nalias sonnet='claude --model sonnet'\nalias claude='claude --verbose'\n`,
  )
  const argv = fromLoginShell(
    [
      "claude",
      "--plugin-dir",
      mod,
      "--model",
      "opus",
      "--session-id",
      "s1",
      "--permission-mode",
      "plan",
      "--settings",
      '{"theme":"x"}',
      "--mcp-config",
      servers,
      "--append-system-prompt",
      "Two\nlines",
      "the first prompt",
    ],
    { stay: true },
  )
  const child = Bun.spawn([...argv], {
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  child.stdin.write(
    `echo ==; sonnet -c\necho ==; \\claude 'a new prompt'\necho ==; \\claude update\necho ==; \\claude /wrap\necho ==; \\claude --strict-mcp-config\nrm '${servers}'\necho ==; \\claude\n`,
  )
  child.stdin.end()
  const [first, aliased, prompted, update, slash, strict, bare] = (
    await new Response(child.stdout).text()
  )
    .split("==\n")
    .map((one) => one.trimEnd())
  const plugin = `<--plugin-dir=${mod}>`
  const settings = '<--settings={"theme":"x"}>'
  const config = `<--mcp-config=${servers}>`
  const note = "<--append-system-prompt=Two\nlines>"
  expect(first).toContain("<the first prompt>")
  expect(aliased).toBe(`${plugin}${settings}${config}${note}<--verbose><--model><sonnet><-c>`)
  expect(prompted).toBe(`${plugin}${settings}${config}${note}<a new prompt>`)
  expect(update).toStartWith("<update>")
  expect(slash).toBe(`${plugin}${settings}${config}${note}</wrap>`)
  expect(strict).toBe(`${plugin}${settings}${note}<--strict-mcp-config>`)
  // Lasso deletes an old MCP config: the session still starts, without it.
  expect(bare).toBe(`${plugin}${settings}${note}`)
})

test("programs are told to draw pictures without kitty's Unicode placeholders", () => {
  expect(programEnv(undefined)).toEqual({ PI_NO_KITTY_PLACEHOLDERS: "1" })
  expect(programEnv({ A: "b" })).toEqual({ PI_NO_KITTY_PLACEHOLDERS: "1", A: "b" })
  expect(programEnv({ PI_NO_KITTY_PLACEHOLDERS: "0" }).PI_NO_KITTY_PLACEHOLDERS).toBe("0")
})

test("lasso's omp shim adds the terminal's theme overlay and runs the real omp", async () => {
  const root = mkdtempSync(join(tmpdir(), "lasso-omp-shim-"))
  const bin = join(root, "bin")
  const real = join(root, "real")
  mkdirSync(bin)
  mkdirSync(real)
  writeFileSync(join(bin, "omp"), ompShim)
  chmodSync(join(bin, "omp"), 0o755)
  writeFileSync(join(real, "omp"), '#!/bin/sh\nprintf "%s\\n" "$@"\n')
  chmodSync(join(real, "omp"), 0o755)
  const overlay = join(root, "theme.yml")
  writeFileSync(overlay, "theme: {}\n")
  const run = async (env: Record<string, string>) => {
    const child = Bun.spawn([join(bin, "omp"), "-c", "hello"], {
      env: { PATH: `${bin}:${real}:/usr/bin:/bin`, ...env },
      stdout: "pipe",
      stderr: "pipe",
    })
    return new Response(child.stdout).text()
  }
  expect(await run({ LASSO_OMP_CONFIG: overlay })).toBe(`--config\n${overlay}\n-c\nhello\n`)
  expect(await run({})).toBe(`-c\nhello\n`)
  expect(readFileSync(join(bin, "omp"), "utf8")).toBe(ompShim)
  // A PATH entry naming the same directory with a trailing slash must not
  // re-exec the shim forever.
  const child = Bun.spawn([join(bin, "omp"), "-c", "hello"], {
    env: { PATH: `${bin}/:${real}:/usr/bin:/bin`, LASSO_OMP_CONFIG: overlay },
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(await new Response(child.stdout).text()).toBe(`--config\n${overlay}\n-c\nhello\n`)
  expect(await child.exited).toBe(0)
})

test("lasso's rcfile keeps the login profile and puts the omp shim first on PATH", async () => {
  const home = mkdtempSync(join(tmpdir(), "lasso-omp-home-"))
  mkdirSync(join(home, ".lasso", "omp", "bin"), { recursive: true })
  writeFileSync(join(home, ".bash_profile"), "MARK=yes\nPATH=/usr/bin:/bin\n")
  writeFileSync(join(home, ".lasso", "omp", "bin", "omp"), "#!/bin/sh\nexit 0\n")
  chmodSync(join(home, ".lasso", "omp", "bin", "omp"), 0o755)
  writeFileSync(join(home, ".lasso", "omp", "bashrc"), ompBashrc)
  const child = Bun.spawn(["bash", "--rcfile", join(home, ".lasso", "omp", "bashrc"), "-i"], {
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  child.stdin.write('echo "$MARK|$PATH"\n')
  child.stdin.end()
  expect(await new Response(child.stdout).text()).toContain(
    `yes|${join(home, ".lasso", "omp", "bin")}:/`,
  )
  await child.exited
})
