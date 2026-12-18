import * as Y from "yjs"
import test from "node:test"
import assert from "node:assert/strict"
import { homedir } from "node:os"
import { globSync } from "node:fs"
import puppeteer from "puppeteer-core"
import { local, email, until } from "./local.mjs"
test("Chrome signs in, loads an opaque module, persists localStorage and emits to lasso", async (t) => {
  const x = await local(t),
    { base } = await x.setup("board")
  const folder = {
    "index.html":
      '<!doctype html><button>Save</button><script type="module" src="app.js"></script>',
    "other.html": `<!doctype html><script>lasso.emit("pick",{label:"sub"})</script>`,
    "app.js": `const b=document.querySelector('button');b.textContent=localStorage.getItem('answer')||'Save';b.onclick=async()=>{localStorage.setItem('answer','saved');const label=await lasso.state.get('ls:answer',{scope:'mine'});lasso.emit('pick',{label})}`,
  }
  await x.publish("board", folder)
  const link = await x.link("board")
  const browser = await chrome()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await page.evaluateOnNewDocument(() => {
      const Original = window.WebSocket
      window.WebSocket = class extends Original {
        constructor(...args) {
          super(...args)
          window.testSocket = this
        }
      }
    })
    await page.goto(base)
    await page.waitForSelector("input", { visible: true })
    await page.type("input", email.toUpperCase())
    await page.click("button")
    await until(() => x.mail.length)
    const url = x.mail[0].text.match(/https:\/\/\S+/)[0]
    await page.waitForSelector('input[type="url"]')
    await page.type("input", url.replace("/board/", "/other/"))
    await page.click("button")
    assert.equal(page.url(), base)
    await page.evaluate(() => document.querySelector("input").select())
    await page.type("input", url)
    await Promise.all([page.waitForNavigation(), page.click("button")])
    assert.equal(await page.$eval("[data-confirm] p", (p) => p.textContent), `Continue as ${email}`)
    await Promise.all([page.waitForNavigation(), page.click("button")])
    async function frameWith(label) {
      await page.waitForSelector("iframe")
      const frame = await (await page.$("iframe")).contentFrame()
      await frame.waitForFunction(
        (value) => document.querySelector("button")?.textContent === value,
        {},
        label,
      )
      return frame
    }
    const frame = await frameWith("Save")
    assert.deepEqual(
      await frame.evaluate(
        () => new Promise((resolve) => lasso.on("hello", ({ viewer }) => resolve(viewer))),
      ),
      { role: "guest", name: email },
    )
    assert.equal(await frame.evaluate(() => self.origin), "null")
    await page.evaluate(() =>
      window.postMessage(
        { lasso: 1, type: "event", name: "pick", data: { label: "wrong frame" } },
        "*",
      ),
    )
    await frame.evaluate(() =>
      parent.postMessage(
        { lasso: 2, type: "event", name: "pick", data: { label: "wrong version" } },
        "*",
      ),
    )
    const popupPromise = new Promise((resolve) => page.once("popup", resolve))
    await frame.evaluate(() => {
      window.open("app.js", "_blank")
    })
    const popup = await popupPromise
    try {
      assert.equal(
        await popup.evaluate(() => {
          try {
            if (!window.opener) return true
            window.opener.top.location.href = "about:blank"
            return false
          } catch {
            return true
          }
        }),
        true,
      )
    } finally {
      await popup.close()
      await page.bringToFront()
    }
    await page.evaluate(() => {
      window.previous = window.testSocket
    })
    await frame.evaluate(() =>
      lasso.state.on((change) => {
        if (change.load && change.scope === "shared") window.resynced = true
      }),
    )
    await x.fetch(base, { headers: { "test-drop": "1" } })
    await page.waitForFunction(() => window.previous.readyState === 3)
    await frame.evaluate(() => {
      window.gap = lasso.emit("pick", { label: "gap" })
      window.write = lasso.state.set("gap", 123)
    })
    assert.equal((await link.next("event")).data.label, "gap")
    await frame.waitForFunction(() => window.resynced)
    assert.ok(await frame.evaluate(() => window.write))
    assert.deepEqual(
      await frame.evaluate(() =>
        Promise.all([
          window.gap,
          lasso.emit("unknown"),
          lasso.emit("pick", "x".repeat(8192)),
          lasso.emit(
            "pick",
            Array.from({ length: 60 }).reduce((v) => [v], 0),
          ),
        ]),
      ),
      [
        { accepted: true },
        { accepted: false, reason: "undeclared" },
        { accepted: false, reason: "too-large" },
        { accepted: false, reason: "too-large" },
      ],
    )
    await page.waitForFunction(
      () => window.testSocket !== window.previous && window.testSocket.readyState === 1,
      { polling: 50 },
    )
    assert.ok(!frame.detached)
    await page.evaluate(() => {
      window.previous = window.testSocket
    })
    await x.fetch(base, { headers: { "test-drop": "capacity" } })
    await page.waitForFunction(
      () => window.testSocket !== window.previous && window.testSocket.readyState === 1,
      { polling: 50 },
    )
    assert.ok(!frame.detached)
    await frame.click("button")
    const event = await link.next("event")
    assert.equal(event.who, email)
    assert.equal(event.data.label, "sav")
    await page.reload()
    const saved = await frameWith("saved")
    await x.publish("board", { ...folder, "app.js": folder["app.js"] + `;b.textContent+=' again'` })
    await until(() => saved.detached)
    await frameWith("saved again")
    await x.setup("board", { people: {} })
    await page.waitForSelector("input", { visible: true })
    assert.equal(await page.evaluate(() => window.testSocket.readyState), 3)
    await x.setup("board", { visibility: "public", people: {} })
    await page.reload()
    await page.waitForSelector("iframe")
    const publicPage = await frameWith("Save again")
    await publicPage.evaluate(() => {
      location.href = "other.html"
    })
    assert.equal((await link.next("event")).data.label, "sub")
    await Promise.all([page.waitForNavigation(), x.api("board", "signout")])
    await page.waitForSelector("iframe")
    assert.ok(await page.evaluate(() => document.querySelector("form").hidden))
    await x.setup("board", { visibility: "people", people: {} })
    await page.waitForSelector("input", { visible: true })
    assert.equal(await page.$("iframe"), null)
  } finally {
    await browser.close()
  }
})

function chrome() {
  const [executablePath] = globSync(
    `${homedir()}/browsers/chrome-headless-shell/*/*/chrome-headless-shell`,
  )
  assert.ok(executablePath)
  return puppeteer.launch({
    executablePath,
    headless: "shell",
    acceptInsecureCerts: true,
    args: ["--no-sandbox", "--disable-gpu", "--ignore-certificate-errors"],
  })
}

test("Chrome guests edit the trusted Doc shell across separate sessions", async (t) => {
  const x = await local(t),
    other = "two@example.test"
  await x.setup("notes", { kind: "doc", people: { [email]: "edit", [other]: "edit" } })
  const link = await x.link("notes"),
    doc = new Y.Doc(),
    p = new Y.XmlElement("paragraph")
  doc.getXmlFragment("rich").push([p])
  const text = new Y.XmlText()
  p.push([text])
  text.insert(0, "Draft")
  link.send({
    type: "doc",
    snapshot: true,
    data: Buffer.concat([Buffer.of(0), Y.encodeStateAsUpdate(doc)]).toString("base64"),
  })
  const browser = await chrome()
  try {
    const open = async (who) => {
      const page = await (await browser.createBrowserContext()).newPage()
      page.setDefaultTimeout(10000)
      const url = await x.invite("notes", who)
      await page.goto(url).catch(() => {
        throw Error("Local invitation failed")
      })
      await Promise.all([page.waitForNavigation(), page.click("button")])
      await page.waitForSelector('.ProseMirror[contenteditable="true"]')
      assert.equal(await page.title(), "Example")
      return page
    }
    const a = await open(email),
      b = await open(other)
    for (const [writer, reader, letter] of [
      [a, b, "A"],
      [b, a, "B"],
    ]) {
      await writer.bringToFront()
      await writer.click(".ProseMirror")
      await writer.keyboard.press("End")
      await writer.keyboard.type(letter)
      await reader.waitForFunction(
        (s) => document.querySelector(".ProseMirror").textContent.includes(s),
        {},
        letter,
      )
      const edit = await until(() =>
        link.queue.find((m) => m.type === "doc" && Buffer.from(m.data, "base64")[0] === 0),
      )
      link.queue.splice(link.queue.indexOf(edit), 1)
      assert.equal(edit.email, writer === a ? email : other)
      Y.applyUpdate(doc, Buffer.from(edit.data, "base64").subarray(1))
      link.send({ type: "docAck", id: edit.id, ok: true })
    }
    assert.equal(text.toString(), "DraftAB")
  } finally {
    await browser.close()
    doc.destroy()
  }
})
