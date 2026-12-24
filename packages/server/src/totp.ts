// One-time codes computed by throne from a login's seed (RFC 6238 TOTP over
// RFC 4226 HOTP), so a code costs no call to the vault that keeps the seed.
import { createHmac } from "node:crypto"

export interface TotpSpec {
  readonly secret: Buffer
  readonly digits: number
  readonly period: number
  readonly algorithm: "sha1" | "sha256" | "sha512"
}

const base32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

/** A base32 seed as authenticator apps write it: case, spaces and padding ignored. */
export function fromBase32(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "")
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of clean) {
    const index = base32.indexOf(char)
    if (index < 0) throw new Error("not a base32 seed")
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/**
 * A seed as a vault keeps it: an otpauth://totp/… URI, or a bare base32
 * secret (6 digits, 30 s, SHA-1). Undefined when it is neither.
 */
export function parseTotp(seed: string): TotpSpec | undefined {
  const text = seed.trim()
  try {
    if (text.startsWith("otpauth://")) {
      const url = new URL(text)
      if (url.host !== "totp") return undefined
      const secret = url.searchParams.get("secret")
      if (!secret) return undefined
      const algorithm = (url.searchParams.get("algorithm") ?? "SHA1").toLowerCase()
      if (algorithm !== "sha1" && algorithm !== "sha256" && algorithm !== "sha512") return undefined
      const digits = Number(url.searchParams.get("digits") ?? 6)
      const period = Number(url.searchParams.get("period") ?? 30)
      if (!Number.isInteger(digits) || digits < 6 || digits > 10) return undefined
      if (!Number.isInteger(period) || period < 1) return undefined
      return { secret: fromBase32(secret), digits, period, algorithm }
    }
    const secret = fromBase32(text)
    return secret.length === 0 ? undefined : { secret, digits: 6, period: 30, algorithm: "sha1" }
  } catch {
    return undefined
  }
}

/** The code at `now` (ms), and how many seconds it stays good. */
export function totp(spec: TotpSpec, now = Date.now()): { code: string; secondsLeft: number } {
  const seconds = Math.floor(now / 1000)
  const counter = Math.floor(seconds / spec.period)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac(spec.algorithm, spec.secret).update(message).digest()
  const offset = mac[mac.length - 1]! & 0x0f
  const binary = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** spec.digits
  return {
    code: String(binary).padStart(spec.digits, "0"),
    secondsLeft: spec.period - (seconds % spec.period),
  }
}
