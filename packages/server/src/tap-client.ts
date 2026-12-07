// lasso's side of the tap (tap-proxy.ts): whether it is up, for an agent's
// launch, and a session's live events, for its Chat. Read on the tap's socket
// in lasso's state folder.
import type { LiveRead } from "./tap.ts"
import { type TapStatus, tapSocket } from "./tap-proxy.ts"

export interface TapReader {
  /** Where agents reach the tap and the authority they trust, or undefined while it is down. */
  status(): Promise<TapStatus | undefined>
  /** A session's live events after `after`. */
  read(session: string, after: number): Promise<LiveRead>
}

export class TapClient implements TapReader {
  constructor(private readonly socket: string = tapSocket()) {}

  private async get<T>(path: string): Promise<T | undefined> {
    try {
      const response = await fetch(`http://tap${path}`, {
        unix: this.socket,
        signal: AbortSignal.timeout(1000),
      } as RequestInit)
      return response.ok ? ((await response.json()) as T) : undefined
    } catch {
      return undefined
    }
  }

  async status(): Promise<TapStatus | undefined> {
    const status = await this.get<TapStatus>("/healthz")
    return status && typeof status.proxy === "string" && typeof status.ca === "string"
      ? status
      : undefined
  }

  async read(session: string, after: number): Promise<LiveRead> {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(session)) return { events: [], next: 0 }
    return (await this.get<LiveRead>(`/live/${session}?after=${after}`)) ?? { events: [], next: 0 }
  }
}
