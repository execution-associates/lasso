// A link a program prints as a hyperlink (OSC 8), clicked. xterm's own handler
// asks first with confirm(), and a browser told to stop showing a page's
// dialogs answers that "no" from then on, so every link goes dead. Lasso opens
// the link itself, and only one a browser tab can safely show.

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

/** Opens a clicked link in a new tab that cannot reach back into lasso. */
export const openLink = (uri: string): void => {
  const href = openableLink(uri)
  if (href !== null) window.open(href, "_blank", "noopener,noreferrer")
}
