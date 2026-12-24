import type { ErrorBody } from "@throne/chat-protocol"

/** A refusal with a status and a stable code. Messages never echo the request. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }

  body(): ErrorBody {
    return { error: { code: this.code, message: this.message } }
  }
}

/**
 * The one answer for an id that is unknown, someone else's, or of a bot the
 * caller no longer holds. Every such miss is built here, so they cannot differ.
 */
export const notFound = () => new ApiError(404, "not_found", "Not found.")

export const unauthorized = () => new ApiError(401, "unauthorized", "Unauthorized.")

export const invalid = (message = "Invalid request.") =>
  new ApiError(400, "invalid_request", message)
