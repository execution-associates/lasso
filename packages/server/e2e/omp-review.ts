// An omp process launched before plan review hooks existed. Its session is
// open while the terminal waits for a decision, with no extension to answer it.
import { mkdirSync, openSync, writeFileSync } from "node:fs"

writeFileSync("/proc/self/comm", "omp")
const root = `${process.env.HOME}/.omp/agent/sessions/-harbor/review`
mkdirSync(`${root}/local`, { recursive: true })
writeFileSync(`${root}/local/crossing.md`, "# Crossing\n\nCross the harbor at high tide")
const fd = openSync(`${root}.jsonl`, "w")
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
process.stdin.on("data", () => process.stdout.write("\x1b]7501;state=idle:app=omp\x1b\\"))
