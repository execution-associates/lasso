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

/** One field of a 1Password item, as `op item get --format json` gives it. */
export interface OnePasswordField {
  readonly id: string
  readonly label: string
  readonly value?: string
  readonly section?: { readonly id?: string; readonly label?: string }
}

/** A 1Password item: its own and its vault's ids, its title, its fields. */
export interface OnePasswordItem {
  readonly id: string
  readonly title: string
  readonly vault: { readonly id: string; readonly name?: string }
  readonly fields: ReadonlyArray<OnePasswordField>
}

/**
 * A whole 1Password item in one read: lasso asks for an item's fields
 * together, so a hundred references to one item spend one read of the
 * account's shared quota, not a hundred.
 */
export async function readOnePasswordItem(vault: string, item: string): Promise<OnePasswordItem> {
  const text = await read(["op", "item", "get", item, "--vault", vault, "--format", "json"])
  if (text === undefined) throw new SecretError(`1Password could not read op://${vault}/${item}`)
  try {
    return JSON.parse(text) as OnePasswordItem
  } catch {
    throw new SecretError(`1Password answered op://${vault}/${item} with something not JSON`)
  }
}

/**
 * An item's values by every path a reference may name a field by: its label
 * or id, alone (when no other field has that label) or after its section's
 * label or id, as `op read` takes them.
 */
export function fieldPaths(item: OnePasswordItem): ReadonlyMap<string, string> {
  const paths = new Map<string, string>()
  const labels = new Map<string, number>()
  for (const field of item.fields) labels.set(field.label, (labels.get(field.label) ?? 0) + 1)
  for (const field of item.fields) {
    if (typeof field.value !== "string") continue
    paths.set(field.id, field.value)
    if (labels.get(field.label) === 1) paths.set(field.label, field.value)
    for (const section of [field.section?.label, field.section?.id]) {
      if (section) {
        paths.set(`${section}/${field.label}`, field.value)
        paths.set(`${section}/${field.id}`, field.value)
      }
    }
  }
  return paths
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
