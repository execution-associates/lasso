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
