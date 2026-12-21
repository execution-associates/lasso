import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withTestReceiver } from "../src/gateway/events/egress.ts"

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), "events-tls-"))
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-keyout",
        "key",
        "-out",
        "cert",
        "-days",
        "1",
        "-subj",
        "/CN=receiver.example.org",
        "-addext",
        "subjectAltName=DNS:receiver.example.org",
      ],
      { cwd: dir, stdio: "pipe" },
    )
    return {
      key: readFileSync(join(dir, "key"), "utf8"),
      cert: readFileSync(join(dir, "cert"), "utf8"),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let tls: { key: string; cert: string } | undefined

export async function receiver(
  callback: (request: Request) => Promise<Response>,
  run: (url: string) => Promise<void>,
  resolve = async (_host: string) => ["8.8.8.8"],
) {
  const credentials = (tls ??= certificate())
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, tls: credentials, fetch: callback })
  try {
    await withTestReceiver(
      {
        resolve,
        connect: () => ({ address: "127.0.0.1", port: server.port!, ca: credentials.cert }),
      },
      () => run(`https://receiver.example.org:${server.port}/events`),
    )
  } finally {
    await server.stop(true)
  }
}
