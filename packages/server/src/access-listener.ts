// The Access listener: the loopback port a Cloudflare Tunnel points at, where
// every request needs a verified Access assertion (main.ts). Its port is a
// setting in throne's database (THRONE_ACCESS_PORT, Settings › Server › Advanced), so it opens,
// moves and closes while throne runs. THRONE_LISTEN_ACCESS in the process's
// environment, where it is set, wins over the setting. A throne beside
// production (a dev server) opens it only from its own environment, never
// from the shared database, so it never takes production's port.
//
// It is open only while Access is set up (a team and an audience): without
// them there is nothing to check an assertion against.

export interface Opened {
  readonly stop: (closeActiveConnections?: boolean) => void
}

export interface AccessListenerWant {
  /** The address to listen on, or undefined for none. */
  readonly at: { readonly hostname: string; readonly port: number } | undefined
  /** Where the address came from. */
  readonly from: "environment" | "settings" | null
  /** Whether Access is set up: a team and an audience. */
  readonly configured: boolean
}

export interface AccessListenerStatus {
  readonly address: string | null
  readonly listening: boolean
  readonly from: "environment" | "settings" | null
  /** Why it is not listening when it should be, else null. */
  readonly problem: string | null
}

export class AccessListener {
  private opened: { readonly key: string; readonly server: Opened } | undefined
  private current: AccessListenerStatus = {
    address: null,
    listening: false,
    from: null,
    problem: null,
  }

  constructor(
    private readonly open: (hostname: string, port: number) => Opened,
    private readonly log: (line: string) => void = () => {},
  ) {}

  /** Opens, moves or closes the listener to match what is wanted; answers the status. */
  reconcile(want: AccessListenerWant): AccessListenerStatus {
    const key = want.at ? `${want.at.hostname}:${want.at.port}` : null
    const ready = key !== null && want.configured
    if (this.opened && this.opened.key !== (ready ? key : null)) {
      this.opened.server.stop(true)
      this.log(`throne stopped listening for Cloudflare Access on ${this.opened.key}`)
      this.opened = undefined
    }
    let problem: string | null = null
    if (ready && !this.opened && want.at) {
      try {
        const server = this.open(want.at.hostname, want.at.port)
        this.opened = { key, server }
        this.log(`throne listening for Cloudflare Access on http://${key}`)
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        problem = /in use|EADDRINUSE/i.test(why)
          ? `Port ${want.at.port} is in use by another program.`
          : `Could not listen on ${key}: ${why}`
        this.log(`throne could not listen for Cloudflare Access on ${key}: ${why}`)
      }
    }
    if (key !== null && !want.configured) {
      problem = "Waiting for the Access team and an application audience."
    }
    this.current = { address: key, listening: this.opened !== undefined, from: want.from, problem }
    return this.current
  }

  status(): AccessListenerStatus {
    return this.current
  }

  /** Stops the listener now, as throne shuts down. */
  close(): void {
    if (!this.opened) return
    this.opened.server.stop(true)
    this.opened = undefined
    this.current = { ...this.current, listening: false }
  }
}

/** A loopback address ("127.0.0.1:8096", "localhost:8096" or "8096"); anything else is refused. */
export const loopback = (address: string): { hostname: string; port: number } => {
  const [hostname, portText] = address.includes(":") ? address.split(":") : ["127.0.0.1", address]
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`throne listens on loopback only, not ${hostname}`)
  }
  return { hostname: "127.0.0.1", port: Number(portText) }
}

/** What the environment and the settings ask for. */
export function accessListenerWant(
  env: Record<string, string | undefined>,
  configured: boolean,
  /** False for a throne beside production: only its own environment opens one. */
  fromSettings: boolean,
): AccessListenerWant {
  const listen = env.THRONE_LISTEN_ACCESS?.trim()
  if (listen) return { at: loopback(listen), from: "environment", configured }
  const port = env.THRONE_ACCESS_PORT?.trim()
  if (fromSettings && port) {
    return { at: { hostname: "127.0.0.1", port: Number(port) }, from: "settings", configured }
  }
  return { at: undefined, from: null, configured }
}
