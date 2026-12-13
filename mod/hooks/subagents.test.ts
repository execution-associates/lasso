import { expect, test } from "claude-code/testing"
import { routeModel, subagents } from "./subagents"

const local = "http://127.0.0.1:8390"
const model = "codex/gpt-6.3-astra"
const models = new Set([model])
const request = {
  url: "https://api.anthropic.com/v1/messages?beta=true",
  init: {
    body: JSON.stringify({ model, messages: [] }),
    headers: { authorization: "private" },
    auth: "private",
  },
}

test("new types appear next turn, unchanged ones are not registered twice, removed workers can finish", async () => {
  const workers = subagents()
  const registrations: unknown[] = []
  const agents = [{ name: "astra", model, effort: "medium", description: "Astra worker" }]
  const refresh = () =>
    workers.refresh(
      async (path) => ({
        status: 200,
        text: JSON.stringify(
          path === "/api/subagents"
            ? { subagents: agents }
            : { data: [{ id: model, context_window: 272000 }] },
        ),
      }),
      async (e) =>
        registrations.push([e.name, e.model, e.effort, e.autoCompactWindow, e.description]),
      (message) => {
        throw new Error(message)
      },
    )
  await refresh()
  await refresh()
  expect(registrations).toEqual([["astra", model, "medium", 272000, "Astra worker"]])
  agents.pop()
  await refresh()
  expect(workers.offered.has("astra")).toBe(false)
  expect(workers.models.has(model)).toBe(true)
})

test("messages and counts route without credentials; nested model names never redirect the parent", async () => {
  const sent: unknown[] = []
  const send = async (event: unknown) => {
    sent.push(event)
    return { value: { status: 200 } }
  }
  for (const path of ["/v1/messages?beta=true", "/v1/messages/count_tokens"]) {
    await routeModel(local, models, { ...request, url: `https://api.anthropic.com${path}` }, send)
    expect(sent.pop()).toEqual({
      url: `${local}/llm${path}`,
      init: {
        method: "POST",
        body: request.init.body,
        headers: { "content-type": "application/json", "x-lasso-can-hand-off": "1" },
      },
    })
  }
  const parent = {
    ...request,
    init: { body: JSON.stringify({ model: "claude", input: { model } }) },
  }
  await routeModel(local, models, parent, send)
  expect(sent).toEqual([parent])
})

test("only an explicit gateway handoff reuses the original connection", async () => {
  const sent: unknown[] = []
  await routeModel(local, models, request, async (event) => {
    sent.push(event)
    return { value: { status: 409, headers: { "x-lasso-fallback-to": "claude-opus-5-5" } } }
  })
  expect(sent[1]).toEqual({
    ...request,
    init: { ...request.init, body: JSON.stringify({ model: "claude-opus-5-5", messages: [] }) },
  })
  const failure = await routeModel(local, models, request, async () => {
    throw new Error("offline")
  })
  expect(failure.value.status).toBe(503)
})
