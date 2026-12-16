export const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, "0")).join("")
const bytes = (s: string) => new TextEncoder().encode(s)
const decode = (s: string) => Uint8Array.from(s.match(/../g)!, (b) => parseInt(b, 16))
export const hash = async (body: ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256", body))
export const digest = /^[a-f0-9]{64}$/
export class Signer {
  private key: Promise<CryptoKey>
  constructor(
    secret: string,
    purpose: "admin" | "link" | "session" | "asset" | "viewer" | "device" | "returning",
  ) {
    if (!digest.test(secret)) throw new Error("Invalid key binding")
    this.key = crypto.subtle
      .importKey("raw", decode(secret), "HKDF", false, ["deriveKey"])
      .then((master) =>
        crypto.subtle.deriveKey(
          { name: "HKDF", hash: "SHA-256", salt: bytes("lasso-share-v1"), info: bytes(purpose) },
          master,
          { name: "HMAC", hash: "SHA-256", length: 256 },
          false,
          ["sign", "verify"],
        ),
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
  async admin(request: Request, reserve?: (signature: string, expires: number) => boolean) {
    const time = request.headers.get("x-lasso-time") ?? "",
      signature = request.headers.get("x-lasso-signature") ?? ""
    if (
      !/^\d{13}$/.test(time) ||
      !digest.test(signature) ||
      Math.abs(Date.now() - Number(time)) > 60000
    )
      return
    const url = new URL(request.url)
    const sha = request.headers.get("x-lasso-sha256") ?? ""
    if (
      url.href.includes("?") ||
      !digest.test(sha) ||
      !(await this.verify(
        [request.method, url.host, url.pathname, time, sha].join("\n"),
        signature,
      ))
    )
      return
    const limit = url.pathname.includes("/blob/") ? 25 * 1024 * 1024 : 1024 * 1024
    if (Number(request.headers.get("content-length")) > limit)
      throw new Response(null, { status: 413 })
    const expires = Number(time) + 120000
    if (reserve && !reserve(signature, expires)) return
    const body = await readBody(request, limit)
    if ((await hash(body)) !== sha) return
    return { body, sha, signature, expires }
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
