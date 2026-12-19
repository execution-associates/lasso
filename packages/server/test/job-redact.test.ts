import { expect, test } from "bun:test"
import { Masked, redactJson } from "../src/jobs/runner.ts"

test("an answer is masked string by string, a value with quotes and newlines as written", () => {
  const pem = 'line one\nline "two"\\'
  expect(redactJson({ key: pem, list: [`x ${pem} y`] }, [pem])).toEqual({
    key: "••••",
    list: ["x •••• y"],
  })
})

test("a number or a boolean that is a secret becomes the mask, not broken JSON", () => {
  expect(redactJson({ port: 54321, on: true, other: 7 }, ["54321"])).toEqual({
    port: "••••",
    on: true,
    other: 7,
  })
})

test("a value split across two reads is masked whole", () => {
  const secret = "hunter2-secret"
  const out = new Masked([secret])
  out.push("before hunter2-")
  const first = out.take()
  out.push("secret after")
  const all = first + out.take(true)
  expect(all).toBe("before •••• after")
  expect(all).not.toContain("hunter2")
})
