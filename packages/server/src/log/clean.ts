// What is taken out of a log entry before it is stored (log.ts): the secrets
// lasso knows, card numbers, and one-time codes and sign-in links. And whether
// one of the person's exclusions keeps it out whole. All pure.
import { maskText } from "../tap.ts"

export interface Mask {
  readonly name: string
  readonly value: string
}

/** Entries longer than this are cut, and say so. */
export const textCap = 256 * 1024

const luhn = (digits: string): boolean => {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1 && (n *= 2) > 9) n -= 9
    sum += n
  }
  return sum % 10 === 0
}
// The lengths and first digits cards have, so an id or a timestamp is not taken for one.
const card =
  /(?<![\w.-])(?:4\d{3}|5[1-5]\d{2}|2[2-7]\d{2}|6(?:011|5\d{2})|3[47]\d{2})(?:[ -]?\d){11,12}(?![\w-])/g

const maskCards = (text: string): string =>
  text.replace(card, (found) => {
    const digits = found.replace(/\D/g, "")
    return digits.length === (digits.startsWith("3") ? 15 : 16) && luhn(digits)
      ? "[card number removed]"
      : found
  })

// A code is only looked for beside words that say one is there: a number alone
// is a number. Every pattern here is linear in the text: what comes in from
// outside is run through them, and must not be able to hold the process up.
const codeWords =
  /\b(?:verification|verify|confirmation|confirm|access|log[- ]?in|sign[- ]?in|security|one[- ]time|2fa|two[- ]factor|passcode|otp|authentication|magic)\b[^\n]{0,24}\b(?:code|pin|link)\b|\bcode\b[^\n]{0,24}\b(?:log[- ]?in|sign[- ]?in|verif)|\b(?:passcode|otp)\b/gi
const digits = String.raw`(?:\d{4,8}|\d{3}[- ]\d{3}|\d{4}[- ]\d{4}|[A-Z]{1,3}-\d{4,8})(?![\w-]|[.,]\d)`
// "Your Uber code: 4829", but not a postal, area, error or discount code.
const codeThen = new RegExp(
  String.raw`(?<!\b(?:zip|postal|area|error|status|exit|promo|discount|coupon|source|country|sort|product|item|dress|qr|bar)[ -]?)(\b(?:code|pin)\b(?: is|:| is:)? {0,3})${digits}`,
  "gi",
)
const thenCode = new RegExp(
  String.raw`(?<![\w-])${digits}( is (?:your|the) [^\n]{0,40}\bcode\b)`,
  "gi",
)
const numeric =
  /(?<![\w$/-])(?:\d{4,8}|\d{3}[- ]\d{3}|\d{4}[- ]\d{4})(?![\w/-]|[.,]\d|\s?(?:%|[ap]m\b|usd\b))/gi
const mixed = /(?<![\w/.@-])(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,12}(?![\w/@-])/g
const prefixed = /\b[A-Z]{1,3}-\d{4,8}\b/g
const link = /\bhttps?:\/\/[^\s<>()[\]"']+/g
const before = 200
const after = 600

const maskCodesIn = (text: string): string =>
  text
    .replace(link, (found) => {
      const path = found.indexOf("/", found.indexOf("//") + 2)
      return path !== -1 && /[A-Za-z0-9_-]{16}/.test(found.slice(path))
        ? `[link removed: ${found.slice(found.indexOf("//") + 2, path).slice(0, 100)}]`
        : found
    })
    .replace(prefixed, "[code removed]")
    .replace(numeric, (found) => (/^(?:19|20)\d{2}$/.test(found) ? found : "[code removed]"))
    .replace(mixed, "[code removed]")

function maskCodes(given: string): string {
  const text = given.replace(codeThen, "$1[code removed]").replace(thenCode, "[code removed]$1")
  const spans: Array<[number, number]> = []
  for (const found of text.matchAll(codeWords)) {
    const from = Math.max(0, found.index - before)
    const to = found.index + found[0].length + after
    const last = spans.at(-1)
    if (last && from <= last[1]) last[1] = to
    else spans.push([from, to])
  }
  let out = ""
  let at = 0
  for (const [start, end] of spans) {
    // To the ends of the words the span cuts through, so half a code is not left.
    let from = Math.max(at, start)
    while (from > at && /\S/.test(text[from - 1]!)) from--
    let to = Math.max(from, Math.min(text.length, end))
    while (to < text.length && /\S/.test(text[to]!)) to++
    out += text.slice(at, from) + maskCodesIn(text.slice(from, to))
    at = to
  }
  return out + text.slice(at)
}

/** Cut between words where there is a space near, so half a number is not left. */
function cutAt(text: string, cap: number): string {
  if (text.length <= cap) return text
  const head = text.slice(0, cap)
  const space = head.search(/\s\S{0,200}$/)
  return space === -1 ? head : head.slice(0, space)
}

/** `text` as it may be kept, whether anything was taken out of it, and whether it was cut. */
export function cleanText(
  text: string,
  masks: ReadonlyArray<Mask>,
): { text: string; masked: boolean; cut: boolean } {
  // Postgres keeps no NUL in text. Secrets go before the cut: none is left in half.
  const whole = text.replaceAll("\0", "")
  const safe = maskText(whole, masks)
  const kept = cutAt(safe, textCap)
  const clean = maskCodes(maskCards(kept))
  return { text: clean, masked: safe !== whole || clean !== kept, cut: kept !== safe }
}

// Between the strings of a structure cleaned as one text. A line of its own, which no string holds.
const between = "\n\u0001\n"

/**
 * A structure as it may be kept: its strings cleaned together, since what
 * says a code is there ("Your code") and the code are often in two fields.
 * Undefined when it is too big to keep.
 */
export function cleanData(
  data: unknown,
  masks: ReadonlyArray<Mask>,
): { data: unknown; masked: boolean } | undefined {
  const strings: string[] = []
  // What JSON makes of it, so what is walked is what would be stored.
  const plain = JSON.parse(JSON.stringify(data) ?? "null") as unknown
  const text = (value: string) =>
    // jsonb takes neither a NUL nor half a surrogate pair.
    value
      .replaceAll("\0", "")
      .replaceAll("\u0001", "")
      .replace(/\p{Surrogate}/gu, "\ufffd")
  const gather = (value: unknown): unknown => {
    if (typeof value === "string") return strings.push(text(value)) - 1
    if (Array.isArray(value)) return value.map(gather)
    if (typeof value === "object" && value !== null)
      return Object.entries(value).map(([key, one]) => [maskText(text(key), masks), gather(one)])
    return value
  }
  const shape = gather(plain)
  const joined = strings.join(between)
  if (joined.length > textCap) return undefined
  const clean = cleanText(joined, masks)
  const parts = strings.length === 0 ? [] : clean.text.split(between)
  // A mask that crossed two strings: neither can be told apart from the other.
  if (parts.length !== strings.length) return undefined
  const build = (value: unknown, made: unknown): unknown => {
    if (typeof value === "string") return parts[made as number]
    if (Array.isArray(value)) return value.map((one, at) => build(one, (made as unknown[])[at]))
    if (typeof value === "object" && value !== null) {
      const pairs = made as Array<[string, unknown]>
      return Object.fromEntries(
        Object.values(value).map((one, at) => [pairs[at]![0], build(one, pairs[at]![1])]),
      )
    }
    return value
  }
  return { data: build(plain, shape), masked: clean.masked }
}

// ---- exclusions ------------------------------------------------------------------

export type TermKind = "word" | "address" | "pattern"
export interface Term {
  /** A word or phrase; an email address or a domain; words with `*` for anything on that line. */
  readonly kind: TermKind
  readonly value: string
}
/** Something the person keeps out of the log: every term must match. */
export interface Exclusion {
  readonly name: string
  readonly terms: ReadonlyArray<Term>
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const compiled = new Map<string, (text: string) => boolean>()

/** The literal parts of a pattern, between its `*`s. */
export const partsOf = (pattern: string): string[] =>
  pattern
    .toLowerCase()
    .split("*")
    .filter((one) => one.trim() !== "")

/** The term's test. Not a regular expression of the person's own: one could hold up every message. */
export function termTest({ kind, value }: Term): (text: string) => boolean {
  const key = `${kind}:${value}`
  const held = compiled.get(key)
  if (held) return held
  const made = ((): ((text: string) => boolean) => {
    if (kind === "pattern") {
      const parts = partsOf(value)
      return (text) =>
        text
          .toLowerCase()
          .split("\n")
          .some((line) => {
            let at = 0
            for (const part of parts) {
              const found = line.indexOf(part, at)
              if (found === -1) return false
              at = found + part.length
            }
            return parts.length > 0
          })
    }
    const named = value.trim()
    const test =
      kind === "word"
        ? new RegExp(
            `(?<![\\p{L}\\p{N}_])${escape(named).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}_])`,
            "iu",
          )
        : named.includes("@") && !named.startsWith("@")
          ? new RegExp(`(?<![\\w.+-])${escape(named)}(?![\\w-]|\\.\\w)`, "iu")
          : // A domain and those below it, in an address or a link.
            new RegExp(`(?<=[@./])${escape(named.replace(/^@/, ""))}(?![\\w-]|\\.\\w)`, "iu")
    return (text) => test.test(text)
  })()
  if (compiled.size > 500) compiled.clear()
  compiled.set(key, made)
  return made
}

/** The name of the first exclusion all of whose terms are in `text`. */
export const excludedBy = (
  text: string,
  exclusions: ReadonlyArray<Exclusion>,
): string | undefined =>
  exclusions.find((one) => one.terms.length > 0 && one.terms.every((term) => termTest(term)(text)))
    ?.name
