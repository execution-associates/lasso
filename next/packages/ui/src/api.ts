// One request to lasso's own API, answered either way: the JSON it sent, or
// why not, in words fit for a line on screen.

export type Answer =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reason: string }

export const request = async (method: string, path: string, body?: unknown): Promise<Answer> => {
  try {
    const response = await fetch(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    })
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
    return response.ok
      ? { ok: true, body: answer }
      : {
          ok: false,
          reason: typeof answer.error === "string" ? answer.error : `HTTP ${response.status}`,
        }
  } catch {
    return { ok: false, reason: "lasso did not answer" }
  }
}
