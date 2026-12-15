// A copy of the database a day, for whatever backs up the state folder. The
// files of a running Postgres are not a backup (a copy taken mid-write may not
// open), so the owner writes PGlite's own dump: a tarball of its data folder,
// taken after a checkpoint, which PGlite opens as it is (`loadDataDir`). It
// is taken inside a transaction of the owner's own on the socket, which runs
// one transaction at a time: no other client's is half done in it.
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import type { Owned } from "@lasso/chat-server/pg"

const DAY = 24 * 60 * 60 * 1000
const NAME = /^lasso-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.tar\.gz$/

/**
 * Writes `<folder>/lasso-<time>.tar.gz` unless the newest there is under a
 * day old, then keeps the newest `keep`. Returns the file written, if one was.
 */
export async function backUp(
  owned: Pick<Owned, "db" | "pglite">,
  folder: string,
  keep = 7,
  now: number = Date.now(),
): Promise<string | undefined> {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const kept = () =>
    readdirSync(folder)
      .filter((name) => NAME.test(name))
      .sort()
  const newest = kept().at(-1)
  if (newest && now - statSync(join(folder, newest)).mtimeMs < DAY) return undefined
  const file = join(
    folder,
    `lasso-${new Date(now).toISOString().slice(0, 19).replaceAll(":", "-")}Z.tar.gz`,
  )
  const dump = await owned.db.tx(() => owned.pglite.dumpDataDir("gzip"))
  await Bun.write(file, dump)
  // It holds the secrets table: lasso's user alone reads it.
  chmodSync(file, 0o600)
  for (const old of kept().slice(0, -keep)) rmSync(join(folder, old), { force: true })
  return file
}
