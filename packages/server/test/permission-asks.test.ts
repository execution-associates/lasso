import { expect, test } from "bun:test"
import type { PermissionDialog, Terminal } from "@lasso/protocol"
import { permissionAsk, promptKey, promptOf } from "../src/permission-asks.ts"

const bash: PermissionDialog = {
  title: "Bash command",
  body: "rm -rf build",
  question: "Do you want to proceed?",
}

const blocked = (more: Partial<Terminal> = {}, dialog: PermissionDialog = bash): Terminal => ({
  address: "t1",
  name: null,
  title: "Fix it",
  cwd: "/p",
  program: "claude",
  live: true,
  status: { state: "blocked", kind: "permission", msg: "permission prompt", permission: dialog },
  statusMs: 1000,
  turn: 1,
  labels: { "lasso.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

test("a permission prompt is filed for; a plan, a folder's trust, a bot's and a split's are not", () => {
  expect(promptOf(blocked())).toEqual(bash)
  // An agent working for another asks the person as any agent does.
  expect(promptOf(blocked({ labels: { "lasso.kind": "agent", "lasso.parent": "t0" } }))).toEqual(
    bash,
  )
  // The plan's approval is the mod's own ask.
  const plan = { title: "Ready to code?", body: "", question: "Would you like to proceed?" }
  expect(promptOf(blocked({}, plan))).toBeUndefined()
  expect(
    promptOf(
      blocked({
        status: {
          state: "blocked",
          kind: "permission",
          msg: "trust this folder",
          permission: bash,
        },
      }),
    ),
  ).toBeUndefined()
  expect(promptOf(blocked({ labels: { "lasso.kind": "bot" } }))).toBeUndefined()
  expect(promptOf(blocked({ parent: "t0" }))).toBeUndefined()
  expect(promptOf(blocked({ live: false }))).toBeUndefined()
  // Not read off its screen yet: nothing says what would be allowed.
  expect(
    promptOf(
      blocked({ status: { state: "blocked", kind: "permission", msg: "permission prompt" } }),
    ),
  ).toBeUndefined()
})

test("each dialog has its own key: a later one under the same status is another ask", () => {
  const first = promptKey(blocked(), bash)
  expect(promptKey(blocked(), bash)).toBe(first)
  expect(promptKey(blocked(), { ...bash, body: "git push" })).not.toBe(first)
  expect(promptKey(blocked({ statusMs: 2000 }), bash)).not.toBe(first)
})

test("the ask names the call, by the status when it names one, else the dialog", () => {
  const named = blocked({
    status: {
      state: "blocked",
      kind: "permission",
      msg: "approve Bash: rm -rf build",
      permission: bash,
    },
  })
  expect(permissionAsk(named, bash, "k").question).toBe("Allow Bash: rm -rf build?")
  const mcp = {
    title: "Tool use",
    body: 'claude.ai lasso - connect_gateway_server(id: "mailcal") (MCP)',
    question: "Do you want to proceed?",
  }
  expect(permissionAsk(blocked({}, mcp), mcp, "k")).toMatchObject({
    question: 'Allow claude.ai lasso - connect_gateway_server(id: "mailcal") (MCP)?',
    options: [
      { id: "allow", label: "Yes, allow once" },
      { id: "deny", label: "No" },
    ],
    source: "hook",
    dedupe_key: "k",
  })
})
