export function tooDeep(raw: string) {
  let depth = 0,
    quoted = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quoted && c === "\\") {
      i++
      continue
    }
    if (c === '"') quoted = !quoted
    if (!quoted) {
      if (c === "{" || c === "[") {
        if (++depth > 48) return true
      } else if (c === "}" || c === "]") depth--
    }
  }
  return false
}
