// An omp process launched before plan review hooks existed. Its session is
// open while the terminal waits for a decision, with no extension to answer it.
import { closeSync, copyFileSync, mkdirSync, openSync, writeFileSync } from "node:fs"

if (process.argv[2] === "models") {
  console.log(JSON.stringify({ models: [{ selector: "example/fast", contextWindow: 272_000 }] }))
  process.exit(0)
}

writeFileSync("/proc/self/comm", "omp")
const bucket = process.cwd().replaceAll("/", "-")
const root = `${process.env.HOME}/.omp/agent/sessions/${bucket}/review`
mkdirSync(`${root}/local`, { recursive: true })
writeFileSync(`${root}/local/crossing.md`, "# Crossing\n\nCross the harbor at high tide")
const fd = openSync(`${root}.jsonl`, "w")
const header = () =>
  JSON.stringify({ type: "session", cwd: process.cwd(), timestamp: new Date() }) + "\n"
const message = (role: string, text: string) =>
  JSON.stringify({
    type: "message",
    id: role,
    timestamp: new Date(),
    message: {
      role,
      content: [{ type: "text", text }],
      ...(role === "assistant"
        ? {
            provider: "example",
            model: "fast",
            usage: { input: 900, cacheRead: 249_000, cacheWrite: 0, output: 100 },
          }
        : {}),
    },
  }) + "\n"
writeFileSync(fd, header() + message("user", "Plan the crossing"))
writeFileSync(
  fd,
  JSON.stringify({
    type: "mode_change",
    mode: "plan",
    data: { planFilePath: "local://crossing.md" },
  }) +
    "\n" +
    '{"type":"custom"}\n'.repeat(20),
)
process.stdin.setRawMode(true)
const msg = Buffer.from("Review plan: crossing").toString("base64")
process.stdout.write(`\x1b]7501;state=blocked:kind=permission:app=omp:msg=${msg}\x1b\\`)
process.stdin.once("data", () => {
  writeFileSync(
    fd,
    JSON.stringify({ type: "mode_change", mode: "none", timestamp: new Date() }) + "\n",
  )
  closeSync(fd)
  const next = `${root}-execution`
  mkdirSync(`${next}/local`, { recursive: true })
  copyFileSync(`${root}/local/crossing.md`, `${next}/local/crossing.md`)
  writeFileSync(
    openSync(`${next}.jsonl`, "w"),
    header() +
      '{"type":"mode_change","mode":"none","data":{"approvedPlanFilePath":"local://crossing.md"}}\n' +
      message("developer", "Plan approved. Internal instructions") +
      '{"type":"custom"}\n'.repeat(197) +
      message("assistant", "Crossing at high tide"),
  )
  process.stdout.write("\x1b]7501;state=idle:app=omp\x1b\\")
  prompt()
})

// omp's inline prompt, over a first row already written: keys edit it, and
// nothing asks for the mouse.
function prompt() {
  const rows = ["first row", ""]
  let row = 1
  let at = 0
  const draw = () =>
    process.stdout.write(
      `\x1b[2J\x1b[H╭── omp ──╮\r\n│  ${rows[0]}   │\r\n╰─ ${rows[1]}  ─╯\x1b[${row + 2};${at + 4}H`,
    )
  draw()
  process.stdin.on("data", (data) => {
    // oxlint-disable-next-line no-control-regex -- the escape is an arrow key's own
    for (const [key] of data.toString().matchAll(/\x1b\[[A-Z]|[^\x1b]/g)) {
      const text = rows[row]!
      if (key === "\x1b[D") at = Math.max(0, at - 1)
      else if (key === "\x1b[C") at = Math.min(text.length, at + 1)
      else if (key === "\x1b[A" || key === "\x1b[B") {
        row = key === "\x1b[A" ? 0 : 1
        at = Math.min(rows[row]!.length, at)
      } else if (key.length === 1) {
        rows[row] = text.slice(0, at) + key + text.slice(at)
        at += 1
      }
    }
    draw()
  })
}
