import { createHash, randomBytes } from "node:crypto"

/** An opaque id: a prefix and 96 random bits. */
export const newId = (prefix: string): string =>
  `${prefix}_${randomBytes(12).toString("base64url")}`

/** A credential: a prefix and 32 random bytes. Shown once, stored as its hash. */
export const newToken = (prefix: "pd" | "pb" | "prt" | "pwh" | "pa"): string =>
  `${prefix}_${randomBytes(32).toString("base64url")}`

/** What is stored and looked up in place of a token. */
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex")

const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu

/** One line a person reads: no control or invisible characters. */
export const oneLine = (value: string): string => value.replace(INVISIBLE, " ").trim()

/** Text a person reads that may span lines: no control or invisible characters but newline and tab. */
export const cleanText = (value: string): string =>
  value
    .replace(/[^\S\n\t]/g, " ")
    .replace(/(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu, "")
    .trim()

/**
 * A value that becomes an attribute on the bot's `<channel>` tag: nothing that
 * could close the tag or start another attribute, one line.
 */
export const cleanAttr = (value: string): string =>
  value
    .replace(/[<>"\\`]/g, "")
    .replace(INVISIBLE, " ")
    .trim()
    .slice(0, 300)

/** A person's words: text that reads as a channel tag is visibly changed. */
export const neutralizeBody = (text: string): string =>
  text.replace(/<(\s*\/?\s*channel)/gi, "\u2039$1")
