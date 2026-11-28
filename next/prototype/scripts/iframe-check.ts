// Loads the built file in a sandboxed srcdoc iframe, as an artifact host
// might, clicks a rail link and the tab bar, and reports where it landed.
import { readFileSync, writeFileSync } from "node:fs"

const root = new URL("..", import.meta.url).pathname
const content = readFileSync(`${root}dist/lasso-prototype.html`, "utf8")
const probe = `<script>
setTimeout(() => {
  const report = (what) => parent.postMessage(what + " " + location.href.replace(/^.*?#/, "#") + " | " + (document.querySelector(".view-title, .now-title")?.textContent ?? "?"), "*")
  report("start html=" + document.getElementById("app").innerHTML.length)
  try { history.replaceState(null, "", "#/probe"); report("replaceState ok") } catch (e) { report("replaceState threw " + e) }
  try { location.hash = "#/now"; report("location.hash ok") } catch (e) { report("hash threw " + e) }
  try { document.querySelector('a[href="#/agent/gate-2"]').click() } catch (e) { report("click threw " + e) }
  setTimeout(() => { report("after rail click"); document.querySelector('a[href="#/settings/models"]').click();
    setTimeout(() => { report("after settings click"); history.back(); setTimeout(() => report("after back"), 400) }, 400) }, 400)
}, 1200)
window.addEventListener("error", (e) => parent.postMessage("error " + e.message, "*"))
window.addEventListener("unhandledrejection", (e) => parent.postMessage("rejection " + e.reason, "*"))
<\/script>`
const doc = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${content}${probe}</body></html>`
const escaped = doc.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
const mode = process.argv[2] ?? "srcdoc"
const frame =
  mode === "srcdoc"
    ? `<iframe id="f" sandbox="allow-scripts allow-same-origin" srcdoc="${escaped}" style="width:1440px;height:900px;border:0"></iframe>`
    : `<iframe id="f" sandbox="allow-scripts" srcdoc="${escaped}" style="width:1440px;height:900px;border:0"></iframe>`
const harness = `<!doctype html><html><body style="margin:0">${frame}
<pre id="out">pending</pre>
<script>
const log = []
window.addEventListener("message", (e) => { log.push(String(e.data)) })
setTimeout(() => { document.getElementById("out").textContent = log.join("\\n") || "no report" }, 4500)
</script></body></html>`
writeFileSync(`${root}build/iframe-${mode}.html`, harness)
