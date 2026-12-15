// Lasso's own secrets. One typed into Settings (the calendar's password, a
// model profile's auth token) is kept in the database's `secrets` table, read only
// where it is used and never returned by an API, written to a log or put in
// any other table. A secret can also be a reference, resolved when it is used:
// `op://vault/item/field` is read from 1Password with the `op` CLI and
// `env:NAME` from lasso's own environment. A resolved value goes to the one
// place that needs it.
//
// A bot's environment is not one of these: it is the bot's own fnox store
// (`fnox.ts`). References a bot had from before are read here once, when they
// are moved into its store.
import type { Db } from "@lasso/chat-server/pg"

export class SecretError extends Error {}

const read = async (argv: ReadonlyArray<string>): Promise<string | undefined> => {
  const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  return code === 0 ? text : undefined
}

export async function resolveRef(value: string): Promise<string> {
  if (value.startsWith("env:")) {
    const found = process.env[value.slice(4)]
    if (found === undefined) throw new SecretError(`${value} is not set`)
    return found
  }
  if (value.startsWith("op://")) {
    const text = await read(["op", "read", "--no-newline", value])
    // The reference names the secret; op's own message could quote more.
    if (text === undefined) throw new SecretError(`1Password could not read ${value}`)
    return text
  }
  return value
}

/** A secret kept in the database, or undefined when none is. */
export async function readSecret(db: Db, name: string): Promise<string | undefined> {
  return (await db.get<{ value: string }>("SELECT value FROM secrets WHERE name = ?", name))?.value
}

/** Keeps a secret in the database; "" forgets it. */
export async function writeSecret(db: Db, name: string, value: string): Promise<void> {
  if (value === "") {
    await db.run("DELETE FROM secrets WHERE name = ?", name)
    return
  }
  await db.run(
    "INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    name,
    value,
  )
}
