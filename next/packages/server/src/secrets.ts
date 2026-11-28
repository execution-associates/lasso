// Secret references. Lasso stores where a secret lives, never the secret:
// `op://vault/item/field` is read from 1Password with the `op` CLI,
// `fnox:NAME` from the fnox store in the bot's own folder, and `env:NAME`
// from lasso's own environment. A resolved value goes to the one
// process that needs it and is never logged, stored or returned.

export class SecretError extends Error {}

const read = async (argv: ReadonlyArray<string>, cwd?: string): Promise<string | undefined> => {
  const child = Bun.spawn([...argv], {
    ...(cwd ? { cwd } : {}),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  })
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  return code === 0 ? text : undefined
}

/** `folder` is where a `fnox:` reference is read: the bot's own folder. */
export async function resolveRef(value: string, folder?: string): Promise<string> {
  if (value.startsWith("fnox:")) {
    const name = value.slice(5)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !folder) {
      throw new SecretError(`${value} cannot be read here`)
    }
    const text = await read(["fnox", "get", name], folder)
    // fnox prints nothing for a secret it could not resolve.
    if (text === undefined || text === "") throw new SecretError(`fnox could not read ${value}`)
    return text.replace(/\n$/, "")
  }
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

export async function resolveEnv(
  env: Readonly<Record<string, string>>,
  folder?: string,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) resolved[key] = await resolveRef(value, folder)
  return resolved
}
