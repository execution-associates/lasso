// What is taken out of a log entry before it is stored (log.ts): the secrets
// throne knows, card numbers, and one-time codes and sign-in links. And whether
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

// JSON inside a text writes a line break as `\n`, which leaves an `n` in front of
// the next word: it is made a real one while the text is looked through, and
// put back after. `\u0002` marks where. Some writers escape `<`, `>`, `&` and `'` too.
// From where a run of them starts, and a short one: a long run costs no more than its length.
const escapedBreak = /(?<!\\)\\{1,8}[nrt]/g
const marked = "\n\u0002"
const plainEscapes = (text: string): string =>
  text.replace(/\\u00(3c|3e|26|27)/gi, (_found, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  )
function withBreaks(text: string, clean: (text: string) => string): string {
  const breaks = text.match(escapedBreak)
  if (!breaks) return clean(text)
  let at = 0
  return clean(text.replaceAll("\u0002", "").replace(escapedBreak, marked)).replaceAll(
    marked,
    () => breaks[at++] ?? " ",
  )
}

// A code is only looked for beside words that say one is there: a number alone
// is a number. Every pattern here is linear in the text: what comes in from
// outside is run through them, and must not be able to hold the process up.
// A word ends at an underscore, as in `verification_code`.
const word = (words: string) => String.raw`(?<![a-z\d])(?:${words})(?![a-z\d])`
const codeWords = new RegExp(
  [
    `${word("verification|log[-_ ]?in|sign[-_ ]?in|security|one[-_ ]time|2fa|two[-_ ]factor|authentication|magic")}[^\\n]{0,24}${word("code|pin|link")}`,
    `${word("verify|confirmation|confirm|access")}[^\\n]{0,24}${word("code|pin")}`,
    `${word("code")}[^\\n]{0,24}${word("log[-_ ]?in|sign[-_ ]?in|verify|verification")}`,
    word("passcode|otp|mfa"),
    // A field's name: verificationCode, otp_code.
    word("(?:verification|confirmation|access|auth|otp|mfa|login|sign_?in|security)_?code"),
  ].join("|"),
  "gi",
)
const digits = String.raw`(?:\d{4,8}|\d{3}[- ]\d{3}|\d{4}[- ]\d{4}|[A-Z]{1,3}-\d{4,8})(?![\w-]|[.,]\d)`
const space = String.raw`[\s\u0001\u0002]`
// What a mail puts between the words and the code: spaces, line breaks, tags.
const gap = String.raw`(?:${space}|<[^<>\n]{0,40}>){0,8}`
// Never a postal or an error code.
const codeWord = String.raw`(?<!\b(?:zip|postal|area|error|status|response|http|exit|promo|discount|coupon|source|country|tax|naics|sic|cpt|sort|product|item|dress|qr|bar)[ -]?)\b(?:code|pin)\b`
const codeThen = [
  // "Your Uber code: 4829", "Use code 482913", also on a line of its own below.
  String.raw`(\b(?:your|this|use|enter|type)\b[^\n\d]{0,40}${codeWord}(?: is)?:?${gap})${digits}`,
  // "Your code to finish signing up is 482913"
  String.raw`(\byour\b[^\n\d]{0,20}${codeWord}[^\n\d]{0,40}(?: is|:)${gap})${digits}`,
  // "Code: 482913", "The code is 482913"
  String.raw`(${codeWord}(?: is:?|:)${gap})${digits}`,
].map((one) => new RegExp(one, "gi"))
const thenCode = new RegExp(
  String.raw`(?<![\w-])${digits}( is (?:your|the) [^\n]{0,40}\bcode\b)`,
  "gi",
)
const numeric =
  /(?<![\w$/-])(?<!\b(?:invoice|order|po|ref|room|flight|case|ticket|number|budget)[ ]?#?)(?:\d{4,8}|\d{3}[- ]\d{3}|\d{4}[- ]\d{4})(?![\w/-]|[.,]\d|\s?(?:%|[ap]m\b|usd\b))/gi
const mixed = /(?<![\w/.@-])(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,12}(?![\w/@-])/g
const prefixed = /\b[A-Z]{1,3}-\d{4,8}\b/g
const link = /\bhttps?:\/\/[^\s<>()[\]"']+/g
/** An address that signs someone in, or resets how they do, whatever is around it. */
const signsIn =
  /[?&#](?:token|code|otp|ticket|secret|sig|signature|oobcode|[a-z_]{0,20}_token)=[^&#]{8}|\/(?:magic|verify|verification|confirm|reset|activate|login|sign-?in|password)[a-z_-]{0,20}[/?](?=[^/]{0,2000}[A-Za-z0-9_-]{16})/i
const before = 120
const after = 300

const tokenLike = /[A-Za-z0-9_-]{16}/
const pathOf = (url: string): string => {
  const at = url.indexOf("/", url.indexOf("//") + 2)
  return at === -1 ? "" : url.slice(at)
}
const linkGone = (url: string): string =>
  `[link removed: ${url
    .slice(url.indexOf("//") + 2)
    .split(/[/?#]/)[0]!
    .slice(0, 100)}]`

const maskCodesIn = (text: string): string =>
  text
    .replace(link, (found) => (tokenLike.test(pathOf(found)) ? linkGone(found) : found))
    .replace(prefixed, "[code removed]")
    .replace(numeric, (found) => (/^(?:19|20)\d{2}$/.test(found) ? found : "[code removed]"))
    .replace(mixed, "[code removed]")

function maskCodes(given: string): string {
  const text = codeThen
    .reduce((one, pattern) => one.replace(pattern, "$1[code removed]"), given)
    .replace(thenCode, "[code removed]$1")
    .replace(link, (found) => (signsIn.test(found.slice(0, 4000)) ? linkGone(found) : found))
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
  const whole = plainEscapes(text.replaceAll("\0", ""))
  const safe = maskText(whole, masks)
  const kept = cutAt(safe, textCap)
  const clean = withBreaks(kept, (one) => maskCodes(maskCards(one)))
  return { text: clean, masked: safe !== whole || clean !== kept, cut: kept !== safe }
}

// Between the strings of a structure cleaned as one text. A line of its own, which no string holds.
const between = "\n\u0001\n"

/**
 * A structure as it may be kept: its names, strings and numbers cleaned
 * together, since what says a code is there and the code are often in two
 * fields, or in a field's name and its value.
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
    if (typeof value === "number") return strings.push(String(value)) - 1
    if (Array.isArray(value)) return value.map(gather)
    if (typeof value === "object" && value !== null)
      return Object.entries(value).map(([key, one]) => {
        // Read as words, for what it says of its value; the name itself is kept.
        strings.push(
          text(key)
            .replace(/([a-z])([A-Z])/g, "$1 $2")
            .replaceAll("_", " "),
        )
        return [maskText(text(key), masks), gather(one)]
      })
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
    if (typeof value === "number") {
      const part = parts[made as number]
      return part === String(value) ? value : part
    }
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

/** The name of the first exclusion all of whose terms are in `text`, JSON's escapes read as what they are. */
export function excludedBy(text: string, exclusions: ReadonlyArray<Exclusion>): string | undefined {
  if (exclusions.length === 0) return undefined
  const read = text
    // Some writers spell every letter past ASCII, and slashes, as escapes.
    .replace(/(?<!\\)\\{1,8}u([\da-f]{4})/gi, (_found, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    )
    .replace(/(?<!\\)\\{1,8}\//g, "/")
    .replace(escapedBreak, "\n")
    .replace(/(?<!\\)\\{1,8}"/g, '"')
  const texts = read === text ? [text] : [text, read]
  return exclusions.find(
    (one) =>
      one.terms.length > 0 && one.terms.every((term) => texts.some((one) => termTest(term)(one))),
  )?.name
}
