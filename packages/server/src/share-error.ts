import { shareErrors, shareErrorText } from "@throne/protocol"

// Provider responses and exception messages can contain credentials. Log only
// the failure category and the location in our code, never the request or stack.
export function failure(error: unknown) {
  const text = error instanceof Error ? shareErrorText(error.message) : shareErrors.unknown
  if (text === shareErrors.unknown) {
    const location =
      error instanceof Error
        ? error.stack?.match(
            /\b(?:api-shares|shares|share-(?:publish|setup|edge)|cf-accounts)\.ts:\d+:\d+/,
          )?.[0]
        : undefined
    const kind =
      error instanceof TypeError
        ? "TypeError"
        : error instanceof SyntaxError
          ? "SyntaxError"
          : "Error"
    console.warn("Sharing request failed", kind, location ?? "unknown location")
  }
  return text
}
