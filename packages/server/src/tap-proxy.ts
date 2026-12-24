// `throne tap`: the proxy a Claude Code agent throne starts sends its traffic
// through (HTTPS_PROXY), so its Chat can stream (tap.ts). It is its own
// process under its own unit (deploy/host/throne-tap.service.in), so a throne
// restart or deploy never cuts an agent's reply or its network.
//
// Claude Code's base URL stays Anthropic's: under any other its feature
// flags, and with them Remote Control, are off. Instead:
//
// - CONNECT to api.anthropic.com:443 is decrypted, with a certificate from
//   throne's own authority, which may sign for api.anthropic.com and nothing
//   else (an X.509 name constraint). Only agents throne starts trust it
//   (NODE_EXTRA_CA_CERTS); its key never leaves this folder.
// - CONNECT to a host the person allow-listed for a network secret (Settings
//   › Server, network-secrets.ts) is decrypted too, with a certificate from
//   that host's own authority, which may sign for that one name. Its requests
//   go on to the host with the rule's header set to the credential throne
//   handed the tap (tap-inject.ts). Agents and bots trust these authorities
//   through one file, trust.pem, which holds api.anthropic.com's and every
//   allow-listed host's.
// - CONNECT anywhere else is a tunnel: bytes both ways, never read.
// - A plain http:// request (absolute-form) is passed on as it came.
//
// It listens on loopback only. throne reads it on a socket in its state folder
// (tap.sock): whether it is up, and each session's live events; and hands it
// the network secrets' rules there, credentials included, kept in memory only.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import type { Socket } from "bun"
import { stateDir } from "./store.ts"
import { Tap } from "./tap.ts"
import { anthropicHost, forwardInjected, rulesByHost, type TapRule } from "./tap-inject.ts"

/** The proxy's loopback port: `THRONE_TAP_PORT`, else this. */
export const defaultTapPort = 8380

export const tapDir = () => join(stateDir(), "tap")
/** The socket throne reads the tap on. */
export const tapSocket = () => join(tapDir(), "tap.sock")

/**
 * What the tap says of itself: where agents reach it, the authorities they
 * trust (`ca`, for NODE_EXTRA_CA_CERTS), and, while any host is allow-listed,
 * the system's authorities with throne's (`bundle`, for clients that take one
 * file in place of the system's). `hosts` are the allow-listed hosts it
 * decrypts, and `generation` names the rules throne last handed it.
 */
export interface TapStatus {
  readonly proxy: string
  readonly ca: string
  readonly bundle?: string
  readonly hosts?: ReadonlyArray<string>
  readonly generation?: string | null
}

const anthropic = anthropicHost
/** A leaf certificate is made again this long before it runs out. */
const renewMs = 30 * 24 * 3600_000

const openssl = (args: ReadonlyArray<string>) => {
  const run = Bun.spawnSync(["openssl", ...args], { stdout: "pipe", stderr: "pipe" })
  if (run.exitCode !== 0) {
    throw new Error(`openssl ${args[0]}: ${run.stderr.toString().trim().split("\n").at(-1)}`)
  }
  return run.stdout.toString()
}

/**
 * An authority and `host`'s certificate from it, made on the first start and
 * the leaf again before it runs out. The authority may sign for that host
 * only, and is no use for any other name: api.anthropic.com's (in the tap's
 * own folder) as it always was; an allow-listed host's (in hosts/<host>) also
 * refuses the names under it, so it is exactly that host.
 */
export function ensureCertificates(
  dir: string,
  host: string = anthropic,
): { ca: string; cert: string; key: string } {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const path = (name: string) => join(dir, name)
  const config = path("openssl.cnf")
  writeFileSync(
    config,
    [
      "[req]",
      "distinguished_name=dn",
      "prompt=no",
      "[dn]",
      host === anthropic ? "CN=throne tap" : `CN=throne tap for ${host}`,
      "[ca]",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "keyUsage=critical,keyCertSign,cRLSign",
      host === anthropic
        ? `nameConstraints=critical,permitted;DNS:${anthropic}`
        : `nameConstraints=critical,permitted;DNS:${host},excluded;DNS:.${host}`,
      "subjectKeyIdentifier=hash",
      "[leaf]",
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=DNS:${host}`,
      "",
    ].join("\n"),
  )
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
  if (!existsSync(path("ca.crt")) || !existsSync(path("ca.key"))) {
    rmSync(path("leaf.crt"), { force: true })
    openssl(
      ["req", "-x509", ...ec, "-keyout", path("ca.key"), "-out", path("ca.crt")].concat([
        "-days",
        "3650",
        "-config",
        config,
        "-extensions",
        "ca",
      ]),
    )
  }
  const leafFresh = () => {
    if (!existsSync(path("leaf.crt")) || !existsSync(path("leaf.key"))) return false
    const end = openssl(["x509", "-in", path("leaf.crt"), "-noout", "-enddate"]).split("=")[1]
    return Date.parse(end ?? "") - Date.now() > renewMs
  }
  if (!leafFresh()) {
    openssl(
      ["req", ...ec, "-keyout", path("leaf.key"), "-out", path("leaf.csr")].concat([
        "-subj",
        `/CN=${host}`,
      ]),
    )
    openssl([
      "x509",
      "-req",
      "-in",
      path("leaf.csr"),
      "-CA",
      path("ca.crt"),
      "-CAkey",
      path("ca.key"),
      "-CAcreateserial",
      "-out",
      path("leaf.crt"),
      "-days",
      "365",
      "-extfile",
      config,
      "-extensions",
      "leaf",
    ])
    rmSync(path("leaf.csr"), { force: true })
  }
  for (const key of ["ca.key", "leaf.key"]) chmodSync(path(key), 0o600)
  return { ca: path("ca.crt"), cert: path("leaf.crt"), key: path("leaf.key") }
}

/** Where an allow-listed host's authority is kept. */
export const hostDir = (dir: string, host: string) => join(dir, "hosts", host)

/** The hosts whose authorities are kept in the tap's folder. */
export function keptHosts(dir: string): ReadonlyArray<string> {
  try {
    return readdirSync(join(dir, "hosts")).filter((host) =>
      existsSync(join(hostDir(dir, host), "ca.crt")),
    )
  } catch {
    return []
  }
}

/** The system's own authorities, where this system keeps them in one file. */
const systemBundles = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/ca-bundle.pem",
  "/etc/ssl/cert.pem",
]

/** Writes a file whole, so a client starting meanwhile reads the old one or the new one. */
const replace = (path: string, text: string) => {
  writeFileSync(`${path}.new`, text, { mode: 0o644 })
  renameSync(`${path}.new`, path)
}

/**
 * The files agents and bots are told to trust: trust.pem, throne's
 * authorities (api.anthropic.com's and each allow-listed host's), and, while
 * a host is allow-listed, system-trust.pem, the system's authorities then
 * throne's, for clients (curl, Python, Go) whose setting replaces the system's.
 * That file is never taken away: it is offered to new sessions only while a
 * host is listed, but rewritten from then on, since running ones still read it.
 */
export function writeTrust(
  dir: string,
  hosts: ReadonlyArray<string>,
  system: ReadonlyArray<string> = systemBundles,
): { ca: string; bundle?: string } {
  const pem = (path: string) => {
    const text = readFileSync(path, "utf8")
    return text.endsWith("\n") ? text : `${text}\n`
  }
  const ours =
    pem(join(dir, "ca.crt")) +
    [...hosts]
      .sort()
      .map((host) => pem(join(hostDir(dir, host), "ca.crt")))
      .join("")
  const ca = join(dir, "trust.pem")
  replace(ca, ours)
  const bundle = join(dir, "system-trust.pem")
  const found = system.find((path) => existsSync(path))
  // Once made it stays, kept up to date: sessions started while a host was
  // listed name it in SSL_CERT_FILE and the rest, and need it for every host.
  if (found !== undefined && (hosts.length > 0 || existsSync(bundle))) {
    replace(bundle, pem(found) + ours)
  }
  return hosts.length > 0 && existsSync(bundle) ? { ca, bundle } : { ca }
}

/** One side of a piped pair: what it could not take yet waits for its drain. */
class Side {
  private readonly queue: Array<Uint8Array> = []
  private ended = false
  constructor(private readonly socket: Socket<unknown>) {}

  write(data: Uint8Array) {
    if (this.ended) return
    if (this.queue.length > 0) {
      this.queue.push(new Uint8Array(data))
      return
    }
    const wrote = this.socket.write(data)
    if (wrote < data.length) this.queue.push(new Uint8Array(data.subarray(Math.max(0, wrote))))
  }

  drain() {
    while (this.queue.length > 0 && !this.ended) {
      const next = this.queue[0]!
      const wrote = this.socket.write(next)
      if (wrote < next.length) {
        this.queue[0] = next.subarray(Math.max(0, wrote))
        return
      }
      this.queue.shift()
    }
  }

  end() {
    if (this.ended) return
    this.ended = true
    this.socket.end()
  }
}

interface Client {
  head: Uint8Array
  /** What arrived before the far side was open. */
  early: Array<Uint8Array>
  self?: Side
  peer?: Side
  state: "head" | "opening" | "piped" | "closed"
}

const concat = (a: Uint8Array, b: Uint8Array) => {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

const headEnd = (bytes: Uint8Array) => {
  for (let at = 3; at < bytes.length; at++) {
    if (bytes[at - 3] === 13 && bytes[at - 2] === 10 && bytes[at - 1] === 13 && bytes[at] === 10)
      return at + 1
  }
  return -1
}

/** How the first request on a connection says where it goes. */
export function routeOf(
  head: string,
):
  | { kind: "connect"; host: string; port: number }
  | { kind: "http"; host: string; port: number; head: string }
  | undefined {
  const line = head.slice(0, head.indexOf("\r\n"))
  const connect = /^CONNECT \[?([^\]\s]+?)\]?:(\d{1,5}) HTTP\/1\.[01]$/.exec(line)
  if (connect) return { kind: "connect", host: connect[1]!, port: Number(connect[2]) }
  const plain =
    /^([A-Z]+) http:\/\/([^/\s:]+|\[[^\]\s]+\])(?::(\d{1,5}))?(\/\S*)? (HTTP\/1\.[01])$/.exec(line)
  if (!plain) return undefined
  const host = plain[2]!.replace(/^\[|\]$/g, "")
  // In origin form, and without the proxy's own header.
  const rest = head
    .slice(line.length)
    .split("\r\n")
    .filter((one) => !/^proxy-(connection|authorization):/i.test(one))
    .join("\r\n")
  return {
    kind: "http",
    host,
    port: Number(plain[3] ?? 80),
    head: `${plain[1]} ${plain[4] ?? "/"} ${plain[5]}${rest}`,
  }
}

/**
 * The allow-listed hosts the tap decrypts: each its own authority and a TLS
 * server on loopback with that host's certificate, whose requests go on with
 * the host's rules (tap-inject.ts). The rules, credentials and all, live
 * here in memory only; throne hands them over again whenever the tap's
 * generation is not its own (a restart, a change in Settings).
 */
export class NetworkHosts {
  private rules: ReadonlyMap<string, ReadonlyArray<TapRule>> = new Map()
  private readonly servers = new Map<string, { server: Bun.Server<undefined>; cert: string }>()
  generation: string | null = null
  trust: { ca: string; bundle?: string }

  constructor(
    private readonly dir: string,
    private readonly system?: ReadonlyArray<string>,
    /** Where a host's requests go; a test points it elsewhere. */
    private readonly origin?: (host: string) => string,
  ) {
    // Until throne hands the rules over, the authorities kept from before are
    // trusted and nothing is decrypted: those hosts are tunnels meanwhile.
    this.trust = writeTrust(dir, keptHosts(dir), system)
  }

  /** The hosts decrypted now. */
  hosts(): ReadonlyArray<string> {
    return [...this.rules.keys()].sort()
  }

  /** The loopback port a CONNECT to `host`:443 is decrypted on, or undefined to tunnel it. */
  portOf(host: string): number | undefined {
    return this.servers.get(host.toLowerCase())?.server.port
  }

  /**
   * Takes throne's rules: a host no rule names any more loses its authority,
   * its key with it. Every host's authority and server is made first; only
   * when all are up do the rules change, so a failure leaves the tap as it was.
   */
  apply(generation: string, given: ReadonlyArray<TapRule>): void {
    const byHost = rulesByHost(given)
    mkdirSync(join(this.dir, "hosts"), { recursive: true, mode: 0o700 })
    const started = new Map<string, { server: Bun.Server<undefined>; cert: string }>()
    try {
      for (const host of byHost.keys()) {
        const certs = ensureCertificates(hostDir(this.dir, host), host)
        const cert = readFileSync(certs.cert, "utf8")
        if (this.servers.get(host)?.cert === cert) continue
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          // An API may stream its answer for as long as it likes.
          idleTimeout: 0,
          tls: { cert, key: readFileSync(certs.key) },
          fetch: (request) =>
            forwardInjected(request, host, this.rules.get(host) ?? [], this.origin?.(host)),
        })
        started.set(host, { server, cert })
      }
    } catch (error) {
      for (const held of started.values()) held.server.stop(true)
      throw error
    }
    for (const [host, held] of this.servers) {
      if (byHost.has(host) && !started.has(host)) continue
      held.server.stop(true)
      this.servers.delete(host)
    }
    for (const [host, held] of started) this.servers.set(host, held)
    for (const host of keptHosts(this.dir)) {
      if (!byHost.has(host)) rmSync(hostDir(this.dir, host), { recursive: true, force: true })
    }
    this.rules = byHost
    this.generation = generation
    this.trust = writeTrust(this.dir, [...byHost.keys()], this.system)
  }

  stop(): void {
    for (const held of this.servers.values()) held.server.stop(true)
    this.servers.clear()
  }
}

/** The rules throne hands the tap, as it hands them, or undefined when they are not that. */
export function rulesOf(body: unknown):
  | {
      generation: string
      rules: Array<TapRule>
      masks: Array<{ name: string; value: string }>
      unmasked: Record<string, Array<string>>
    }
  | undefined {
  if (typeof body !== "object" || body === null) return undefined
  const { generation, rules, masks, unmasked } = body as {
    generation?: unknown
    rules?: unknown
    masks?: unknown
    unmasked?: unknown
  }
  if (typeof generation !== "string" || generation === "" || !Array.isArray(rules)) return undefined
  const keptMasks: Array<{ name: string; value: string }> = []
  for (const one of Array.isArray(masks) ? (masks as Array<Record<string, unknown>>) : []) {
    if (typeof one?.name !== "string" || typeof one.value !== "string") return undefined
    keptMasks.push({ name: one.name, value: one.value })
  }
  const keptUnmasked: Record<string, Array<string>> = {}
  if (typeof unmasked === "object" && unmasked !== null) {
    for (const [session, names] of Object.entries(unmasked)) {
      if (!Array.isArray(names) || !names.every((one) => typeof one === "string")) return undefined
      keptUnmasked[session] = names as Array<string>
    }
  }
  const kept: Array<TapRule> = []
  for (const one of rules as Array<Record<string, unknown>>) {
    if (typeof one !== "object" || one === null) return undefined
    const { host, header, value, error } = one
    if (typeof host !== "string" || typeof header !== "string") return undefined
    if (value !== undefined && typeof value !== "string") return undefined
    if (error !== undefined && typeof error !== "string") return undefined
    kept.push({
      host,
      header,
      ...(typeof value === "string" ? { value } : {}),
      ...(typeof error === "string" ? { error } : {}),
    })
  }
  return { generation, rules: kept, masks: keptMasks, unmasked: keptUnmasked }
}

/** The process `throne tap` runs: until it is stopped. */
export async function runTap(): Promise<void> {
  const dir = tapDir()
  const certs = ensureCertificates(dir)
  const tap = new Tap()
  const port = Number(process.env.THRONE_TAP_PORT ?? defaultTapPort)
  const control = tapSocket()
  rmSync(control, { force: true })

  // api.anthropic.com as a session reaches it, decrypted. A stream may stay
  // open for as long as a session lives (Remote Control's events): no idle limit.
  const inner = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    tls: { cert: readFileSync(certs.cert), key: readFileSync(certs.key) },
    fetch: (request) => tap.serve(request, new URL(request.url).pathname),
  })

  // The hosts allow-listed for network secrets, once throne hands their rules over.
  const network = new NetworkHosts(dir)
  const status = (): TapStatus => ({
    proxy: `http://127.0.0.1:${port}`,
    ca: network.trust.ca,
    ...(network.trust.bundle ? { bundle: network.trust.bundle } : {}),
    hosts: network.hosts(),
    generation: network.generation,
  })
  Bun.serve({
    unix: control,
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname === "/healthz") return Response.json(status())
      // The network secrets' rules, from throne (network-secrets.ts): never logged, never kept on disk.
      if (url.pathname === "/rules" && request.method === "PUT") {
        const given = rulesOf(await request.json().catch(() => undefined))
        if (!given) return new Response("bad rules", { status: 400 })
        try {
          network.apply(given.generation, given.rules)
          tap.setMasks(given.masks, given.unmasked)
        } catch (error) {
          return new Response(error instanceof Error ? error.message : "could not apply", {
            status: 500,
          })
        }
        return Response.json(status())
      }
      const live = /^\/live\/([A-Za-z0-9-]{1,64})$/.exec(url.pathname)
      if (live) {
        const after = Number(url.searchParams.get("after") ?? "0")
        return Response.json(tap.read(live[1]!, Number.isFinite(after) && after >= 0 ? after : 0))
      }
      return new Response("not found", { status: 404 })
    },
  })
  chmodSync(control, 0o600)

  /** `decrypt`: the loopback port of the TLS server that reads it; else a tunnel to host:port. */
  const open = (client: Socket<Client>, host: string, port: number, decrypt?: number) =>
    Bun.connect<{ client: Socket<Client> }>({
      hostname: decrypt === undefined ? host : "127.0.0.1",
      port: decrypt ?? port,
      socket: {
        open: (socket) => {
          socket.data = { client }
        },
        data: (_socket, chunk) => client.data.self?.write(chunk),
        drain: () => client.data.peer?.drain(),
        close: () => client.data.self?.end(),
        error: () => client.data.self?.end(),
      },
    })

  Bun.listen<Client>({
    hostname: "127.0.0.1",
    port,
    socket: {
      open(socket) {
        socket.data = { head: new Uint8Array(0), early: [], state: "head" }
        socket.data.self = new Side(socket as Socket<unknown>)
      },
      async data(socket, chunk) {
        const client = socket.data
        if (client.state === "piped") return client.peer?.write(chunk)
        if (client.state === "opening") return void client.early.push(new Uint8Array(chunk))
        if (client.state === "closed") return
        client.head = concat(client.head, chunk)
        const end = headEnd(client.head)
        if (end < 0) {
          if (client.head.length > 64 * 1024)
            socket.end("HTTP/1.1 431 Request Header Fields Too Large\r\n\r\n")
          return
        }
        const head = new TextDecoder().decode(client.head.subarray(0, end))
        const after = client.head.subarray(end)
        const route = routeOf(head)
        if (!route || route.port < 1 || route.port > 65535) {
          client.state = "closed"
          socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
          return
        }
        client.state = "opening"
        if (after.length > 0) client.early.push(new Uint8Array(after))
        const tls = route.kind === "connect" && route.port === 443
        const decrypt = !tls
          ? undefined
          : route.host.toLowerCase() === anthropic
            ? (inner.port ?? 0)
            : network.portOf(route.host)
        try {
          const far = await open(socket, route.host, route.port, decrypt)
          client.peer = new Side(far as Socket<unknown>)
          if (route.kind === "connect")
            client.self?.write(
              new TextEncoder().encode("HTTP/1.1 200 Connection Established\r\n\r\n"),
            )
          else client.peer.write(new TextEncoder().encode(route.head))
          for (const early of client.early) client.peer.write(early)
          client.early = []
          client.state = "piped"
        } catch {
          client.state = "closed"
          socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
        }
      },
      drain: (socket) => socket.data.self?.drain(),
      close: (socket) => {
        socket.data.state = "closed"
        socket.data.peer?.end()
      },
      error: (socket) => {
        socket.data.state = "closed"
        socket.data.peer?.end()
      },
    },
  })
  console.log(`throne tap: proxy on 127.0.0.1:${port}, control on ${control}`)
  // The listeners keep the process alive.
  await new Promise(() => {})
}
