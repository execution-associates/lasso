// Throne's own secrets. One typed into Settings (the calendar's password, a
// model profile's auth token) is kept in the database's `secrets` table, read only
// where it is used and never returned by an API, written to a log or put in
// any other table. A secret can also be a reference, resolved when it is used:
// `op://vault/item/field` is read from 1Password with the `op` CLI and
// `env:NAME` from throne's own environment. A resolved value goes to the one
// place that needs it.
//
// A bot's environment is not one of these: it is the bot's own fnox store
// (`fnox.ts`). References a bot had from before are read here once, when they
// are moved into its store.
import type { Db } from "@throne/chat-server/pg"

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
 * A whole 1Password item in one read: throne asks for an item's fields
 * together, so a hundred references to one item spend one read of the
 * account's shared quota, not a hundred.
 */
export async function readOnePasswordItem(vault: string, item: string): Promise<OnePasswordItem> {
  // `--` and `--vault=`: a name that starts with "-" is a name, never a flag.
  const text = await read(["op", "item", "get", `--vault=${vault}`, "--format=json", "--", item])
  if (text === undefined) throw new SecretError(`1Password could not read op://${vault}/${item}`)
  let parsed: OnePasswordItem
  try {
    parsed = JSON.parse(text) as OnePasswordItem
  } catch {
    throw new SecretError(`1Password answered op://${vault}/${item} with something not JSON`)
  }
  if (!Array.isArray(parsed?.fields) || typeof parsed.id !== "string" || !parsed.vault?.id) {
    throw new SecretError(`1Password answered op://${vault}/${item} without its fields`)
  }
  return parsed
}

/**
 * An item's values by every path a reference may name a field by: its label
 * or id, alone (when no other field has that label) or after its section's
 * label or id, as `op read` takes them.
 */
export function fieldPaths(item: OnePasswordItem): ReadonlyMap<string, string> {
  // A path more than one field answers to (a label twice, one field's id
  // another's label) is left out, for `op read` to settle as it does.
  const claims = new Map<string, Set<number>>()
  item.fields.forEach((field, n) => {
    const names = [field.id, field.label]
    for (const section of [field.section?.label, field.section?.id]) {
      if (section) names.push(`${section}/${field.label}`, `${section}/${field.id}`)
    }
    for (const path of names) {
      if (!path) continue
      const set = claims.get(path) ?? new Set<number>()
      set.add(n)
      claims.set(path, set)
    }
  })
  const paths = new Map<string, string>()
  for (const [path, fields] of claims) {
    if (fields.size !== 1) continue
    const value = item.fields[[...fields][0]!]!.value
    if (typeof value === "string") paths.set(path, value)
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
