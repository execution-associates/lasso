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
    "app.js": `const b=document.querySelector('button');b.textContent=localStorage.getItem('answer')||'Save';b.onclick=async()=>{localStorage.setItem('answer','saved');const label=await lasso.state.get('ls:answer',{scope:'mine'});lasso.emit('pick',{label})}`,
  }
  await x.publish("board", folder)
  const link = await x.link("board")
  const [executablePath] = globSync(
    `${homedir()}/browsers/chrome-headless-shell/*/*/chrome-headless-shell`,
  )
  assert.ok(executablePath)
  const browser = await puppeteer.launch({
    executablePath,
    headless: "shell",
    acceptInsecureCerts: true,
    args: ["--no-sandbox", "--disable-gpu", "--ignore-certificate-errors"],
  })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await page.goto(base)
    await page.waitForSelector("input", { visible: true })
    await page.type("input", email)
    await page.click("button")
    await until(() => x.mail.length)
    const url = x.mail[0].text.match(/https:\/\/\S+/)[0]
    await page.goto(url).catch(() => {
      throw new Error("Local sign-in failed")
    })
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
    await frame.click("button")
    const event = await link.next("event")
    assert.equal(event.who, email)
    assert.equal(event.data.label, "sav")
    await page.reload()
    const saved = await frameWith("saved")
    await x.publish("board", { ...folder, "app.js": folder["app.js"] + `;b.textContent+=' again'` })
    await until(() => saved.detached)
    await frameWith("saved again")
    await x.api("board", "signout")
    await page.waitForSelector("input", { visible: true })
    assert.equal(await page.$("iframe"), null)
  } finally {
    await browser.close()
  }
})
