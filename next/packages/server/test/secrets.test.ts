import { expect, test } from "bun:test"
import { resolveEnv, resolveRef, SecretError } from "../src/secrets.ts"

test("env references, literals, and what cannot be read", async () => {
  process.env.SECRETS_TEST_VALUE = "from-env"
  expect(await resolveEnv({ A: "env:SECRETS_TEST_VALUE", B: "plain" })).toEqual({
    A: "from-env",
    B: "plain",
  })
  expect(resolveRef("env:SECRETS_TEST_MISSING")).rejects.toBeInstanceOf(SecretError)
  // A fnox reference needs the bot's folder and a plain variable name.
  expect(resolveRef("fnox:GH_TOKEN")).rejects.toBeInstanceOf(SecretError)
  expect(resolveRef("fnox:bad name; rm -rf", "/tmp")).rejects.toBeInstanceOf(SecretError)
})
