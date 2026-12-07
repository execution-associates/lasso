// `lasso tap`: the proxy a Claude Code agent lasso starts sends its traffic
// through (HTTPS_PROXY), so its Chat can stream (tap.ts). It is its own
// process under its own unit (deploy/host/lasso-tap.service.in), so a lasso
// restart or deploy never cuts an agent's reply or its network.
//
// Claude Code's base URL stays Anthropic's: under any other its feature
// flags, and with them Remote Control, are off. Instead:
//
// - CONNECT to api.anthropic.com:443 is decrypted, with a certificate from
//   lasso's own authority, which may sign for api.anthropic.com and nothing
//   else (an X.509 name constraint). Only agents lasso starts trust it
//   (NODE_EXTRA_CA_CERTS); its key never leaves this folder.
// - CONNECT anywhere else is a tunnel: bytes both ways, never read.
// - A plain http:// request (absolute-form) is passed on as it came.
//
// It listens on loopback only. lasso reads it on a socket in its state folder
// (tap.sock): whether it is up, and each session's live events.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Socket } from "bun"
import { stateDir } from "./store.ts"
import { Tap } from "./tap.ts"

/** The proxy's loopback port: `LASSO_TAP_PORT`, else this. */
export const defaultTapPort = 8380

export const tapDir = () => join(stateDir(), "tap")
/** The socket lasso reads the tap on. */
export const tapSocket = () => join(tapDir(), "tap.sock")

/** What the tap says of itself: where agents reach it, and the authority they trust. */
export interface TapStatus {
  readonly proxy: string
  readonly ca: string
}

const anthropic = "api.anthropic.com"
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
 * lasso's authority and api.anthropic.com's certificate from it, made on the
 * first start and the leaf again before it runs out. The authority may sign
 * for api.anthropic.com only, and is no use for any other name.
 */
export function ensureCertificates(dir: string): { ca: string; cert: string; key: string } {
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
      "CN=lasso tap",
      "[ca]",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "keyUsage=critical,keyCertSign,cRLSign",
      `nameConstraints=critical,permitted;DNS:${anthropic}`,
      "subjectKeyIdentifier=hash",
      "[leaf]",
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=DNS:${anthropic}`,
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
        `/CN=${anthropic}`,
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

/** The process `lasso tap` runs: until it is stopped. */
export async function runTap(): Promise<void> {
  const dir = tapDir()
  const certs = ensureCertificates(dir)
  const tap = new Tap()
  const port = Number(process.env.LASSO_TAP_PORT ?? defaultTapPort)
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

  const status: TapStatus = { proxy: `http://127.0.0.1:${port}`, ca: certs.ca }
  Bun.serve({
    unix: control,
    fetch: (request) => {
      const url = new URL(request.url)
      if (url.pathname === "/healthz") return Response.json(status)
      const live = /^\/live\/([A-Za-z0-9-]{1,64})$/.exec(url.pathname)
      if (live) {
        const after = Number(url.searchParams.get("after") ?? "0")
        return Response.json(tap.read(live[1]!, Number.isFinite(after) && after >= 0 ? after : 0))
      }
      return new Response("not found", { status: 404 })
    },
  })
  chmodSync(control, 0o600)

  const open = (client: Socket<Client>, host: string, port: number, mitm: boolean) =>
    Bun.connect<{ client: Socket<Client> }>({
      hostname: mitm ? "127.0.0.1" : host,
      port: mitm ? (inner.port ?? 0) : port,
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
        const mitm = route.kind === "connect" && route.host === anthropic && route.port === 443
        try {
          const far = await open(socket, route.host, route.port, mitm)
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
  console.log(`lasso tap: proxy on 127.0.0.1:${port}, control on ${control}`)
  // The listeners keep the process alive.
  await new Promise(() => {})
}
