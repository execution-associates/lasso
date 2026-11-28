// Skills before the first reply, for models that are not Anthropic's. Such a model
// has been seen answering a channel message with its reply tool before loading the
// skill that governed the reply; a sent reply cannot be corrected. The note asks
// for a skill only when its description covers the task, so a reply that needs
// none costs nothing. Pure (no `$`).

export const SKILLS_NOTE_ID = "lasso:skills-first"

export const SKILLS_NOTE =
  "Before you reply to anyone, send a message with any tool, or start a task, look at the skills available to you and load every one whose description covers what you are about to do, then follow it. When none covers it, go ahead without one. Do this before your first reply: a reply that has been sent cannot be taken back."

/**
 * Whether a system prompt being composed gets the note: the model it is for is the
 * gateway's, or the main loop's turn is on a gateway model now. `mainModel` is ""
 * until the turn's first request.
 */
export function noteApplies(
  composeModel: string,
  mainModel: string,
  isRouted: (id: string) => boolean,
): boolean {
  return isRouted(composeModel) || (mainModel !== "" && isRouted(mainModel))
}

type Section = { id: string; text: string; scope: "shared" | "session" }

/** The sections with the note last, once; without it when it does not apply. */
export function withNote<S extends Section>(
  sections: readonly S[],
  applies: boolean,
): (S | Section)[] {
  const rest = sections.filter((s) => s.id !== SKILLS_NOTE_ID)
  return applies ? [...rest, { id: SKILLS_NOTE_ID, text: SKILLS_NOTE, scope: "session" }] : rest
}

/**
 * A gateway model may answer a conversation's first message before loading the
 * skill that covers it, and a sent reply cannot be taken back. Once a skill is
 * loaded it follows skills on every later reply, so the first reply of a
 * conversation is the one checked: refused once, unless a skill was loaded first.
 */
export const REPLY_CHECK =
  "Not sent. Before the first reply of this conversation, look at your available skills and load every one whose description covers this message, then follow it. If none covers it, call reply again with the same text."

export type ReplyCheck = { skillLoaded: boolean; checked: boolean }

export const freshReplyCheck = (): ReplyCheck => ({ skillLoaded: false, checked: false })

/** What one main-loop tool call means for the check: the refusal text, or null to let it run. */
export function checkReply(state: ReplyCheck, tool: string, onGateway: boolean): string | null {
  if (tool === "Skill") {
    state.skillLoaded = true
    return null
  }
  if (!/^mcp__lasso-chat__reply$/.test(tool) || !onGateway) return null
  if (state.skillLoaded || state.checked) return null
  state.checked = true
  return REPLY_CHECK
}
