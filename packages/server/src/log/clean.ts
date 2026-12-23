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
// A secret across the cut is still whole when it is looked for.
const margin = 8 * 1024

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

// A code is only looked for beside words that say one is there: a number alone is a number.
const codeWords =
  /\b(?:verification|verify|log-?in|sign[- ]?in|security|one[- ]time|2fa|two[- ]factor|passcode|otp|authentication|magic)\b[^\n]{0,24}\b(?:code|pin|link)\b|\bcode\b[^\n]{0,24}\b(?:log-?in|sign[- ]?in|verif)|\b(?:passcode|otp)\b/gi
const numeric =
  /(?<![\w$/-])(?:\d{4,8}|\d{3}[- ]\d{3}|\d{4}[- ]\d{4})(?![\w/-]|[.,]\d|\s?(?:%|[ap]m\b|usd\b))/gi
const mixed = /(?<![\w/.@-])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,12}(?![\w/@-])/g
const prefixed = /\b[A-Z]{1,3}-\d{4,8}\b/g
const tokenUrl = /https?:\/\/([^/\s?#"]+)[^\s)>\]"]*?[A-Za-z0-9_-]{16,}[^\s)>\]"]*/g
const before = 200
const after = 600

const maskCodesIn = (text: string): string =>
  text
    .replace(tokenUrl, (_found, host: string) => `[link removed: ${host}]`)
    .replace(prefixed, "[code removed]")
    .replace(numeric, (found) => (/^(?:19|20)\d{2}$/.test(found) ? found : "[code removed]"))
    .replace(mixed, "[code removed]")

function maskCodes(text: string): string {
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
    let to = Math.min(text.length, end)
    while (to < text.length && /\S/.test(text[to]!)) to++
    out += text.slice(at, from) + maskCodesIn(text.slice(from, to))
    at = to
  }
  return out + text.slice(at)
}

/** `text` as it may be kept, whether anything was taken out of it, and whether it was cut. */
export function cleanText(
  text: string,
  masks: ReadonlyArray<Mask>,
): { text: string; masked: boolean; cut: boolean } {
  // Postgres keeps no NUL in text.
  const whole = text.replaceAll("\0", "").slice(0, textCap + margin)
  const clean = maskCodes(maskCards(maskText(whole, masks)))
  return {
    text: clean.slice(0, textCap),
    masked: clean !== whole,
    cut: clean.length > textCap || text.length > textCap + margin,
  }
}

// ---- exclusions ------------------------------------------------------------------

export type TermKind = "word" | "address" | "pattern"
export interface Term {
  /** A word or phrase; an email address or a domain; a regular expression. */
  readonly kind: TermKind
  readonly value: string
}
/** Something the person keeps out of the log: every term must match. */
export interface Exclusion {
  readonly name: string
  readonly terms: ReadonlyArray<Term>
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const compiled = new Map<string, RegExp>()

/** The term's test. Throws on a pattern that is not one. */
export function termTest({ kind, value }: Term): RegExp {
  const key = `${kind}:${value}`
  const held = compiled.get(key)
  if (held) return held
  const made =
    kind === "pattern"
      ? new RegExp(value, "iu")
      : kind === "word"
        ? new RegExp(
            `(?<![\\p{L}\\p{N}_])${escape(value.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}_])`,
            "iu",
          )
        : value.includes("@") && !value.startsWith("@")
          ? new RegExp(`(?<![\\w.+-])${escape(value.trim())}(?![\\w-]|\\.\\w)`, "iu")
          : // A domain and those below it, in an address or a link.
            new RegExp(`(?<=[@./])${escape(value.trim().replace(/^@/, ""))}(?![\\w-]|\\.\\w)`, "iu")
  if (compiled.size > 500) compiled.clear()
  compiled.set(key, made)
  return made
}

// Past this a pattern is not run: the head of a very long text decides.
const matchCap = 1024 * 1024

/** The name of the first exclusion all of whose terms are in `text`. */
export function excludedBy(text: string, exclusions: ReadonlyArray<Exclusion>): string | undefined {
  if (exclusions.length === 0) return undefined
  const head = text.slice(0, matchCap)
  return exclusions.find(
    (one) => one.terms.length > 0 && one.terms.every((term) => termTest(term).test(head)),
  )?.name
}
