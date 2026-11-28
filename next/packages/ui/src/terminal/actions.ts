// Ending a terminal, from wherever the person asks: Now's buttons, or a
// terminal's menu in Now or in the strip.

import { type Answer, request } from "../api.ts"

export type Closed =
  | { readonly ok: true; readonly kept: string | null }
  | { readonly ok: false; readonly reason: string }

/**
 * Ends a terminal lasso started. A worktree that still holds work is left
 * where it is, and `kept` says why.
 */
export const closeTerminal = async (terminal: string): Promise<Closed> => {
  const answer = await request("POST", "/api/terminals/close", { terminal })
  if (!answer.ok) return answer
  const checkout = (answer.body as { readonly checkout?: unknown }).checkout as
    | { readonly removed?: unknown; readonly reason?: unknown }
    | undefined
  return {
    ok: true,
    kept:
      checkout && checkout.removed === false
        ? typeof checkout.reason === "string" && checkout.reason !== ""
          ? checkout.reason
          : "it could not be removed"
        : null,
  }
}

/** The line a close that left its worktree behind is worth. */
export const keptNotice = (kept: string): string => `Worktree kept: ${kept}`

/** Ends an agent's terminal and keeps what brings it back. */
export const parkTerminal = (terminal: string): Promise<Answer> =>
  request("POST", "/api/terminals/park", { terminal })
