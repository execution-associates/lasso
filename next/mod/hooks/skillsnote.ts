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
 * gateway's, or the main loop's turn is on a gateway model now (a Claude session
 * that fell back). `mainModel` is "" until the turn's first request.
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
 * A request body whose system prompt ends with the note. The engine composes a
 * step's prompt once, for the model it was about to ask; when the step is asked
 * again of a gateway model, the request itself is where the note can still go.
 * A body that has it, or that does not parse, is returned as it came.
 */
export function bodyWithNote(body: string): string {
  if (body.includes(SKILLS_NOTE)) return body
  try {
    const j = JSON.parse(body)
    if (Array.isArray(j.system)) j.system = [...j.system, { type: "text", text: SKILLS_NOTE }]
    else if (typeof j.system === "string") j.system = `${j.system}\n\n${SKILLS_NOTE}`
    else if (j.system === undefined) j.system = SKILLS_NOTE
    else return body
    return JSON.stringify(j)
  } catch {
    return body
  }
}
