// One request to throne's own API, answered either way: the JSON it sent, or
// why not, in words fit for a line on screen.

export type Answer =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reason: string; readonly status: number }

export const request = async (
  method: string,
  path: string,
  body?: unknown,
  /** Let the request finish when the page goes (a link opened another app). */
  keepalive = false,
): Promise<Answer> => {
  try {
    const response = await fetch(path, {
      method,
      ...(keepalive ? { keepalive: true } : {}),
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    })
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
    return response.ok
      ? { ok: true, body: answer }
      : { ok: false, reason: reasonOf(answer, response.status), status: response.status }
  } catch {
    return { ok: false, reason: "throne did not answer", status: 0 }
  }
}

/**
 * Why a request was refused, in the server's own words. Throne says
 * `{error: "…"}`; chat and gate, behind their doors, say
 * `{error: {code, message}}`.
 */
export const reasonOf = (answer: unknown, status: number): string => {
  const error = (answer as { readonly error?: unknown } | null)?.error
  if (typeof error === "string" && error !== "") return error
  const message = (error as { readonly message?: unknown } | null)?.message
  return typeof message === "string" && message !== "" ? message : `HTTP ${status}`
}

/** Whether a refusal means the door is not there at all: the service is not configured. */
export const absent = (answer: Answer): boolean => !answer.ok && answer.status === 404
