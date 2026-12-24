// Throne's former name, lasso, where a session still meets it: the person's
// connector and its tools, variables set by hand, and an ask's typed line.

/** The connector under its former name, as Claude Code and a cloud session list it. */
export const FORMER_CONNECTORS = ["claude.ai lasso", "lasso"]

/** Either name, in a pattern. */
export const NAMES = "(?:throne|lasso)"

/** `[throne inbox]`, as throne types it, under either name. */
export const INBOX_MARK = new RegExp(`\\[${NAMES} inbox\\]`)

/** A variable's name before. */
export const formerVariable = (name: string): string => name.replace(/^THRONE_/, "LASSO_")
