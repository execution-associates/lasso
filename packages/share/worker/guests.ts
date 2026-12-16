import { Signer, readBody } from "./auth.ts"
export interface Config {
  kind?: "doc" | "page"
  base: string
  owner: string
  title: string
  visibility: "private" | "people" | "public"
  anonymousWrite?: boolean
  people: Record<string, "view" | "edit">
}
const day = 86400000
const cookie = (c: Config) => (new URL(c.base).pathname === "/" ? "__Host-lasso" : "__Secure-lasso")
export function address(req: Request) {
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown"
  if (!ip.includes(":")) return ip
  try {
    const canonical = new URL(`https://[${ip}]/`).hostname.slice(1, -1)
    const [left = "", right = ""] = canonical.split("::"),
      a = left ? left.split(":") : [],
      b = right ? right.split(":") : []
    return [...a, ...Array(8 - a.length - b.length).fill("0"), ...b].slice(0, 4).join(":")
  } catch {
    return "unknown"
  }
}
const normalize = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "")
export const escapeHtml = (s: string) =>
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
    private cookies: Signer,
    private devices: Signer,
    private returning: Signer,
    private mail: Mail,
    private from: (base: string) => string | null,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS access(id INTEGER PRIMARY KEY,config TEXT);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,email TEXT,expires INTEGER);
 CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
 CREATE TABLE IF NOT EXISTS epoch(id TEXT);INSERT INTO epoch SELECT lower(hex(randomblob(16))) WHERE NOT EXISTS(SELECT 1 FROM epoch);
 CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,email TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS invited(email TEXT PRIMARY KEY,id TEXT);
 CREATE TABLE IF NOT EXISTS requests(bucket TEXT,at INTEGER);CREATE INDEX IF NOT EXISTS request_time ON requests(at);CREATE INDEX IF NOT EXISTS bucket_at ON requests(bucket,at)`)
  }
  config(): Config | undefined {
    const row = this.sql.exec("SELECT config FROM access").toArray()[0]
    return row ? JSON.parse(String(row.config)) : undefined
  }
  static validate(c: Config) {
    if (
      (c.kind !== undefined && c.kind !== "doc" && c.kind !== "page") ||
      (c.kind === "doc" && c.anonymousWrite === true) ||
      !["private", "people", "public"].includes(c.visibility) ||
      typeof c.title !== "string" ||
      typeof c.owner !== "string" ||
      c.title.length > 200 ||
      c.owner.length > 120 ||
      (c.anonymousWrite !== undefined && typeof c.anonymousWrite !== "boolean") ||
      !c.people ||
      typeof c.people !== "object" ||
      Array.isArray(c.people)
    )
      throw new Response(null, { status: 400 })
    for (const [email, role] of Object.entries(c.people))
      if (
        !["view", "edit"].includes(role) ||
        normalize(email) !== email ||
        email.length > 254 ||
        !/^[^@\s]+@[^@\s]+$/.test(email) ||
        /[<>,;"\p{Cc}]/u.test(email)
      )
        throw new Response(null, { status: 400 })
    c.title = c.title.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    c.owner = c.owner.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
  }
  configure(c: Config) {
    Guests.validate(c)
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
    this.sql.exec(
      "UPDATE epoch SET id=lower(hex(randomblob(16)));DELETE FROM sessions; DELETE FROM links; DELETE FROM invited",
    )
  }
  private epoch() {
    return String(this.sql.exec("SELECT id FROM epoch").one().id)
  }
  private anonymous(persistent = true) {
    return `d.${persistent ? Date.now() + 30 * day : "temp"}.${crypto.randomUUID()}.${this.epoch()}`
  }
  async session(request: Request, c: Config) {
    const name = cookie(c) + "="
    const raw = request.headers
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(name))
      ?.slice(name.length)
    if (!raw) return
    const i = raw.lastIndexOf("."),
      id = raw.slice(0, i)
    const signer = id.startsWith("d.") ? this.devices : this.cookies
    if (i > 0 && (await signer.verify(JSON.stringify([c.base, id]), raw.slice(i + 1)))) return id
  }
  viewer(id: string, config?: Config) {
    if (id.startsWith("d."))
      return (config ?? this.config())?.visibility === "public" &&
        (id.startsWith("d.temp.") || Number(id.split(".")[1]) > Date.now()) &&
        id.endsWith("." + this.epoch())
        ? {
            // Renewed cookies prefix the original storage identity with a fresh expiry.
            id: id.split(".").length === 5 ? "d." + id.split(".").slice(2).join(".") : id,
            who: "anonymous",
            role: "anonymous",
          }
        : undefined
    const row = this.sql
      .exec("SELECT email FROM sessions WHERE id=? AND expires>?", id, Date.now())
      .toArray()[0]
    if (row) return { id: String(row.email), who: String(row.email), role: "guest" }
  }
  async socketId(request: Request, c: Config) {
    const id = await this.session(request, c)
    if (c.visibility === "public" && !this.viewer(id ?? "")) return this.anonymous(false)
    return id
  }
  private async issue(c: Config, id: string) {
    const signature = await (id.startsWith("d.") ? this.devices : this.cookies).sign(
      JSON.stringify([c.base, id]),
    )
    return `${cookie(c)}=${id}.${signature}; Path=${new URL(c.base).pathname}; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000`
  }
  async device(request: Request, c: Config) {
    if (c.visibility !== "public") return
    const session = (await this.session(request, c)) ?? "",
      viewer = this.viewer(session)
    if (!viewer) return this.issue(c, this.anonymous())
    if (viewer.role === "anonymous" && Number(session.split(".")[1]) < Date.now() + 15 * day)
      return this.issue(c, `d.${Date.now() + 30 * day}.${viewer.id.slice(2)}`)
  }
  private async send(c: Config, email: string, invite: boolean, resend?: string) {
    if (c.visibility === "private" || !Object.hasOwn(c.people, email)) return
    const id = crypto.randomUUID(),
      expires = Date.now() + 7 * day
    if (
      invite &&
      !this.sql.exec(
        "INSERT OR IGNORE INTO invited VALUES(?,?)",
        resend ? "resend:" + resend : email,
        id,
      ).rowsWritten
    )
      return
    this.sql.exec("DELETE FROM links WHERE expires<=?", Date.now())
    this.sql.exec("INSERT INTO links VALUES(?,?,?)", id, email, expires)
    try {
      const token = await this.signer.sign(JSON.stringify(["link", c.base, id, email, expires]))
      const current = this.config()
      if (
        !current ||
        current.base !== c.base ||
        current.visibility === "private" ||
        !Object.hasOwn(current.people, email)
      )
        return
      const link = `${c.base}_auth?t=${id}.${token}`
      const subject = `${c.owner} shared ${c.title} with you`,
        note = `This link works for ${email} only and expires in 7 days.`
      const from = this.from(c.base)
      if (!from) throw Error("Mail unavailable")
      await this.mail.send({
        from,
        to: email,
        subject,
        text: `${subject}\n\n${link}\n\n${note}`,
        html: `<p>${escapeHtml(subject)}</p><p><a href="${escapeHtml(link)}">Open the ${c.kind === "doc" ? "Doc" : "page"}</a></p><p>${escapeHtml(note)}</p>`,
      })
    } catch {
      this.sql.exec("DELETE FROM links WHERE id=?", id)
      this.sql.exec("DELETE FROM invited WHERE id=?", id)
      throw new Error("Mail unavailable")
    }
  }
  async invite(c: Config, email: string, resend?: string) {
    if (resend !== undefined && (typeof resend !== "string" || !/^[-a-f0-9]{36}$/.test(resend)))
      return new Response(null, { status: 400 })
    if (!Object.hasOwn(c.people, normalize(email)) || c.visibility === "private")
      return new Response(null, { status: 400 })
    try {
      await this.send(c, normalize(email), true, resend)
      return new Response(null, { status: 204 })
    } catch {
      return new Response(null, { status: 502 })
    }
  }
  async request(req: Request, ctx: DurableObjectState) {
    const answer = new Response(null, { status: 202 })
    const type = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if (
      req.headers.get("origin") !== new URL(req.url).origin ||
      !(type === "application/json" || type === "application/x-www-form-urlencoded")
    )
      return answer
    const email = await readBody(req, 2048)
        .then((body) => {
          const text = new TextDecoder().decode(body)
          return normalize(
            type === "application/json"
              ? JSON.parse(text)?.email
              : new URLSearchParams(text).get("email"),
          )
        })
        .catch(() => ""),
      c = this.config()
    if (!c || !email || email.length > 254) return answer
    const now = Date.now(),
      ip = "ip:" + address(req)
    const proof = req.headers
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookie(c) + "-return="))
      ?.split("=")[1]
    const [expiry = "", sig = ""] = (proof ?? "").split(".")
    const known =
      Number(expiry) > now &&
      (await this.returning.verify(JSON.stringify([c.base, email, expiry]), sig))
    this.sql.exec(
      "DELETE FROM requests WHERE at<=? OR (bucket LIKE 'ip:%' AND at<=?)",
      now - day,
      now - 3600000,
    )
    const count = (key: string, window = 3600000) =>
      Number(
        this.sql
          .exec("SELECT count(*) n FROM requests WHERE bucket=? AND at>?", key, now - window)
          .one().n,
      )
    const used = count(ip)
    if (used >= (known ? 5 : 3)) return answer
    if (
      !used &&
      Number(
        this.sql
          .exec("SELECT count(DISTINCT bucket) n FROM requests WHERE bucket LIKE 'ip:%'")
          .one().n,
      ) >= 1024
    )
      this.sql.exec(
        "DELETE FROM requests WHERE bucket=(SELECT bucket FROM requests WHERE bucket LIKE 'ip:%' GROUP BY bucket ORDER BY max(at) LIMIT 1)",
      )
    this.sql.exec("INSERT INTO requests VALUES(?,?)", ip, now)
    const current = this.config()
    if (
      !current ||
      current.base !== c.base ||
      !Object.hasOwn(current.people, email) ||
      count("email:" + email) >= (known ? 5 : 3) ||
      count("email:" + email, day) >= 10
    )
      return answer
    this.sql.exec("INSERT INTO requests VALUES(?,?)", "email:" + email, now)
    ctx.waitUntil(this.send(current, email, false).catch(() => {}))
    return answer
  }
  async link(url: URL, c: Config) {
    const [id, sig, extra] = (url.searchParams.get("t") ?? "").split(".")
    if (!id || !sig || extra !== undefined) return
    const row = this.sql.exec("SELECT email,expires FROM links WHERE id=?", id).toArray()[0]
    if (
      !row ||
      (url.searchParams.has("email") && normalize(url.searchParams.get("email")) !== row.email) ||
      !(await this.signer.verify(JSON.stringify(["link", c.base, id, row.email, row.expires]), sig))
    )
      return
    if (Number(row.expires) > Date.now()) return { id, email: String(row.email) }
  }
  async exchange(link: { id: string; email: string }, c: Config) {
    const id = crypto.randomUUID(),
      value = await this.issue(c, id),
      expiry = String(Date.now() + 180 * day),
      proof = await this.returning.sign(JSON.stringify([c.base, link.email, expiry]))
    if (
      !this.sql.exec("DELETE FROM links WHERE id=? AND expires>?", link.id, Date.now()).rowsWritten
    )
      return
    this.sql.exec("DELETE FROM sessions WHERE expires<=?", Date.now())
    this.sql.exec("INSERT INTO sessions VALUES(?,?,?)", id, link.email, Date.now() + 30 * day)
    const response = new Response(null, {
      status: 303,
      headers: {
        location: c.base,
        "set-cookie": value,
        "referrer-policy": "no-referrer",
        "cache-control": "no-store, no-transform",
      },
    })
    response.headers.append(
      "set-cookie",
      `${cookie(c)}-return=${expiry}.${proof}; Path=${new URL(c.base).pathname}; Secure; HttpOnly; SameSite=Lax; Max-Age=15552000`,
    )
    return response
  }
}
