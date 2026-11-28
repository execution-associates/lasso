import { expect, test } from "bun:test"
import { fromLoginShell } from "../src/launch.ts"

test("a program starts from the login shell with its arguments untouched", async () => {
  const argv = fromLoginShell(["printf", "%s|", "a b", "$HOME", "it's", '"q"'])
  expect(argv.slice(0, 4)).toEqual(["bash", "-lic", 'exec "$@"', "lasso"])
  const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
  expect(await new Response(child.stdout).text()).toBe('a b|$HOME|it\'s|"q"|')
})
