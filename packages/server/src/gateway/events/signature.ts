import { createHmac, timingSafeEqual } from "node:crypto"

export function validSecret(secret: string): boolean {
  if (!secret.startsWith("whsec_") || secret.length < 38 || secret.length > 94) return false
  const encoded = secret.slice(6)
  const key = Buffer.from(encoded, "base64")
  // Buffer also accepts URL-safe, unpadded and junk-suffixed input.
  return key.length >= 24 && key.length <= 64 && key.toString("base64") === encoded
}

export function sign(secret: string, id: string, timestamp: string, bytes: Uint8Array): string {
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${id}.${timestamp}.`)
    .update(bytes)
    .digest("base64")
  return `v1,${mac}`
}

export function verify(secret: string, headers: Headers, bytes: Uint8Array): string | undefined {
  const id = headers.get("webhook-id")
  const timestamp = headers.get("webhook-timestamp")
  const signatures = headers.get("webhook-signature")
  if (
    !id ||
    !/^[A-Za-z0-9_-]+$/.test(id) ||
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
    !signatures
  )
    return
  const expected = Buffer.from(sign(secret, id, timestamp, bytes))
  for (const signature of signatures.split(" ")) {
    const candidate = Buffer.from(signature)
    if (candidate.length === expected.length && timingSafeEqual(expected, candidate)) return id
  }
}
