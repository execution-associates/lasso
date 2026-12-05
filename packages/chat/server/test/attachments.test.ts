/** Files on messages: what the bytes are, whose they are, and how much of them there may be. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { safeName, sniff } from "../src/index.ts"
import { type Harness, harness, openStream, world } from "./helpers.ts"

const MAX = 64 * 1024
let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness({ attachmentMaxBytes: MAX, quotaBytes: 3 * MAX, quotaFiles: 5 })
  w = world(h)
})
afterEach(() => h.close())

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])
const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n")
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
)
const HTML = new TextEncoder().encode("<!doctype html><script>fetch('/v1/me')</script>")
const BINARY = new Uint8Array([0, 1, 2, 3, 0xff, 0xfe, 0, 9])

async function upload(
  bytes: Uint8Array,
  name?: string,
  token = w.annToken,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`${h.url}/v1/attachments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(name === undefined ? {} : { "X-Filename": encodeURIComponent(name) }),
      ...headers,
    },
    body: bytes as Uint8Array<ArrayBuffer>,
  })
  const text = await res.text()
  return { status: res.status, json: JSON.parse(text) as any }
}
const raw = (token: string, path: string) =>
  fetch(h.url + path, { headers: { Authorization: `Bearer ${token}` } })
const send = (thread: string, body: unknown, token = w.annToken) =>
  h.call(token, "POST", `/v1/threads/${thread}/messages`, body)
const stored = () => {
  const dir = join(h.dir, "chat-data", "attachments")
  return existsSync(dir) ? readdirSync(dir) : []
}

describe("what a file is", () => {
  test("is read from its bytes, never from its name or the type its sender claimed", async () => {
    // PNG bytes, called a text file, declared as HTML.
    const lie = await upload(PNG, "notes.txt", w.annToken, { "Content-Type": "text/html" })
    expect(lie.status).toBe(201)
    expect(lie.json.attachment).toMatchObject({
      type: "image/png",
      kind: "image",
      name: "notes.txt.png",
      size: PNG.byteLength,
    })
    expect((await upload(JPEG, "photo.JPG")).json.attachment).toMatchObject({
      type: "image/jpeg",
      name: "photo.JPG",
    })
    expect((await upload(PDF, "contract")).json.attachment).toMatchObject({
      type: "application/pdf",
      kind: "file",
      name: "contract.pdf",
    })
    // Bytes that are nothing known are a plain file.
    expect((await upload(BINARY, "blob.png", w.bobToken)).json.attachment).toMatchObject({
      type: "application/octet-stream",
      kind: "file",
    })
  })

  test("SVG and HTML are never an image: they are text files, and are served as text", async () => {
    for (const [bytes, name, declared] of [
      [SVG, "logo.svg", "image/svg+xml"],
      [HTML, "page.png", "image/png"],
      [HTML, "page.html", "text/html"],
    ] as const) {
      const up = await upload(bytes, name, w.annToken, { "Content-Type": declared })
      expect(up.json.attachment).toMatchObject({ type: "text/plain", kind: "file" })
      const got = await raw(w.annToken, `/v1/attachments/${up.json.attachment.id}`)
      expect(got.headers.get("content-type")).toBe("text/plain; charset=utf-8")
      expect(got.headers.get("content-disposition")).toStartWith("attachment;")
      expect(got.headers.get("x-content-type-options")).toBe("nosniff")
      expect(got.headers.get("content-security-policy")).toContain("sandbox")
    }
    expect(sniff(SVG)).toEqual({ type: "text/plain", kind: "file" })
    expect(sniff(new TextEncoder().encode("GIF89a<svg onload=alert(1)>")).kind).toBe("image")
    expect(sniff(new TextEncoder().encode("\n\n  <svg/>")).kind).toBe("file")
  })

  test("an iPhone's HEIC photo is named a HEIC, and kept a file", async () => {
    const box = (brand: string) =>
      new Uint8Array([
        0,
        0,
        0,
        24,
        ...new TextEncoder().encode(`ftyp${brand}`),
        0,
        0,
        0,
        0,
        1,
        2,
        3,
        4,
      ])
    for (const brand of ["heic", "heix", "mif1"]) {
      expect(sniff(box(brand))).toEqual({ type: "image/heic", kind: "file", ext: ["heic", "heif"] })
    }
    // Another ISO box, such as an MP4, is not a HEIC.
    expect(sniff(box("isom")).type).toBe("application/octet-stream")
    const up = await upload(box("heic"), "IMG_0001.HEIC")
    expect(up.status).toBe(201)
    expect(up.json.attachment).toMatchObject({
      name: "IMG_0001.HEIC",
      type: "image/heic",
      kind: "file",
    })
  })

  test("a name is kept as a name: no folders, no dots in front, nothing odd", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd")
    expect(safeName("..\\..\\boot.ini")).toBe("boot.ini")
    expect(safeName(".bashrc")).toBe("bashrc")
    expect(safeName("my report (final).pdf", ["pdf"])).toBe("my_report_final_.pdf")
    expect(safeName(undefined)).toBe("file")
    expect(safeName("///")).toBe("file")
    expect(safeName("a\u0000b\nc.txt")).toBe("a_b_c.txt")
    expect(safeName("x".repeat(300)).length).toBeLessThanOrEqual(100)
    expect(safeName("evil.html", ["png"])).toBe("evil.html.png")
  })
})

describe("limits", () => {
  test("a file over the size cap is refused, declared honestly or not, and an empty one too", async () => {
    const big = new Uint8Array(MAX + 1).fill(65)
    expect((await upload(big, "big.txt")).status).toBe(413)
    // A stream that does not say how long it is gets cut off at the cap just the same.
    const chunked = await fetch(`${h.url}/v1/attachments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${w.annToken}` },
      body: new ReadableStream({
        start(c) {
          c.enqueue(big.slice(0, MAX))
          c.enqueue(big.slice(0, 2))
          c.close()
        },
      }),
    })
    expect(chunked.status).toBe(413)
    expect((await upload(new Uint8Array(0), "empty")).status).toBe(400)
    expect((await upload(new Uint8Array(MAX).fill(65), "fits.txt")).status).toBe(201)
    expect(stored()).toHaveLength(1)
  })

  test("a person's files are capped in total, by bytes and by count, each on their own", async () => {
    const chunk = new Uint8Array(MAX).fill(66)
    for (let i = 0; i < 3; i++) expect((await upload(chunk, `f${i}.txt`)).status).toBe(201)
    const over = await upload(new Uint8Array(1).fill(66), "one-more.txt")
    expect(over.status).toBe(413)
    expect(over.json.error.code).toBe("quota_exceeded")
    // Bob's allowance is his own.
    for (let i = 0; i < 5; i++)
      expect((await upload(PNG, `b${i}.png`, w.bobToken)).status).toBe(201)
    expect((await upload(PNG, "b6.png", w.bobToken)).json.error.code).toBe("quota_exceeded")
    // Deleting makes room.
    const mine = h.store.db
      .query<{ id: string }, [string]>(
        "SELECT id FROM chat_attachments WHERE person_id = ? LIMIT 1",
      )
      .get(w.ann.id)
    expect((await h.call(w.annToken, "DELETE", `/v1/attachments/${mine?.id}`)).status).toBe(200)
    expect((await upload(PNG, "now-it-fits.png")).status).toBe(201)
  })

  test("uploading needs a device token like everything else", async () => {
    const res = await fetch(`${h.url}/v1/attachments`, {
      method: "POST",
      body: PNG as Uint8Array<ArrayBuffer>,
    })
    expect(res.status).toBe(401)
    expect((await upload(PNG, "x.png", w.jess.token)).status).toBe(401)
    expect(stored()).toHaveLength(0)
  })
})

describe("on a message", () => {
  test("the bot's event lists the files, and the bot can fetch exactly those", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    const a = (await upload(PNG, "chart.png")).json.attachment
    const b = (await upload(PDF, "q3.pdf")).json.attachment
    const sent = await send(thread, { text: "Here are the numbers", attachments: [a.id, b.id] })
    expect(sent.status).toBe(202)
    expect(sent.json.message.attachments).toEqual([a, b])
    const history = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    expect(history.json.messages[0].attachments).toEqual([a, b])

    const e = await h.claim(w.jess.token)
    expect(e?.attachments).toEqual([a, b])
    const got = await raw(w.jess.token, `/bot/v1/attachments/${a.id}`)
    expect(got.status).toBe(200)
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG)
    // Another bot is not handed it, whoever granted what.
    expect((await raw(w.other.token, `/bot/v1/attachments/${a.id}`)).status).toBe(404)
    // A file only, with no words, is a message too; no words and no file is not.
    const c = (await upload(JPEG, "photo.jpg")).json.attachment
    expect((await send(thread, { text: "", attachments: [c.id] })).status).toBe(202)
    expect((await send(thread, { text: "" })).status).toBe(400)
    expect((await send(thread, { text: "   " })).status).toBe(400)
  })

  test("only the sender's own unused upload can go on a message: anything else is the one 404", async () => {
    const annThread = await w.mainThread(w.annToken, "jess")
    const bobThread = await w.mainThread(w.bobToken, "jess")
    const anns = (await upload(PNG, "private.png")).json.attachment.id
    // Bob cannot attach, read or delete Ann's upload.
    const stolen = await send(bobThread, { text: "look", attachments: [anns] }, w.bobToken)
    expect(stolen.status).toBe(404)
    expect(stolen.json.error.code).toBe("not_found")
    expect((await raw(w.bobToken, `/v1/attachments/${anns}`)).status).toBe(404)
    expect((await h.call(w.bobToken, "DELETE", `/v1/attachments/${anns}`)).status).toBe(404)
    // The refused send left nothing behind.
    expect(await h.claim(w.jess.token)).toBeNull()

    expect((await send(annThread, { text: "mine", attachments: [anns] })).status).toBe(202)
    // Used once is used.
    expect((await send(annThread, { text: "again", attachments: [anns] })).status).toBe(404)
    expect(
      (await send(annThread, { text: "x", attachments: ["att_nope", "../../x"] })).status,
    ).toBe(404)
    expect((await send(annThread, { text: "x", attachments: Array(11).fill(anns) })).status).toBe(
      400,
    )
    // Before the bot's event is taken, the bot cannot fetch a file by guessing either.
    expect((await raw(w.jess.token, "/bot/v1/attachments/att_nope")).status).toBe(404)
    expect((await raw(w.jess.token, "/bot/v1/attachments/..%2F..%2Fchat.db")).status).toBe(404)
  })

  test("a bot's file reaches the person on its reply, and only with a key to that thread", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, thread, "send me the report")
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    const botUpload = (headers: Record<string, string>, token = w.jess.token) =>
      fetch(`${h.url}/bot/v1/attachments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "X-Filename": "report.pdf", ...headers },
        body: PDF as Uint8Array<ArrayBuffer>,
      })
    expect((await botUpload({})).status).toBe(400)
    expect(
      (await botUpload({ "X-Lasso-Chat-Thread": thread, "X-Lasso-Chat-Reply-Token": "prt_wrong" }))
        .status,
    ).toBe(403)
    const bobThread = await w.mainThread(w.bobToken, "jess")
    expect(
      (await botUpload({ "X-Lasso-Chat-Thread": bobThread, "X-Lasso-Chat-Reply-Token": key }))
        .status,
    ).toBe(403)
    const up = await botUpload({ "X-Lasso-Chat-Thread": thread, "X-Lasso-Chat-Reply-Token": key })
    expect(up.status).toBe(201)
    const id = ((await up.json()) as any).attachment.id
    // Not the person's until it is on a message.
    expect((await raw(w.annToken, `/v1/attachments/${id}`)).status).toBe(404)

    const reply = await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      thread_id: thread,
      reply_token: key,
      text: "Attached.",
      attachment_ids: [id],
    })
    expect(reply.status).toBe(200)
    expect(reply.json.message.attachments).toEqual([
      { id, name: "report.pdf", type: "application/pdf", size: PDF.byteLength, kind: "file" },
    ])
    const got = await raw(w.annToken, `/v1/attachments/${id}`)
    expect(got.status).toBe(200)
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PDF)
    expect((await raw(w.bobToken, `/v1/attachments/${id}`)).status).toBe(404)
    // The file is gone with the grant.
    h.store.revokeGrant(w.ann.id, "jess")
    expect((await raw(w.annToken, `/v1/attachments/${id}`)).status).toBe(404)
  })

  test("DELETE removes the bytes and the listing, and says so on the stream", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    const id = (await upload(PNG, "chart.png")).json.attachment.id
    const message = (await send(thread, { text: "chart", attachments: [id] })).json.message.id
    expect(stored()).toEqual([id])
    const s = await openStream(h.url, w.annToken)
    await s.next()
    expect((await h.call(w.annToken, "DELETE", `/v1/attachments/${id}`)).status).toBe(200)
    const e = await s.until((x) => x.event === "attachment_removed")
    expect(e.data).toEqual({ attachment_id: id, thread_id: thread, message_id: message })
    s.close()
    expect(stored()).toEqual([])
    expect((await raw(w.annToken, `/v1/attachments/${id}`)).status).toBe(404)
    expect((await h.call(w.annToken, "DELETE", `/v1/attachments/${id}`)).status).toBe(404)
    const history = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    expect(history.json.messages[0].attachments).toBeUndefined()
    // The bot is told of the message without a file that is no longer there.
    expect((await h.claim(w.jess.token))?.attachments).toBeUndefined()
  })

  test("an upload no message took is swept after a day", async () => {
    const used = (await upload(PNG, "used.png")).json.attachment.id
    const unused = (await upload(PNG, "unused.png")).json.attachment.id
    await send(await w.mainThread(w.annToken, "jess"), { text: "x", attachments: [used] })
    h.clock.offset += 25 * 60 * 60 * 1000
    await h.runner.tick()
    expect(stored()).toEqual([used])
    expect((await raw(w.annToken, `/v1/attachments/${unused}`)).status).toBe(404)
  })
})
