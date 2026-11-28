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
const $ = (s, root = document) => root.querySelector(s)
const $$ = (s, root = document) => [...root.querySelectorAll(s)]
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const type = (el, value) => { el.value = value; el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value })) }
const press = (k, extra = {}, el = document.body) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }))
const count = () => $(".rail-now .row-count")?.textContent
const wide = innerWidth >= 860
async function run() {
  await wait(900)
  log($(".now-title")?.textContent === "Five things need you.", "Now title: " + $(".now-title")?.textContent)
  log($$(".rail-section").map((s) => s.getAttribute("aria-label")).join(",").startsWith("Bots,Agents"), "rail: Bots above Agents")
  log(!$(".composer") && !$(".composer-prompt"), "Now has no composer")
  // The new-agent dialog: n opens it; a Git agent needs a project first.
  press("n"); await wait(250)
  log(!!$(".creator[open]"), "n opens the new-agent dialog")
  log(document.activeElement === $(".creator input[role=combobox]"), "with no project yet, focus starts on the project picker")
  $(".creator-form").requestSubmit(); await wait(150)
  log(($(".creator-problem")?.textContent ?? "").startsWith("Pick a project"), "Create without a project says why: " + $(".creator-problem")?.textContent)
  $(".creator").dispatchEvent(new Event("cancel", { cancelable: true })); await wait(200)
  log(!$(".creator[open]"), "Esc closes it")
  // ⌘O opens it as Git, ⌘⇧O switches it to Scratch.
  press("o", { ctrlKey: true }); await wait(250)
  log($(".creator-kind-on")?.textContent?.startsWith("Git"), "Ctrl O opens a Git agent")
  press("O", { ctrlKey: true, shiftKey: true }); await wait(200)
  log($(".creator-kind-on")?.textContent?.startsWith("Scratch"), "Ctrl Shift O switches to Scratch")
  press("o", { ctrlKey: true }); await wait(200)
  const picker = $(".creator input[role=combobox]")
  picker.dispatchEvent(new FocusEvent("focus")); picker.focus(); await wait(100)
  type(picker, "gate"); await wait(100)
  $$(".creator .composer-option")[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); await wait(200)
  log(document.activeElement === $(".creator-prompt"), "picking a project moves on to the prompt")
  type($(".creator-prompt"), "Add a grant audit log\nEvery grant change, who and when."); await wait(100)
  log(($(".creator-preview")?.textContent ?? "").includes("add-a-grant-audit"), "branch preview: " + $(".creator-preview")?.textContent)
  const rows = $$(".rail .row").length
  press("Enter", { metaKey: true }, $(".creator-prompt")); await wait(300)
  log(!$(".creator[open]") && location.hash === "#/now", "Cmd Enter creates, closes, stays on Now")
  log(($(".notice-text")?.textContent ?? "") === "Started Add a grant audit log" && $(".notice-undo")?.textContent === "Open", "toast: " + $(".notice-text")?.textContent + " / " + $(".notice-undo")?.textContent)
  log($$(".rail .row").some((r) => r.textContent.includes("Add a grant audit log")), "the agent is in the rail")
  $(".rail-foot .new-agent")?.click(); await wait(200)
  log(!wide || !!$(".creator[open]"), "the rail's + opens it")
  if ($(".creator[open]")) { $(".creator").dispatchEvent(new Event("cancel", { cancelable: true })); await wait(200) }
  // Keyboard on Now: j to the second card (jessica's money ask), then y approves it.
  press("j"); await wait(200)
  log($$(".card")[1]?.classList.contains("card-focused"), "j moves to the second card")
  press("y"); await wait(250)
  log(count() === "4", "y approves the focused ask: " + count())
  log(($(".notice-text")?.textContent ?? "").startsWith("Answered jessica"), "notice: " + $(".notice-text")?.textContent)
  $(".notice-undo").click(); await wait(200)
  log(count() === "5", "Undo brings the ask back: " + count())
  press("?"); await wait(200)
  log(!!$(".help"), "? opens the shortcuts")
  $(".help .button").click(); await wait(150)
  // The two-question card: question 1, then question 2.
  const card = () => $$(".card").find((c) => c.textContent.includes("Per-tab host"))
  log((card()?.textContent ?? "").includes("1 of 2"), "multi-question card shows 1 of 2")
  $$(".chip", card()).find((b) => b.textContent.includes("Keep it for one release")).click(); await wait(200)
  log((card()?.textContent ?? "").includes("2 of 2") && (card()?.textContent ?? "").includes("Which handlers"), "answering 1 reveals 2 of 2")
  $$(".chip", card()).find((b) => b.textContent.includes("file-write")).click(); await wait(120)
  type($(".own-field", card()), "file-stat too, behind a flag"); await wait(80)
  $(".own button[type=submit]", card()).click(); await wait(150)
  $$("button", card()).find((b) => b.textContent === "Submit").click(); await wait(250)
  log(count() === "4", "submitting both leaves 4: " + count())
  // The terminal's dialog and its prompt line: the permission agent's.
  location.hash = "#/agent/gate-2"; await wait(400)
  log(!!$(".td") && $(".td").getBoundingClientRect().bottom <= innerHeight, "the dialog is in view on open")
  log(!$(".term-input"), "no separate input under the terminal")
  $$(".td-option").find((b) => b.textContent.includes("Yes")).click(); await wait(250)
  log(count() === "3", "Yes in the terminal allows: " + count())
  $(".term").click(); await wait(100)
  log(document.activeElement === $(".tp-field"), "a click on the terminal focuses its prompt")
  type($(".tp-field"), "also run the e2e suite"); $(".tp").requestSubmit(); await wait(200)
  log($$(".tl-prompt").some((l) => l.textContent.includes("e2e suite")), "Enter appends to the terminal")
  log($(".bar").getBoundingClientRect().height <= 48, "header is one row: " + Math.round($(".bar").getBoundingClientRect().height) + "px")
  // A bot is its chat.
  location.hash = "#/bot/jessica"; await wait(400)
  log(($(".chat-title")?.textContent ?? "") === "Cloudflare invoice", "jessica opens on the thread with an ask: " + $(".chat-title")?.textContent)
  location.hash = "#/bot/jessica/threads/j-travel"; await wait(300)
  const before = $$(".msg").length
  type($(".compose-field"), "Book the window seat on the way back too"); await wait(80)
  $(".compose button[type=submit]").click(); await wait(300)
  log(!!$(".msg-typing"), "sending shows the bot writing")
  await wait(2000)
  log($$(".msg").length === before + 2 && !$(".msg-typing"), "the bot replied")
  if (!wide || innerWidth < 1240) {
    $(".threads-toggle").click(); await wait(200)
    log(!!$(".threads-open"), "the Threads button opens the drawer")
    $(".threads-close").click(); await wait(150)
  } else log(getComputedStyle($(".threads")).display !== "none", "threads sit beside the chat")
  // Splits: lasso-7's two children beside it.
  location.hash = "#/agent/lasso-7"; await wait(400)
  if (wide) {
    log($$(".split .pane").length === 2, "lasso-7 shows its two children as splits: " + $$(".split .pane").length)
    const divider = $(".split-divider")
    const before = Number(divider.getAttribute("aria-valuenow"))
    divider.focus(); press("ArrowRight", {}, divider); await wait(150)
    log(Number($(".split-divider").getAttribute("aria-valuenow")) > before, "the divider takes the arrow keys: " + before + " to " + $(".split-divider").getAttribute("aria-valuenow"))
    press("d", { ctrlKey: true }); await wait(300)
    log($$(".pane-tab").length === 3, "Ctrl D adds a third child; the column becomes tabs")
    log(document.activeElement?.classList.contains("tp-field") && !!document.activeElement.closest(".pane"), "and focuses the new shell")
    $(".pane .pane-close:not(.pane-expand)").click(); await wait(200)
    log($$(".split .pane").length === 2 && $$(".pane-tab").length === 0, "closing a child leaves two stacked")
    // Expand a child over the work area, and back.
    const child = $$(".split .pane")[0]
    $(".pane-expand", child).click(); await wait(200)
    log(!!$(".split-expanded") && getComputedStyle($(".split-main")).display === "none" && !!$(".pane-back"), "Expand fills the work area with the child; the agent stays mounted")
    log($(".pane-expanded .pane-expand")?.getAttribute("aria-label") === "Restore split", "its control now restores")
    $(".pane-expanded .pane-strip").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await wait(200)
    log(!$(".split-expanded"), "Esc on its strip restores the split")
    $(".pane-strip", $$(".split .pane")[1]).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); await wait(200)
    log(!!$(".split-expanded"), "a double click on a strip expands it")
    $(".pane-back").click(); await wait(200)
    log(!$(".split-expanded"), "the link back to the agent restores it")
    // Ctrl Shift Enter with focus in the agent's terminal maximizes the agent over its children.
    $(".split-main .tp-field").focus(); $(".split-main .tp-field").dispatchEvent(new FocusEvent("focusin", { bubbles: true })); await wait(100)
    press("Enter", { ctrlKey: true, shiftKey: true }, $(".split-main .tp-field")); await wait(200)
    log(!!$(".split-parent-expanded") && getComputedStyle($(".split-kids")).display === "none", "Ctrl Shift Enter maximizes the agent over its children")
    location.hash = "#/agent/isb-3"; await wait(250); location.hash = "#/agent/lasso-7"; await wait(300)
    log(!!$(".split-parent-expanded"), "the expanded state is kept for the agent")
    press("Enter", { ctrlKey: true, shiftKey: true }); await wait(200)
    log(!$(".split-expanded"), "and toggles back")
    // The arrangement is kept per agent.
    location.hash = "#/agent/isb-3"; await wait(250); location.hash = "#/agent/lasso-7"; await wait(300)
    log(Number($(".split-divider").getAttribute("aria-valuenow")) > before, "the split size is remembered")
  } else {
    log($$(".pane-switch-item").length === 3, "on a phone, a switch between the agent and its children")
    $$(".pane-switch-item")[1].click(); await wait(200)
    log(!!$(".work-phone .pane") && $(".pane-title").textContent.startsWith("bun test"), "the switch shows a child")
  }
  log($$(".rail .row-child").length >= 3, "children nest under their agents in the rail")
  const fold = $$(".rail .row-fold")[0]
  fold.click(); await wait(150)
  log(!!$(".rail .row-kids"), "a folded parent shows its count")
  $$(".rail .row-fold")[0].click(); await wait(150)
  // ⌘I: a terminal, opened at once.
  press("i", { ctrlKey: true }); await wait(250)
  log($(".creator-kind-on")?.textContent?.startsWith("Terminal") && document.activeElement?.classList.contains("mono"), "Ctrl I opens a terminal, on its command")
  type(document.activeElement, "htop"); await wait(80)
  $(".creator-form").requestSubmit(); await wait(300)
  log($(".bar-title")?.textContent === "htop", "creating a terminal opens it: " + $(".bar-title")?.textContent)
  // Closing a parent with children asks about them.
  location.hash = "#/agent/isb-3"; await wait(300)
  $(".bar .more").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 900, clientY: 40 })); await wait(200)
  $$(".menu-item").find((b) => b.textContent === "Close").click(); await wait(200)
  log(($(".confirm")?.textContent ?? "").includes("Close them too"), "closing an agent with a terminal beside it asks")
  $$(".confirm .button").find((b) => b.textContent === "Close the agent only").click(); await wait(250)
  log($$(".rail .row").some((r) => r.textContent.includes("cargo watch")) && !$$(".rail .row").some((r) => r.textContent.includes("Egress allowlist")), "the agent only: its terminal stays on its own")
  // Menus, close with confirm and undo.
  location.hash = "#/agents"; await wait(300)
  const row = $$(".list-body .row").find((r) => r.textContent.includes("Open Graph"))
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 300 })); await wait(250)
  $$(".menu-item").find((b) => b.textContent === "Close").click(); await wait(250)
  log(!!$(".confirm"), "Close on a dirty worktree asks first")
  $(".confirm .button-primary").click(); await wait(250)
  log(!$$(".list-body .row").some((r) => r.textContent.includes("Open Graph")) && !!$(".notice-undo"), "closed, with Undo")
  $(".notice-undo").click(); await wait(200)
  log($$(".list-body .row").some((r) => r.textContent.includes("Open Graph")), "Undo brings it back")
  // A bot's environment, in its fnox store.
  location.hash = "#/bot/jessica/setup"; await wait(350)
  log(($(".section-intro")?.textContent ?? "") !== "" && document.body.textContent.includes("Stored with fnox in the bot's folder") && document.body.textContent.includes("provider: age"), "Environment says fnox and its provider")
  log(!$("#app").textContent.includes("op://") && !$("#app").textContent.includes("Sandbox its shell"), "no op:// prefixes, no shell-sandbox toggle")
  const envRow = () => $$(".env-row").find((r) => r.textContent.includes("GMAIL_TOKEN"))
  $$("button", envRow()).find((b) => b.textContent === "Reveal").click(); await wait(150)
  log(envRow().querySelector(".env-value").textContent.startsWith("ya29"), "Reveal shows the value")
  await wait(11000)
  log(envRow().querySelector(".env-value").textContent === "••••••", "and masks it again after ten seconds")
  $$(".setup button").find((b) => b.textContent === "Add variable").click(); await wait(150)
  type($(".env-form input"), "9LIVES"); $(".env-form").requestSubmit(); await wait(150)
  log(($(".env-problem")?.textContent ?? "").includes("does not start with a digit"), "a bad name is refused: " + $(".env-problem")?.textContent)
  type($(".env-form input"), "TZ"); $(".env-form").requestSubmit(); await wait(150)
  log(($(".env-problem")?.textContent ?? "").includes("already has TZ"), "a duplicate is refused")
  type($(".env-form input"), "NOTION_TOKEN"); type($$(".env-form input")[1], "secret_abc123"); await wait(80)
  log($$(".env-form input")[1].type === "password", "the value is a password field")
  $(".env-form").requestSubmit(); await wait(200)
  log($$(".env-row").some((r) => r.textContent.includes("NOTION_TOKEN") && r.textContent.includes("secret")), "the variable is added as a secret")
  $$("button", $$(".env-row").find((r) => r.textContent.includes("NOTION_TOKEN"))).find((b) => b.textContent === "Remove").click(); await wait(200)
  log(!$$(".env-row").some((r) => r.textContent.includes("NOTION_TOKEN")) && $(".notice-undo")?.textContent === "Undo", "Remove, with Undo")
  log(document.body.textContent.includes("titan (host)"), "Runs on: titan (host)")
  $(".runs-on-move").click(); await wait(150)
  $$(".runs-on-confirm button").find((b) => b.textContent === "Move and restart").click(); await wait(3600)
  log(document.body.textContent.includes("its own sandbox lasso-bot-jessica"), "Move into a sandbox restarts it in lasso-bot-jessica")
  // Settings and jobs.
  location.hash = "#/settings/models"; await wait(300)
  const first = $(".chain-model")?.textContent
  $$(".chain-tools .icon-button").find((b) => b.textContent === "Down").click(); await wait(200)
  log($(".chain-model")?.textContent !== first, "Down moves a model")
  location.hash = "#/bot/jessica/jobs"; await wait(300)
  log(!!$$(".job-retry")[0], "a failed job offers Retry")
  $(".jobform-closed .button").click(); await wait(200)
  type($(".jobform input"), "Receipts"); type($$(".jobform input")[1], "fridays at 4pm"); type($(".jobform textarea"), "File the week's receipts."); await wait(200)
  log(($(".jobform-preview")?.textContent ?? "").includes("Fridays at 16:00"), "schedule preview: " + $(".jobform-preview")?.textContent)
  $(".jobform .button-primary").click(); await wait(250)
  log($$(".job-name").some((n) => n.textContent.startsWith("Receipts")), "the job is added")
  location.hash = "#/now"; await wait(300)
  log($$(".line .line-title").some((n) => n.textContent.startsWith("Add a grant audit log")), "the new agent is under Working on Now")
  if (!wide) {
    location.hash = "#/agent/lasso-7"; await wait(300)
    log(getComputedStyle($(".tabbar")).display === "none", "the tab bar hides inside an agent")
  }
  for (const route of ["#/now", "#/agents", "#/bots", "#/agent/lasso-7", "#/agent/lasso-7/changes", "#/agent/shell-1", "#/bot/jessica/threads", "#/bot/jessica/threads/j-week", "#/bot/jessica/jobs", "#/bot/jessica/terminal", "#/bot/olivia/setup", "#/bot/ledger/threads", "#/settings/models", "#/settings/machines", "#/settings/access", "#/settings/projects"]) {
    location.hash = route; await wait(250)
    const w = document.documentElement.scrollWidth
    if (w > innerWidth) log(false, "sideways scroll on " + route + ": " + w)
    const bar = $(".bar")
    if (bar && bar.getBoundingClientRect().height > 48) log(false, "two-row header on " + route)
  }
  log(true, "checked widths and headers at " + innerWidth)
  document.body.insertAdjacentHTML("beforeend", "<pre id=smoke>" + out.join("\n") + "</pre>")
}
run().catch((e) => { out.push("THREW " + e); document.body.insertAdjacentHTML("beforeend", "<pre id=smoke>" + out.join("\n") + "</pre>") })
`
writeFileSync(
  `${root}build/smoke.html`,
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}[hidden]{display:none!important}</style></head><body>${content}<script>${test}</script></body></html>`,
)
