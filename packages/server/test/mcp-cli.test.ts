// `throne mcp`'s reading of a tool's schema into flags, and of flags into a
// call's arguments: the parsing boundary the agent journey's calls do not
// reach (e2e/agent.ts lists and calls this throne's own tools through it).
import { expect, test } from "bun:test"
import { aliases, callArguments, parameters, type Tool } from "../src/mcp-cli.ts"

test("a property named like the call's own flags is --arg-<name>, and each value takes its type", () => {
  const tool: Tool = {
    name: "send",
    inputSchema: {
      properties: {
        help: { type: "string" },
        argHelp: { type: "string" },
        sendEmail: { type: "boolean" },
        user_ids: { type: "array", items: { type: "integer" } },
        amount: { anyOf: [{ $ref: "#/$defs/count" }, { type: "null" }] },
      },
      $defs: { count: { type: "integer" } },
      required: ["amount"],
    },
  }
  const params = parameters(tool)
  expect(params.map((p) => p.name)).toEqual([
    "arg-help-2",
    "arg-help",
    "send-email",
    "user-ids",
    "amount",
  ])
  const values = callArguments(params, [
    "--no-send-email",
    "--arg-help-2",
    "a",
    "--arg-help",
    "b",
    "--user-ids",
    "3,4",
    "--amount=42",
    "--req-json",
    `{"sendEmail":false}`,
  ])
  expect(values).toEqual({
    help: "a",
    argHelp: "b",
    sendEmail: false,
    user_ids: [3, 4],
    amount: 42,
  })
  expect(() => callArguments(params, ["--user-ids", "3"])).toThrow("missing required --amount")
  expect(() => callArguments(params, ["--amount", "1.5"])).toThrow("--amount: expected integer")
  expect(() => callArguments(params, ["--amount", "1", "--req-json", `{"amount":2}`])).toThrow(
    "--amount conflicts with the --req-json JSON",
  )
  expect(() => callArguments(params, ["--nope", "1"])).toThrow("unknown parameter --nope")
  expect(callArguments(params, ["--stdin"], () => `{"amount": 7}`)).toEqual({ amount: 7 })
})

test("two tools that kebab to one name: the first by name keeps it, the next takes a free number", () => {
  const tools: Tool[] = [{ name: "find_data" }, { name: "findData" }, { name: "find_data_2" }]
  expect(aliases(tools)).toEqual(["find-data-3", "find-data", "find-data-2"])
})
