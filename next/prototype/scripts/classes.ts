// Fails when a view reaches past the scales: an arbitrary Tailwind value
// ([...]) in a class string anywhere under src/, outside the documented
// exceptions below. Run by `bun run check`.
import { readdirSync, readFileSync, statSync } from "node:fs"

const root = new URL("../src/", import.meta.url).pathname

/** Arbitrary values allowed, each with why. */
const exceptions: ReadonlyArray<{ readonly token: string; readonly why: string }> = []

const files = (dir: string): Array<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = `${dir}${name}`
    return statSync(path).isDirectory() ? files(`${path}/`) : path.endsWith(".ts") ? [path] : []
  })

const problems: Array<string> = []
for (const file of files(root)) {
  const text = readFileSync(file, "utf8")
  // Class strings: the arguments of .class(...) and the *Class constants are string literals.
  for (const match of text.matchAll(/"([^"\n]*)"/g)) {
    for (const token of match[1]!.split(/\s+/)) {
      // A utility's arbitrary value (p-[13px], grid-cols-[...]) or an arbitrary variant ([&_svg]:...).
      if (!/^[!@a-z0-9:/_-]*-\[[^\]]+\]/.test(token) && !/^([a-z0-9@/-]+:)*\[[^\]]+\]:/.test(token))
        continue
      if (exceptions.some((one) => one.token === token)) continue
      const line = text.slice(0, match.index).split("\n").length
      problems.push(`${file.slice(root.length)}:${line}: ${token}`)
    }
  }
}
if (problems.length > 0) {
  console.error(`Arbitrary Tailwind values outside the scales:\n${problems.join("\n")}`)
  process.exit(1)
}
console.log("classes: no arbitrary values")
