// Measures how much of the viewport each work surface gets: the agent's
// terminal, a bot's chat messages, and how many Now cards are above the fold.
// Prints one JSON line into the page for the shell to read.
import { readFileSync, writeFileSync } from "node:fs"

const root = new URL("..", import.meta.url).pathname
const content = readFileSync(`${root}dist/lasso-prototype.html`, "utf8")
const probe = String.raw`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const pct = (el) => (el ? Math.round((el.getBoundingClientRect().height / innerHeight) * 100) : -1)
const topOf = (el) => (el ? Math.round((el.getBoundingClientRect().top / innerHeight) * 100) : -1)
async function run() {
  const out = { width: innerWidth, height: innerHeight }
  await wait(600); location.hash = "#/agent/lasso-7"; await wait(600)
  // The agent's own work surface: its chat by default, else its terminal.
  const term = document.querySelector(".split-main, .work-main") ?? document.querySelector(".term")
  out.agentTerminal = pct(term); out.agentTerminalTop = topOf(term)
  const dialog = document.querySelector(".chat-card") ?? document.querySelector(".td")
  out.dialogVisible = !!dialog && dialog.getBoundingClientRect().bottom <= innerHeight && dialog.getBoundingClientRect().top >= 0
  location.hash = "#/bot/jessica/threads/j-travel"; await wait(500)
  const msgs = document.querySelector(".msgs-scroll") ?? document.querySelector(".msgs"); out.botMessages = pct(msgs); out.botMessagesTop = topOf(msgs)
  location.hash = "#/now"; await wait(500)
  const fold = innerHeight - (document.querySelector(".usage")?.offsetHeight ?? 0) - (document.querySelector(".tabbar")?.offsetHeight ?? 0)
  const cards = [...document.querySelectorAll(".card")]
  out.nowCardsWhole = cards.filter((c) => c.getBoundingClientRect().bottom <= fold).length
  out.nowCardsStarted = cards.filter((c) => c.getBoundingClientRect().top < fold).length
  out.headerHeights = {}
  for (const [name, hash] of [["agent", "#/agent/lasso-7"], ["bot", "#/bot/jessica/threads"]]) {
    location.hash = hash; await wait(400)
    const head = document.querySelector(".bar, .view-head")
    out.headerHeights[name] = head ? Math.round(head.getBoundingClientRect().height) : -1
  }
  document.body.insertAdjacentHTML("beforeend", "<pre id=measure>" + JSON.stringify(out) + "</pre>")
}
run()
`
writeFileSync(
  `${root}build/measure.html`,
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;font:14px system-ui}[hidden]{display:none!important}</style></head><body>${content}<script>${probe}</script></body></html>`,
)
