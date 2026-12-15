import { Signer, readBody } from "./auth.ts"
export interface Config {
  base: string
  owner: string
  title: string
  visibility: "private" | "people" | "public"
  people: Record<string, "view" | "edit">
}
const day = 86400000
const cookie = "__Secure-lasso"
const normalize = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "")
const escapeHtml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
export interface Mail {
  send(message: {
    to: string
    from: string
    subject: string
    text: string
    html: string
  }): Promise<unknown>
}
export class Guests {
  constructor(
    private sql: SqlStorage,
    private signer: Signer,
    private mail: Mail,
    private from: string,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS access(id INTEGER PRIMARY KEY,config TEXT);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,email TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,email TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS invited(email TEXT PRIMARY KEY,id TEXT);
 CREATE TABLE IF NOT EXISTS requests(bucket TEXT,at INTEGER);CREATE INDEX IF NOT EXISTS bucket_at ON requests(bucket,at)`)
  }
  config(): Config | undefined {
    const row = this.sql.exec("SELECT config FROM access").toArray()[0]
    return row ? JSON.parse(String(row.config)) : undefined
  }
  configure(c: Config) {
    if (
      !["private", "people", "public"].includes(c.visibility) ||
      typeof c.title !== "string" ||
      typeof c.owner !== "string" ||
      /[\r\n]/.test(c.title + c.owner) ||
      !c.people ||
      typeof c.people !== "object" ||
      Array.isArray(c.people)
    )
      throw new Error()
    for (const [email, role] of Object.entries(c.people))
      if (
        !["view", "edit"].includes(role) ||
        normalize(email) !== email ||
        email.length > 254 ||
        !/^[^@\s]+@[^@\s]+$/.test(email) ||
        /[<>,;"\p{Cc}]/u.test(email)
      )
        throw new Error()
    const old = this.config()
    if (old?.base !== c.base || old.visibility !== c.visibility) this.signout()
    for (const email of Object.keys(old?.people ?? {}))
      if (!Object.hasOwn(c.people, email)) {
        for (const table of ["sessions", "links", "invited"])
          this.sql.exec(`DELETE FROM ${table} WHERE email=?`, email)
      }
    this.sql.exec("INSERT OR REPLACE INTO access VALUES(1,?)", JSON.stringify(c))
  }
  signout() {
    this.sql.exec("DELETE FROM sessions; DELETE FROM links; DELETE FROM invited")
  }
  clear() {
    this.signout()
    this.sql.exec("DELETE FROM access; DELETE FROM requests")
  }
  session(request: Request) {
    return request.headers
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookie + "="))
      ?.slice(cookie.length + 1)
  }
  viewer(id: string) {
    const row = this.sql
      .exec("SELECT email FROM sessions WHERE id=? AND expires>?", id, Date.now())
      .toArray()[0]
    if (!row) return
    return row.email === null
      ? { id, who: "anonymous", role: "anonymous" }
      : { id: String(row.email), who: String(row.email), role: "guest" }
  }
  private create(email: string | null) {
    const id = crypto.randomUUID()
    this.sql.exec("DELETE FROM sessions WHERE expires<=?", Date.now())
    this.sql.exec("INSERT INTO sessions VALUES(?,?,?)", id, email, Date.now() + 30 * day)
    return id
  }
  socketId(request: Request, c: Config) {
    const id = this.session(request)
    if (c.visibility === "public" && !this.viewer(id ?? "")) return this.create(null)
    return id
  }
  private issue(c: Config, email: string | null) {
    const id = this.create(email)
    return `${cookie}=${id}; Path=${new URL(c.base).pathname}; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000`
  }
  device(request: Request, c: Config) {
    if (c.visibility === "public" && !this.viewer(this.session(request) ?? ""))
      return this.issue(c, null)
  }
  private async send(c: Config, email: string, invite: boolean) {
    if (c.visibility === "private" || !Object.hasOwn(c.people, email)) return
    const id = crypto.randomUUID(),
      expires = Date.now() + 7 * day
    if (
      invite &&
      !this.sql.exec("INSERT OR IGNORE INTO invited VALUES(?,?)", email, id).rowsWritten
    )
      return
    this.sql.exec("DELETE FROM links WHERE expires<=?", Date.now())
    this.sql.exec("INSERT INTO links VALUES(?,?,?)", id, email, expires)
    try {
      const token = await this.signer.sign(JSON.stringify(["link", c.base, id, email, expires]))
      const link = `${c.base}_auth?t=${id}.${token}`
      const subject = `${c.owner} shared ${c.title} with you`,
        note = `This link works for ${email} only and expires in 7 days.`
      await this.mail.send({
        from: this.from,
        to: email,
        subject,
        text: `${subject}\n\n${link}\n\n${note}`,
        html: `<p>${escapeHtml(subject)}</p><p><a href="${escapeHtml(link)}">Open the page</a></p><p>${escapeHtml(note)}</p>`,
      })
    } catch {
      this.sql.exec("DELETE FROM links WHERE id=?", id)
      this.sql.exec("DELETE FROM invited WHERE id=?", id)
      throw new Error("Mail unavailable")
    }
  }
  async invite(c: Config, email: string) {
    if (!Object.hasOwn(c.people, normalize(email)) || c.visibility === "private")
      return new Response(null, { status: 400 })
    try {
      await this.send(c, normalize(email), true)
      return new Response(null, { status: 204 })
    } catch {
      return new Response(null, { status: 502 })
    }
  }
  async request(req: Request, ctx: DurableObjectState) {
    const answer = new Response(null, { status: 202 })
    const email = await readBody(req, 2048)
        .then((body) => normalize(JSON.parse(new TextDecoder().decode(body))?.email))
        .catch(() => ""),
      c = this.config()
    if (!c || !email || email.length > 254) return answer
    const now = Date.now(),
      ip = "ip:" + (req.headers.get("cf-connecting-ip") ?? "unknown")
    this.sql.exec("DELETE FROM requests WHERE at<=?", now - 3600000)
    for (const bucket of [ip, "email:" + email]) {
      if (
        (this.sql.exec("SELECT count(*) AS n FROM requests WHERE bucket=?", bucket).one()
          .n as number) >= 5
      )
        return answer
      this.sql.exec("INSERT INTO requests VALUES(?,?)", bucket, now)
    }
    ctx.waitUntil(this.send(c, email, false).catch(() => {}))
    return answer
  }
  async exchange(url: URL, c: Config) {
    const denied = new Response(null, {
      status: 403,
      headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" },
    })
    const [id, sig, extra] = (url.searchParams.get("t") ?? "").split(".")
    if (!id || !sig || extra !== undefined) return denied
    const row = this.sql.exec("SELECT email,expires FROM links WHERE id=?", id).toArray()[0]
    if (
      !row ||
      (url.searchParams.has("email") && normalize(url.searchParams.get("email")) !== row.email) ||
      !(await this.signer.verify(JSON.stringify(["link", c.base, id, row.email, row.expires]), sig))
    )
      return denied
    if (!this.sql.exec("DELETE FROM links WHERE id=? AND expires>?", id, Date.now()).rowsWritten)
      return denied
    return new Response(null, {
      status: 303,
      headers: {
        location: c.base,
        "set-cookie": this.issue(c, String(row.email)),
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      },
    })
  }
}
