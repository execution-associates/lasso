// A clicked link — a program's OSC 8 hyperlink or a plain URL found in the
// buffer. xterm's own handler asks first with confirm(), and a browser told to
// stop showing a page's dialogs answers that "no" from then on, so every link
// goes dead. Throne opens the link itself, and only one a browser tab can
// safely show.

/** The address to open for a clicked link, or null for one that is not a web or mail link. */
export const openableLink = (uri: string): string | null => {
  try {
    const url = new URL(uri)
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
      ? url.href
      : null
  } catch {
    return null
  }
}

/** Opens a clicked link in a new tab that cannot reach back into throne. */
export const openLink = (uri: string): void => {
  const href = openableLink(uri)
  if (href !== null) window.open(href, "_blank", "noopener,noreferrer")
}
