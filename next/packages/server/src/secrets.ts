// Secret references. Lasso stores where a secret lives, never the secret:
// `op://vault/item/field` is read from 1Password with the `op` CLI, and
// `env:NAME` from lasso's own environment. A resolved value goes to the one
// process that needs it and is never logged, stored or returned.

export class SecretError extends Error {}

export async function resolveRef(value: string): Promise<string> {
  if (value.startsWith("env:")) {
    const found = process.env[value.slice(4)]
    if (found === undefined) throw new SecretError(`${value} is not set`)
    return found
  }
  if (value.startsWith("op://")) {
    const child = Bun.spawn(["op", "read", "--no-newline", value], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    // The reference names the secret; op's own message could quote more.
    if (code !== 0) throw new SecretError(`1Password could not read ${value}`)
    return text
  }
  return value
}

export async function resolveEnv(
  env: Readonly<Record<string, string>>,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) resolved[key] = await resolveRef(value)
  return resolved
}
