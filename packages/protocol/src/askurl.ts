// An ask's option may carry a link: pressing that option opens the link (a
// text to send, a number to call, a mail to write, a page) and answers the ask
// with it. One rule, read by the server when an ask is filed and by the UI
// before it draws a link, so nothing else ever reaches an href.

/** The schemes an option's link may use. wa.me links are https. */
export const askUrlSchemes: ReadonlyArray<string> = ["sms:", "tel:", "mailto:", "https:"]

/** The longest link an option takes: a text's body can be long. */
export const askUrlMax = 4096

/**
 * The link as throne keeps it, or the reason it is refused. Spaces are
 * percent-encoded; control characters, other schemes (javascript:, data:,
 * http:, …) and an https link without a host are refused.
 */
export const askUrlOf = (
  raw: string,
):
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: string } => {
  const url = raw.trim().replace(/ /g, "%20")
  if (url === "") return { ok: false, reason: "the link is empty" }
  if (url.length > askUrlMax)
    return { ok: false, reason: `a link is at most ${askUrlMax} characters` }
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(url))
    return { ok: false, reason: "a link has no control characters" }
  const scheme = askUrlSchemes.find((one) => url.toLowerCase().startsWith(one))
  if (scheme === undefined) {
    return { ok: false, reason: `a link starts with ${askUrlSchemes.join(", ")}` }
  }
  if (scheme === "https:") {
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== "https:" || parsed.hostname === "") {
        return { ok: false, reason: "an https link names a host" }
      }
    } catch {
      return { ok: false, reason: "that https link does not parse" }
    }
  }
  if (url.length === scheme.length)
    return { ok: false, reason: "the link has nothing after its scheme" }
  return { ok: true, url }
}

/** The link if it may be drawn, else undefined: the UI's own check. */
export const safeAskUrl = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined
  const got = askUrlOf(raw)
  return got.ok ? got.url : undefined
}
