export const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, "0")).join("")
const bytes = (s: string) => new TextEncoder().encode(s)
const decode = (s: string) => Uint8Array.from(s.match(/../g)!, (b) => parseInt(b, 16))
export const hash = async (body: ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256", body))
export const digest = /^[a-f0-9]{64}$/
export class Signer {
  private key: Promise<CryptoKey>
  constructor(secret: string) {
    if (!digest.test(secret)) throw new Error("Invalid key binding")
    this.key = crypto.subtle.importKey(
      "raw",
      decode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    )
  }
  async sign(input: string) {
    return hex(await crypto.subtle.sign("HMAC", await this.key, bytes(input)))
  }
  async verify(input: string, signature: string) {
    return (
      digest.test(signature) &&
      crypto.subtle.verify("HMAC", await this.key, decode(signature), bytes(input))
    )
  }
  async admin(request: Request, sql: SqlStorage) {
    const time = request.headers.get("x-lasso-time") ?? "",
      signature = request.headers.get("x-lasso-signature") ?? ""
    if (
      !/^\d{13}$/.test(time) ||
      !digest.test(signature) ||
      Math.abs(Date.now() - Number(time)) > 60000
    )
      return
    const url = new URL(request.url)
    if (url.search) return
    const limit = url.pathname.includes("/blob/") ? 25 * 1024 * 1024 : 1024 * 1024
    const body = await readBody(request, limit),
      sha = await hash(body)
    if (
      !(await this.verify([request.method, url.pathname, time, sha].join("\n"), signature)) ||
      Math.abs(Date.now() - Number(time)) > 60000
    )
      return
    sql.exec("DELETE FROM replay WHERE expires < ?", Date.now())
    if (
      !sql.exec("INSERT OR IGNORE INTO replay VALUES(?,?)", signature, Number(time) + 60000)
        .rowsWritten
    )
      return
    return { body, sha }
  }
}
export async function readBody(req: Request, limit: number) {
  const chunks: Uint8Array[] = []
  let size = 0
  if (req.body)
    for await (const chunk of req.body) {
      size += chunk.length
      if (size > limit) throw new Response(null, { status: 413 })
      chunks.push(chunk)
    }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result.buffer
}
