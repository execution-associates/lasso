// Secret references, for lasso's own secrets (gate's admin token, a model
// provider's key). Lasso stores where a secret lives, never the secret:
// `op://vault/item/field` is read from 1Password with the `op` CLI and
// `env:NAME` from lasso's own environment. A resolved value goes to the one
// place that needs it and is never logged, stored or returned.
//
// A bot's environment is not a reference: it is the bot's own fnox store
// (`fnox.ts`). References a bot had from before are read here once, when they
// are moved into its store.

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
