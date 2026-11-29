// Inlines the built script and stylesheet into one content-only HTML file,
// as the artifact host wants it: no doctype, html, head or body of its own.
import { readFileSync, mkdirSync, writeFileSync, statSync } from "node:fs"

const root = new URL("..", import.meta.url).pathname
// OUT (a build directory of its own) keeps parallel previews apart; its page goes beside the build.
const out = process.env.OUT
const build = out ? `${root}${out}` : `${root}build`
const js = readFileSync(`${build}/app.js`, "utf8")
const css = readFileSync(`${build}/app.css`, "utf8")

// A literal `</script` would end the inline script early. Every non-ASCII
// UTF-16 unit becomes a \u escape: the artifact host refuses U+FFFD, and
// strings, templates, regexes and comments all read \uXXXX the same.
const safeJs = js
  .replace(/<\/script/gi, "<\\/script")
  .replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
if (/\uFFFD/.test(css)) throw new Error("the stylesheet holds U+FFFD")
if (/<\/style/i.test(css)) throw new Error("the stylesheet holds </style")

const fonts =
  "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Space+Grotesk:wght@300..700&family=Space+Mono:wght@400;700&display=swap"

const html = `<title>Lasso prototype</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="${fonts}">
<style>${css}</style>
<div id="app"></div>
<script>${safeJs}</script>
`

const dir = out ? build : `${root}dist`
mkdirSync(dir, { recursive: true })
const page = `${dir}/lasso-prototype.html`
writeFileSync(page, html)
const size = statSync(page).size
console.log(`${page}: ${(size / 1024).toFixed(0)} KB`)
if (size > 2 * 1024 * 1024) throw new Error("over 2 MB")
if (html.includes("\uFFFD")) throw new Error("the page holds U+FFFD")
