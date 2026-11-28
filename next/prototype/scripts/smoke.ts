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
  $$(".view-toggle button").find((b) => b.textContent === "Terminal")?.click(); await wait(200)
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
  $$(".view-toggle button").find((b) => b.textContent === "Terminal")?.click(); await wait(200)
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
  // An agent's chat: its session read from the transcript, the terminal one toggle away.
  location.hash = "#/agent/titan-iac-1"; await wait(350)
  log(!!$(".chat-card") && $(".chat-compose .compose-field").disabled && $(".chat-compose .compose-field").placeholder.includes("card above"), "a blocked agent's dialog is a card, and the composer points at it")
  location.hash = "#/agent/lasso-7"; await wait(350)
  $$(".pane-switch-item").find((b) => b.textContent === "Agent")?.click(); await wait(150)
  $$(".view-toggle button").find((b) => b.textContent === "Chat").click(); await wait(200)
  log(!!$(".chat-view") && $$(".chat-user").length >= 1, "lasso-7 opens as a chat")
  const thought = $$(".chat-fold-head").find((b) => b.textContent.startsWith("Thought for"))
  thought.click(); await wait(120)
  log(!!$(".chat-thinking"), "thinking opens from a one-line disclosure")
  log($$(".chat-fold-head").some((b) => /\d+ tool calls/.test(b.textContent)), "consecutive tool calls fold into a run")
  log(!!$(".chat-spawn"), "the child it started is a line that leads to its split")
  press("J", { ctrlKey: true, shiftKey: true }); await wait(200)
  log(!$(".chat-view") && !!$(".term"), "Ctrl Shift J flips to the terminal")
  press("J", { ctrlKey: true, shiftKey: true }); await wait(200)
  location.hash = "#/agent/lasso-5"; await wait(300)
  log(!!$(".chat-rollup") && $(".chat-rollup").textContent.includes("2 files changed"), "a finished turn rolls up its diff")
  log(($(".todos-head")?.textContent ?? "").includes("all done"), "the todo list docks above the composer, all done")
  location.hash = "#/agent/parley-2"; await wait(300)
  type($(".chat-compose .compose-field"), "/co"); await wait(120)
  log($$(".slash-item").some((b) => b.textContent.includes("/compact")), "/ lists Claude Code's commands")
  type($(".chat-compose .compose-field"), "Check the sweep handles a person with no files"); await wait(80)
  $(".chat-compose").requestSubmit(); await wait(250)
  log($$(".chat-user").some((u) => u.textContent.includes("no files")) && !!$(".chat-working"), "sending types it in; the chat shows it working")
  press("Escape", {}, $(".chat-compose .compose-field")); await wait(200)
  log(!!$(".chat-interrupted"), "Esc interrupts")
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
  // Bots manage their own MCP servers; people are per bot.
  location.hash = "#/bot/harbor/setup"; await wait(350)
  log($$(".plain-row").filter((r) => r.textContent.includes("harbordental.example")).length === 2 && $("#app").textContent.includes("you"), "harbor has two clients and you, admin")
  const invite = $$(".inline-form input").find((i) => i.type === "email")
  type(invite, "billing@harbordental.example"); invite.closest("form").requestSubmit(); await wait(200)
  log(($(".invite-link")?.textContent ?? "").includes("https://lasso.knowsuchagency.ai/b/harbor/"), "Invite shows the bot's link")
  $$(".plain-row button").find((b) => b.textContent === "Remove").click(); await wait(150)
  $$(".inline-confirm button").find((b) => b.textContent === "Remove").click(); await wait(200)
  log(($(".notice-text")?.textContent ?? "").includes("updates the bot's Access app"), "removing a client: " + $(".notice-text")?.textContent)
  location.hash = "#/bot/fitty/threads/f-strava"; await wait(350)
  log(!!$(".oauth-button"), "fitty's sign-in link is a button through lasso")
  $(".oauth-button").click(); await wait(2000)
  location.hash = "#/bot/fitty/setup"; await wait(300)
  log($$(".mcp-row").some((r) => r.textContent.includes("strava") && r.textContent.includes("signed in")), "after sign-in, strava reads signed in")
  $$(".setup-section button").find((b) => b.textContent === "Ask the bot to change it").click(); await wait(300)
  log(($(".compose-field")?.value ?? "").startsWith("Please change your MCP servers"), "Ask the bot opens its chat with a draft")
  location.hash = "#/settings/access"; await wait(300)
  log($("#app").textContent.includes("connected · can manage Access apps") && !$("#app").textContent.includes("skills"), "Settings › Access is the front door, no grants")
  log($$(".plain-row").some((r) => r.textContent.includes("The last admin cannot be removed")), "the last admin cannot be removed")
  log(!$$(".subnav-item").some((a) => a.textContent.includes("Usage")), "Settings has no Usage section")
  location.hash = "#/settings/notifications"; await wait(300)
  const cells = () => $$(wide ? ".notif-grid .check-box" : ".notif-phone .check-box")
  log(cells().length === 8, "notifications: 4 kinds by 2 devices: " + cells().length)
  log(cells().filter((c) => c.getAttribute("aria-label").startsWith("Finished work")).every((c) => !c.checked), "Finished work is off by default")
  const cell = cells().find((c) => c.getAttribute("aria-label") === "Permission requests on This browser · Chrome on Mac")
  cell.click(); await wait(150)
  log(cells().find((c) => c.getAttribute("aria-label") === "Permission requests on This browser · Chrome on Mac").checked, "a kind turns on for one device")
  log($$(".notif-preview").length >= 4 && $("#app").textContent.includes("Allow: bun test packages/gate"), "each kind shows its preview")
  const removes = $$(wide ? ".notif-grid .device-actions button" : ".notif-phone .device-actions button").filter((b) => b.textContent === "Remove")
  removes[1].click(); await wait(200)
  const turnOn = $$("button").find((b) => b.textContent === "Turn on for this browser")
  log(!!turnOn, "removing this browser offers Turn on for this browser")
  turnOn.click(); await wait(200)
  log(cells().length === 8, "and turning it on adds it back")
  log(getComputedStyle($(".usage")).display === "none" || (!$(".usage").textContent.includes("CODEX") && $(".usage").textContent.includes("5H")), "the footer shows Claude Code only")
  // Appearance: System follows the device; ⌘⇧L cycles; textures, backdrops and custom themes.
  location.hash = "#/settings/appearance"; await wait(400)
  const app = () => $(".app")
  const systemTheme = app().getAttribute("data-theme")
  log(systemTheme === (matchMedia("(prefers-color-scheme: dark)").matches ? "execution-associates" : "ocai"), "System follows the device: " + systemTheme)
  log(!!app().getAttribute("data-fx") && !!app().getAttribute("data-backdrop"), "texture and backdrop are on by default")
  press("l", { ctrlKey: true, shiftKey: true }); await wait(150)
  log(app().getAttribute("data-theme") === "ocai", "Ctrl Shift L: Light, Orange County AI")
  press("L", { ctrlKey: true, shiftKey: true }); await wait(150)
  log(app().getAttribute("data-theme") === "execution-associates" && app().getAttribute("data-scheme") === "dark", "then Dark, Execution Associates")
  log(getComputedStyle(app()).getPropertyValue("--ink").trim() === "#1b0a2c", "the chrome reads the theme's tokens")
  if ($(".mode-toggle") && $(".mode-toggle").offsetParent) {
    log(!!$(".mode-toggle svg.glyph-moon") && $(".mode-toggle").getAttribute("aria-label") === "Appearance: Dark · ⌘⇧L", "the rail's appearance shows a moon for Dark")
    $(".mode-toggle").click(); await wait(200)
    const modes = $$(".menu-item")
    log(modes.length === 4 && modes[2].getAttribute("aria-checked") === "true" && modes[3].textContent.includes("Appearance settings"), "its menu: System, Light, Dark (checked), Appearance settings…")
    modes.find((b) => b.textContent === "Light").click(); await wait(300)
    log(app().getAttribute("data-theme") === "ocai" && !!$(".mode-toggle svg.glyph-sun"), "Light from the menu: a sun")
    $(".mode-toggle").click(); await wait(200)
    $$(".menu-item").find((b) => b.textContent === "Dark").click(); await wait(300)
    log(app().getAttribute("data-theme") === "execution-associates", "and back to Dark")
  }
  $$(".seg button").find((b) => b.textContent === "Off").click(); await wait(200)
  log(!app().getAttribute("data-fx"), "Texture Off takes the grain and light away")
  $$(".seg button").find((b) => b.textContent === "Full").click(); await wait(400)
  $(".backdrop-none").click(); await wait(150)
  log(!app().getAttribute("data-backdrop"), "Backdrop None")
  $$(".backdrop")[1].click(); await wait(150)
  type($("textarea[aria-label='Theme JSON to import']"), '{"id":"Bad Id","scheme":"dusk"}'); $(".theme-import").requestSubmit(); await wait(150)
  log($$(".import-problems li").length >= 3, "a bad theme says what is wrong: " + $$(".import-problems li").map((li) => li.textContent).join(" | ").slice(0, 120))
  const json = $(".theme-json-field").value.replace('"id": "execution-associates"', '"id": "harbor-night"').replace('"name": "Execution Associates"', '"name": "Harbor Night"')
  type($("textarea[aria-label='Theme JSON to import']"), json); $(".theme-import").requestSubmit(); await wait(200)
  log($$(".theme-card-name").some((n) => n.textContent === "Harbor Night"), "a valid theme imports")
  $$(".theme-card").find((c) => c.textContent.includes("Execution Associates")).click(); await wait(150)
  $$(".section-actions button").find((b) => b.textContent === "Duplicate and edit").click(); await wait(200)
  log(!!$(".theme-editor") && $$(".swatch-input").length >= 8, "Duplicate and edit opens the swatches")
  const swatch = $$(".swatch-input")[0]; swatch.value = "#0a2030"; swatch.dispatchEvent(new InputEvent("input", { bubbles: true })); await wait(150)
  $$(".section-actions button").find((b) => b.textContent === "Use for dark").click(); await wait(200)
  log(getComputedStyle(app()).getPropertyValue("--ink").trim() === "#0a2030", "an edited copy, used for dark, repaints the chrome")
  log(!$$(".section-actions button").some((b) => b.textContent === "Delete") || $(".theme-card-on").textContent.includes("copy"), "only custom themes can be deleted")
  $$(".section-actions button").find((b) => b.textContent === "Delete").click(); await wait(200)
  log(app().getAttribute("data-theme") === "execution-associates", "deleting it falls back to Execution Associates")
  $$("button").find((b) => b.textContent === "System").click(); await wait(200)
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
  // Naming: Settings > Models names a sample with the chosen model.
  location.hash = "#/settings/models"; await wait(300)
  $$("button").find((b) => b.textContent === "Name a sample").click(); await wait(1500)
  log(($(".naming-result")?.textContent ?? "").includes("Per-tab host for the file viewer") && $(".naming-result").textContent.includes("ms"), "naming test: " + $(".naming-result")?.textContent)
  // Every agent row's title starts at one edge, folds or not; a child's glyph sits under its parent's title.
  location.hash = wide ? "#/now" : "#/agents"; await wait(300)
  const lefts = [...new Set($$(".group .row:not(.row-child) .row-title").filter((t) => t.offsetParent).map((t) => Math.round(t.getBoundingClientRect().left)))]
  log(lefts.length === 1, "agent titles line up: " + lefts.join(","))
  const glyph = $$(".group .row-child .row-glyph").find((g) => g.offsetParent)?.querySelector("svg")
  log(!!glyph && Math.abs(glyph.getBoundingClientRect().left - lefts[0]) <= 2, "a child's glyph sits under its parent's title")
  log($$(".row-ask").every((a) => a.scrollHeight <= 20), "second lines are one line")
  // A header folds its toggles into its ⋯ by its own width, not the viewport's.
  location.hash = "#/bot/jessica/threads"; await wait(300)
  const barWidth = $(".bar").getBoundingClientRect().width
  const shown = (el) => !!el && getComputedStyle(el).display !== "none"
  if (barWidth > 520) {
    log(shown($(".bar .seg")) && !shown($(".bar .more-fold")), "a wide bot header shows Chat/Jobs/Terminal/Setup (" + Math.round(barWidth) + "px)")
  } else {
    log(!shown($(".bar .seg")) && shown($(".bar .more-fold")), "a narrow bot header folds them (" + Math.round(barWidth) + "px)")
    $(".bar .more-fold").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 300, clientY: 40 })); await wait(200)
    log($$(".menu-item").some((b) => b.textContent === "Jobs"), "and its ⋯ carries them")
    press("Escape", {}, document.activeElement); await wait(150)
  }
  location.hash = "#/agent/lasso-7"; await wait(300)
  log(barWidth > 520 ? shown($(".bar .split-toggle")) && shown($(".bar .changes-toggle")) : !shown($(".bar .split-toggle")), "the agent header follows the same rule")
  // The layout check: on every view, header controls are one family (28px,
  // none taller than the header), controls in a row keep 8px apart and never
  // touch, a row's ⋯ keeps 8px from its time or badge, and no text sits
  // within 12px of its panel's (or card's) edge.
  // Shown: laid out, visible, and no ancestor faded to nothing (a row's ⋯ waits for hover that way).
  const shownEl = (el) => {
    if (el.offsetParent === null || getComputedStyle(el).display === "none" || getComputedStyle(el).visibility === "hidden") return false
    for (let a = el; a; a = a.parentElement) if (getComputedStyle(a).opacity === "0") return false
    return true
  }
  const layout = []
  const counted = { controls: 0, rows: 0, panels: 0, texts: 0 }
  const gapCheck = (where, els, min) => {
    const rects = els.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0).sort((a, b) => a.left - b.left)
    for (let i = 1; i < rects.length; i++) {
      const a = rects[i - 1], b = rects[i]
      if (b.top >= a.bottom - 0.5 || a.top >= b.bottom - 0.5) continue
      const gap = b.left - a.right
      if (gap < min - 0.5) layout.push(where + ": " + Math.round(gap) + "px between controls")
    }
  }
  // A text node's visible box: its range, cut by every clipping ancestor up to the panel.
  const textBoxes = (panel) => {
    const boxes = []
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue
      const el = node.parentElement
      if (!el || el.closest(".visually-hidden, .sr-only, .tip, [aria-hidden=true]")) continue
      if (!shownEl(el)) continue
      const range = document.createRange(); range.selectNodeContents(node)
      for (const r of range.getClientRects()) {
        let left = r.left, right = r.right, top = r.top, bottom = r.bottom
        for (let a = el; a && a !== panel; a = a.parentElement) {
          const s = getComputedStyle(a)
          if (s.overflowX !== "visible" || s.overflowY !== "visible") {
            const c = a.getBoundingClientRect()
            left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom)
          }
        }
        if (right - left > 1 && bottom - top > 1) boxes.push({ left, right, top, bottom, text: node.textContent.trim().slice(0, 24) })
      }
    }
    return boxes
  }
  const routes = ["#/now", "#/agents", "#/bots", "#/agent/lasso-7", "#/agent/lasso-7/terminal", "#/agent/lasso-7/changes", "#/agent/lasso-5", "#/agent/shell-1", "#/bot/jessica/threads", "#/bot/clem/threads", "#/bot/jessica/jobs", "#/bot/harbor/setup", "#/bot/jessica/setup", "#/settings/appearance", "#/settings/models", "#/settings/machines", "#/settings/projects", "#/settings/access", "#/settings/notifications"]
  for (const route of routes) {
    location.hash = route; await wait(250)
    for (const bar of $$(".bar").filter(shownEl)) {
      const controls = $$(".bar-controls > *, .bar > .new-agent", bar).filter(shownEl)
      const inner = bar.clientHeight
      counted.controls += controls.length
      for (const c of controls) {
        const r = c.getBoundingClientRect()
        if (Math.abs(r.height - 28) > 0.5) layout.push(route + ": header control " + (c.className.split(" ")[0] || c.tagName) + " is " + Math.round(r.height) + "px")
        if (r.height > inner) layout.push(route + ": a header control is taller than its header")
      }
      gapCheck(route + " header", controls, 8)
    }
    for (const row of $$(".card-choices, .section-actions, .row-actions, .list-actions, .device-actions").filter(shownEl)) counted.rows++, gapCheck(route + " " + row.className.split(" ")[0], $$(":scope > *", row).filter(shownEl), 8)
    for (const more of $$(".row .more, .row-more").filter(shownEl)) {
      const row = more.closest(".row")
      const r = more.getBoundingClientRect()
      for (const end of $$(".row-end, .row-time, .row-count", row).filter(shownEl)) {
        const e = end.getBoundingClientRect()
        if (e.width > 0 && !(e.bottom <= r.top || e.top >= r.bottom) && r.left - e.right < 8 - 0.5 && e.left < r.right) layout.push(route + ": a row's ⋯ is within 8px of its time or badge")
      }
    }
    for (const panel of $$("[data-panel], .card").filter(shownEl)) {
      const p = panel.getBoundingClientRect()
      const cs = getComputedStyle(panel)
      const inL = p.left + parseFloat(cs.borderLeftWidth), inR = p.right - parseFloat(cs.borderRightWidth)
      counted.panels++
      const boxes = textBoxes(panel)
      counted.texts += boxes.length
      for (const box of boxes) {
        if (box.left < inL + 12 - 0.5 || box.right > inR - 12 + 0.5) {
          layout.push(route + ": '" + box.text + "' is " + Math.round(Math.min(box.left - inL, inR - box.right)) + "px from its panel's edge")
          break
        }
      }
    }
  }
  const unique = [...new Set(layout)]
  console.log("LAYOUT " + unique.length)
  log(unique.length === 0, "layout check over " + routes.length + " views: " + counted.controls + " header controls, " + counted.rows + " action rows, " + counted.texts + " text boxes in " + counted.panels + " panels and cards" + (unique.length ? " (" + unique.length + "): " + unique.slice(0, 8).join(" | ") : ""))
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
