// A file pasted or dropped into a terminal or the new-agent prompt, as today's
// lasso takes it (src/main.go servePasteFile): the raw bytes as the request
// body, `?name=` its filename when the browser has one, written under
// ~/.lasso/uploads/dropped-files/ on the machine the agent runs on, and the
// absolute path answered. The browser types that path where the paste landed,
// so the agent reads the file from its own machine. Only ever written, never
// run or served back.
import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"

/** The largest file taken here: on this machine, and through herdr-core to another. */
export const pasteMax = 256 << 20
export const remotePasteMax = 32 << 20

const clipboardExt: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
}

const two = (n: number) => String(n).padStart(2, "0")

/** `2026-11-28-221950`, in this machine's time, as today's lasso stamps them. */
export const pasteStamp = (at: Date = new Date()): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`

/**
 * The file's name: the stamp, then the browser's own name (only its base, and
 * only characters a path reads plainly), or `clipboard-<stamp>.<ext>` for an
 * image pasted without one.
 */
export const pasteFileName = (raw: string, contentType: string, at: Date = new Date()): string => {
  const stamp = pasteStamp(at)
  const name = basename(raw.trim().replaceAll("\\", "/"))
    .replace(/[^\w.+-]+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 120)
  if (name === "") {
    const ext = clipboardExt[contentType.split(";")[0]!.trim().toLowerCase()] ?? ""
    return `clipboard-${stamp}${ext}`
  }
  return `${stamp}-${name}`
}

const pasteDir = (home: string) => join(home, ".lasso", "uploads", "dropped-files")

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/**
 * Serves `POST /api/paste-file?name=&machine=`. `machine` is a machine
 * herdr-core reaches (the terminal's); absent, this one.
 */
export async function servePasteFile(
  request: Request,
  url: URL,
  deps: { readonly call: Call; readonly home?: string },
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "POST only" }, 405)
  const machine = url.searchParams.get("machine") ?? ""
  if (machine !== "" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(machine)) {
    return json({ error: "no such machine" }, 400)
  }
  const max = machine === "" ? pasteMax : remotePasteMax
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (declared > max) return json({ error: "file too large" }, 413)
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength === 0) return json({ error: "empty file" }, 400)
  if (bytes.byteLength > max) return json({ error: "file too large" }, 413)
  const name = pasteFileName(
    url.searchParams.get("name") ?? "",
    request.headers.get("content-type") ?? "",
  )

  if (machine === "") {
    const dir = pasteDir(deps.home ?? homedir())
    await mkdir(dir, { recursive: true })
    const path = join(dir, name)
    await writeFile(path, bytes, { mode: 0o644, flag: "wx" })
    return json({ path })
  }
  // On another machine, under its own home; the path comes back as it resolved there.
  const ran = await deps.call<{ code: number | null; stdout?: string; stderr?: string }>(
    "machine.exec",
    {
      on: machine,
      argv: [
        "sh",
        "-c",
        'dir="$HOME/.lasso/uploads/dropped-files" && mkdir -p "$dir" && set -C && cat > "$dir/$1" && printf %s "$dir/$1"',
        "sh",
        name,
      ],
      input: Buffer.from(bytes).toString("base64"),
      timeout: 120,
    },
  )
  const out = Buffer.from(ran.stdout ?? "", "base64").toString("utf8")
  if (ran.code !== 0 || !out.startsWith("/")) {
    const why = Buffer.from(ran.stderr ?? "", "base64")
      .toString("utf8")
      .trim()
    return json({ error: `could not write it on ${machine}${why ? `: ${why}` : ""}` }, 502)
  }
  return json({ path: out })
}
