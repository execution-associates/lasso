// A click-through of the built prototype in headless Chrome: each step acts
// as a person would and checks what changed. Prints one line per step.
import { readFileSync, writeFileSync } from "node:fs"

const root = new URL("..", import.meta.url).pathname
const content = readFileSync(`${root}dist/lasso-prototype.html`, "utf8")
const test = String.raw`
const out = []
const log = (ok, what) => out.push((ok ? "ok   " : "FAIL ") + what)
window.addEventListener("error", (e) => out.push("ERROR " + e.message))
window.addEventListener("unhandledrejection", (e) => out.push("REJECT " + e.reason))
const $ = (s) => document.querySelector(s)
const $$ = (s) => [...document.querySelectorAll(s)]
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const type = (el, value) => { el.value = value; el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value })) }
const key = (el, k, extra = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }))
const count = () => $(".rail-now-count")?.textContent
async function run() {
  await wait(900)
  log($(".now-title")?.textContent === "Five things need you.", "Now title: " + $(".now-title")?.textContent)
  $$(".card .option")[0].click(); await wait(200)
  log(count() === "4", "answering a question leaves 4: " + count())
  key(document.body, "k", { ctrlKey: true }); await wait(250)
  log(!!$(".palette"), "Ctrl K opens the palette")
  type($(".palette-input"), "jess"); await wait(150)
  log($(".palette-item-on .palette-label")?.textContent?.includes("jessica"), "fuzzy finds jessica: " + $(".palette-item-on .palette-label")?.textContent)
  key($(".palette-input"), "Enter"); await wait(300)
  log(location.hash.startsWith("#/bot/jessica"), "Enter opens the bot: " + location.hash)
  location.hash = "#/bot/jessica/threads/j-travel"; await wait(300)
  const before = $$(".msg").length
  type($(".thread-field"), "Book the window seat on the way back too"); await wait(100)
  $(".thread-compose button[type=submit]").click(); await wait(300)
  log(!!$(".msg-typing"), "sending shows the bot writing")
  await wait(2000)
  log($$(".msg").length === before + 2 && !$(".msg-typing"), "the bot replied: " + ($$(".msg").length - before) + " new")
  location.hash = "#/now"; await wait(300)
  const row = $$(".rail .row").find((r) => r.textContent.includes("Open Graph"))
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 300 })); await wait(250)
  log(!!$(".menu"), "right click opens the menu: " + $$(".menu-item").map((b) => b.textContent).join(","))
  $$(".menu-item").find((b) => b.textContent === "Close").click(); await wait(250)
  log(!!$(".confirm"), "Close on a dirty worktree asks first")
  $(".confirm .button-primary").click(); await wait(250)
  log(!$(".confirm") && ($(".notice-text")?.textContent ?? "").includes("stays"), "closed, worktree kept: " + $(".notice-text")?.textContent)
  log(!$$(".rail .row").some((r) => r.textContent.includes("Open Graph")), "it is gone from the rail")
  const done = $$(".line-done").find((r) => r.textContent.includes("Prune dev containers"))
  $$("button", done).length
  ;[...done.querySelectorAll("button")].find((b) => b.textContent === "Park").click(); await wait(200)
  log($(".notice-text")?.textContent?.startsWith("Parked"), "Park: " + $(".notice-text")?.textContent)
  $(".notice-undo").click(); await wait(200)
  log($$(".rail .row").some((r) => r.textContent.includes("Prune dev containers")), "Undo brings it back")
  const approve = $$(".card .button").find((b) => b.textContent === "Approve")
  approve.click(); await wait(250)
  log(count() === "3", "approving the ask leaves 3: " + count())
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", code: "KeyJ", altKey: true, bubbles: true, cancelable: true })); await wait(300)
  log(location.hash.startsWith("#/agent/") || location.hash.startsWith("#/bot/"), "Alt J goes to the next: " + location.hash)
  location.hash = "#/settings/models"; await wait(300)
  const first = $(".chain-model")?.textContent
  $$(".chain-tools .icon-button").find((b) => b.textContent === "Down").click(); await wait(200)
  log($(".chain-model")?.textContent !== first, "Down moves a model: " + $(".chain-model")?.textContent)
  location.hash = "#/bot/jessica/jobs"; await wait(300)
  const on = $$(".jobs-table .switch-input")[0].checked
  $$(".jobs-table .switch-input")[0].click(); await wait(200)
  log($$(".jobs-table .switch-input")[0].checked !== on, "a job toggles")
  $(".jobform-closed .button").click(); await wait(200)
  type($(".jobform input"), "Receipts"); type($$(".jobform input")[1], "fridays at 4pm"); type($(".jobform textarea"), "File the week's receipts."); await wait(200)
  log(($(".jobform-preview")?.textContent ?? "").includes("Fridays at 16:00"), "the schedule preview reads: " + $(".jobform-preview")?.textContent)
  $(".jobform .button-primary").click(); await wait(250)
  log($$(".job-name").some((n) => n.textContent.startsWith("Receipts")), "the job is added")
  location.hash = "#/now"; await wait(300)
  type($(".composer-prompt"), "Fix the flaky macOS runner. It fails in TestDesktopContract."); await wait(100)
  key($(".composer-prompt"), "Enter", { metaKey: true }); await wait(300)
  log($$(".line-compact .line-title").some((n) => n.textContent.startsWith("Fix the flaky macOS runner")), "Start adds a working agent")
  for (const route of ["#/now", "#/agents", "#/bots", "#/agent/lasso-7", "#/agent/lasso-7/changes", "#/agent/shell-1", "#/bot/jessica/threads", "#/bot/jessica/threads/j-week", "#/bot/jessica/jobs", "#/bot/jessica/terminal", "#/bot/olivia/setup", "#/bot/ledger/threads", "#/settings/models", "#/settings/machines", "#/settings/access", "#/settings/projects"]) {
    location.hash = route; await wait(250)
    const wide = document.documentElement.scrollWidth
    if (wide > window.innerWidth) log(false, "sideways scroll on " + route + ": " + wide + " > " + window.innerWidth)
  }
  log(true, "checked sideways scroll at " + window.innerWidth)
  document.body.insertAdjacentHTML("beforeend", "<pre id=smoke>" + out.join("\n") + "</pre>")
}
run().catch((e) => { out.push("THREW " + e); document.body.insertAdjacentHTML("beforeend", "<pre id=smoke>" + out.join("\n") + "</pre>") })
`
writeFileSync(
  `${root}build/smoke.html`,
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0">${content}<script>${test}</script></body></html>`,
)
