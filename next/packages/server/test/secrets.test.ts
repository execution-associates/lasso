import { expect, test } from "bun:test"
import { resolveRef, SecretError } from "../src/secrets.ts"

test("env references, literals, and what cannot be read", async () => {
  process.env.SECRETS_TEST_VALUE = "from-env"
  expect(await resolveRef("env:SECRETS_TEST_VALUE")).toBe("from-env")
  expect(await resolveRef("plain")).toBe("plain")
  expect(resolveRef("env:SECRETS_TEST_MISSING")).rejects.toBeInstanceOf(SecretError)
})
