import { expect, test } from "bun:test"
import {
  adoptVariables,
  bothLabels,
  formerSessionLabel,
  presentLabels,
  presentRecords,
} from "./former-name.ts"

test("labels are read in either spelling, the present one first, and written in both", () => {
  expect(presentLabels({ "lasso.kind": "agent", team: "a" })).toEqual({
    "throne.kind": "agent",
    team: "a",
    [formerSessionLabel]: "1",
  })
  expect(presentLabels({ "lasso.title": "old", "throne.title": "new" })).toEqual({
    "throne.title": "new",
  })
  expect(bothLabels({ "throne.parent": "", [formerSessionLabel]: "1" })).toEqual({
    "throne.parent": "",
    "lasso.parent": "",
  })
})

test("labels are found wherever a terminal is in an answer, and nothing else is touched", () => {
  const stub: Record<string, string> = { "lasso.bot": "stub" }
  const data = { terminals: [{ title: "lasso", labels: stub }], labels: null }
  expect(presentRecords(data)).toEqual({
    terminals: [{ title: "lasso", labels: { "throne.bot": "stub", [formerSessionLabel]: "1" } }],
    labels: null,
  })
})

test("a variable set under its present name wins over the former one", () => {
  const env = { LASSO_PORT: "1", LASSO_URL: "u", THRONE_PORT: "2" }
  adoptVariables(env)
  expect(env).toMatchObject({ THRONE_PORT: "2", THRONE_URL: "u" })
})
