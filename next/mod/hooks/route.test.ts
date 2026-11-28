// Run with: claude plugin test next/mod
// The http.fetch decisions, with `send` standing for the hook's `next`.
import { describe, expect, test } from "claude-code/testing";
import {
  type RouteContext, agentSpec, anthropicBody, claudeBody, failureIn, fastFetch, gatewayHeaders, messagesPath, parseGatewayView,
  routeFetch, routes, swapModel, topModel, unretried, EFFORT_HEADER, FALLBACK_HEADER,
} from "./route";

const URL = "https://api.anthropic.com/v1/messages?beta=true";
const GATEWAY = "https://gateway.example.test";
const VIEW = { models: { "deepseek/v4-flash": { name: "DeepSeek", contextWindow: 131072 } }, claudeFallbacks: { "deepseek/v4-flash": ["claude-haiku-5-5"] }, providers: ["deepseek"] };
const NAMED = ["kimi/k2", "claude-fable-5-2"];
const ctx = (over: Partial<RouteContext> = {}): RouteContext => ({
  isRouted: id => routes(id, NAMED, VIEW),
  remote: { base: GATEWAY, headers: { authorization: "Bearer smk_test", "CF-Access-Client-Id": "id.access" } },
  base: GATEWAY,
  view: VIEW,
  ...over,
});
const SMG = "smg1.eyJtIjoiZGVlcHNlZWsifQ";
const body = (model: string) => JSON.stringify({
  model, stream: true, max_tokens: 100,
  system: [{ type: "text", text: "You are powered by the model named X." }],
  messages: [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "thinking", thinking: "t", signature: SMG }, { type: "text", text: "ok" }] },
    { role: "assistant", content: [{ type: "thinking", thinking: "", signature: SMG }] },
    { role: "assistant", content: [{ type: "thinking", thinking: "c", signature: "EqClaudeOwn" }, { type: "text", text: "mine" }] },
    { role: "user", content: "go on" },
  ],
});
const headers = { authorization: "[redacted]", "x-api-key": "sk-ant-x", "anthropic-beta": "x", "content-type": "application/json" };
const ok = (h: Record<string, string> = {}) => ({ value: { status: 200, ok: true, headers: h, text: "", isStreaming: true as const } });
const status = (s: number, h: Record<string, string> = {}, text = "") => ({ value: { status: s, ok: false, headers: h, text } });

async function run(b: string, answer: (e: any, n: number) => any, c: RouteContext = ctx()) {
  const sent: any[] = [];
  const send = async (e: any) => { sent.push(e); const a = answer(e, sent.length); if (a instanceof Error) throw a; return a; };
  const r: any = await routeFetch({ url: URL, init: { method: "POST", headers, body: b, compress: "gzip" } }, c, send);
  return { r, sent };
}

describe("which ids are the gateway's", () => {
  test("a provider the gateway reports, or an id models.json names; never a Claude model", () => {
    expect(routes("deepseek/v4-flash", NAMED, VIEW)).toBe(true);
    expect(routes("deepseek/brand-new", NAMED, VIEW)).toBe(true);
    expect(routes("kimi/k2", NAMED, VIEW)).toBe(true);
    expect(routes("kimi/k3", NAMED, VIEW)).toBe(false);
    for (const id of ["claude-fable-5-2", "anthropic/claude-sonnet-5-5", "deepseek/claude-lookalike", "sonnet", "other/x"]) expect(routes(id, NAMED, VIEW)).toBe(false);
  });
  test("the top-level model of a body, and the same body asking another", () => {
    expect(topModel(body("deepseek/v4-flash"))).toBe("deepseek/v4-flash");
    expect(topModel(JSON.stringify({ messages: [{ role: "user", content: '"model":"deepseek/v4-flash"' }], model: "claude-x" }))).toBe("claude-x");
    expect(topModel("{}")).toBe(null);
    expect(JSON.parse(swapModel(body("claude-haiku-5-5"), "kimi/k2"))).toEqual(JSON.parse(body("kimi/k2")));
    expect(JSON.parse(swapModel(JSON.stringify({ stream: true, model: "a" }), "b"))).toEqual({ stream: true, model: "b" });
  });
  test("messagesPath", () => {
    expect(messagesPath(URL)).toBe("/v1/messages?beta=true");
    expect(messagesPath("https://api.anthropic.com/v1/messages/count_tokens?beta=true")).toBe("/v1/messages/count_tokens?beta=true");
    expect(messagesPath("https://api.anthropic.com/api/event_logging/v2/batch")).toBe(null);
  });
});

describe("routing a model request", () => {
  test("a Claude request with no gateway thinking goes on untouched", async () => {
    const b = JSON.stringify({ model: "claude-sonnet-5-5", messages: [] });
    const { sent } = await run(b, () => ok());
    expect(sent).toEqual([{ url: URL, init: { method: "POST", headers, body: b, compress: "gzip" } }]);
  });

  test("a Claude request loses a gateway model's thinking and keeps Claude's own", async () => {
    const { sent } = await run(body("claude-sonnet-5-5"), () => ok());
    expect(sent[0].url).toBe(URL);
    expect(sent[0].init.headers).toEqual(headers);
    const m = JSON.parse(sent[0].init.body).messages;
    expect(m[1].content).toEqual([{ type: "text", text: "ok" }]);
    expect(m[2].content).toEqual([{ type: "text", text: "(no content)" }]);
    expect(m[3].content[0].signature).toBe("EqClaudeOwn");
    expect(anthropicBody("{\"model\":\"x\"}")).toBe("{\"model\":\"x\"}");
  });

  test("a gateway model goes to the gateway with its key, without the Claude login", async () => {
    const b = body("deepseek/v4-flash");
    const { r, sent } = await run(b, () => ok());
    expect(sent.length).toBe(1);
    expect(sent[0].url).toBe(`${GATEWAY}/v1/messages?beta=true`);
    expect(sent[0].init.headers).toEqual({ "anthropic-beta": "x", "content-type": "application/json", authorization: "Bearer smk_test", "CF-Access-Client-Id": "id.access" });
    expect(sent[0].init.compress).toBe(undefined);
    expect(sent[0].init.body).toBe(b);
    expect(r.value.status).toBe(200);
  });

  test("signed out, a gateway model is a loud error and nothing is sent anywhere", async () => {
    const { r, sent } = await run(body("deepseek/v4-flash"), () => ok(), ctx({ remote: null }));
    expect(sent).toEqual([]);
    expect(r.value.status).toBe(503);
    expect(r.value.headers["x-should-retry"]).toBe("false");
    expect(JSON.parse(r.value.text).error.message).toContain("/lasso login");
  });

  for (const [name, answer] of [["throws", () => new Error("ECONNREFUSED")], ["is denied", () => ({ deny: "blocked" })], ["gives no status", () => status(0)]] as const) {
    test(`a gateway that ${name} is a loud 503, never a request to Claude`, async () => {
      const { r, sent } = await run(body("deepseek/v4-flash"), answer as any);
      expect(sent.length).toBe(1);
      expect(r.value.status).toBe(503);
      expect(JSON.parse(r.value.text).error.message).toContain("Nothing was sent to Claude");
    });
  }

  test("a request the person stopped rejects as it did: no error of the mod's, no other model", async () => {
    const stop = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    let error: unknown;
    try { await run(body("deepseek/v4-flash"), () => stop); } catch (e) { error = e; }
    expect(error).toBe(stop);
    const sent: string[] = [];
    try { await fastFetch({ url: URL, init: { method: "POST", headers, body: body("claude-haiku-5-5") } }, ["claude-haiku-5-5", "deepseek/v4-flash"], ctx(), async (e: any) => { sent.push(JSON.parse(e.init.body).model); throw stop; }); } catch (e) { error = e; }
    expect(sent).toEqual(["claude-haiku-5-5"]);
  });

  test("the gateway's own error passes through as the request's error", async () => {
    const err = status(429, {}, "{}");
    const { r, sent } = await run(body("deepseek/v4-flash"), () => err);
    expect(sent.length).toBe(1);
    expect(r).toBe(err);
  });

  test("a Claude hand-back the gateway's chain names is re-sent to Anthropic with the model swapped", async () => {
    const { r, sent } = await run(body("deepseek/v4-flash"), (_e, n) => (n === 1 ? status(409, { [FALLBACK_HEADER]: "claude-haiku-5-5", [EFFORT_HEADER]: "minimal" }) : ok()));
    expect(sent.length).toBe(2);
    expect(sent[1].url).toBe(URL);
    expect(sent[1].init.headers.authorization).toBe("[redacted]");
    const b = JSON.parse(sent[1].init.body);
    expect(b.model).toBe("claude-haiku-5-5");
    expect(b.output_config.effort).toBe("low");
    expect(b.system[0].text).toBe("You are powered by the model claude-haiku-5-5.");
    expect(JSON.stringify(b)).not.toContain("smg1.");
    expect(r.value.status).toBe(200);
  });

  test("a Claude hand-back the chain does not name is refused", async () => {
    const { r, sent } = await run(body("deepseek/v4-flash"), () => status(409, { [FALLBACK_HEADER]: "claude-opus-5-5" }));
    expect(sent.length).toBe(1);
    expect(r.value.status).toBe(503);
    expect(JSON.parse(r.value.text).error.message).toContain("does not name; refused");
  });

  test("claudeBody keeps Claude's own signed thinking and leaves effort alone when none is given", () => {
    const b = JSON.parse(claudeBody(body("deepseek/v4-flash"), "claude-haiku-5-5", null));
    expect(b.messages[3].content[0].signature).toBe("EqClaudeOwn");
    expect(b.output_config).toBe(undefined);
  });
});

describe("the small/fast chain", () => {
  const OWN = "claude-haiku-4-5-20251001";
  const original = JSON.stringify({ model: OWN, max_tokens: 100, messages: [{ role: "user", content: "name this chat" }] });
  const fast = async (chain: string[], answer: (model: string) => any) => {
    const sent: any[] = [];
    const send = async (e: any) => { sent.push(e); const a = answer(JSON.parse(e.init.body).model); if (a instanceof Error) throw a; return a; };
    let r: any, error: unknown;
    try { r = await fastFetch({ url: URL, init: { method: "POST", headers, body: original } }, chain, ctx(), send); } catch (e) { error = e; }
    return { r, error, sent, asked: sent.map(e => `${JSON.parse(e.init.body).model} ${e.url.startsWith(GATEWAY) ? "gateway" : "anthropic"}`) };
  };

  test("the first request is the one that came, byte for byte", async () => {
    const { r, asked, sent } = await fast([OWN, "claude-haiku-5-5", "deepseek/v4-flash"], () => ok());
    expect(asked).toEqual([`${OWN} anthropic`]);
    expect(sent[0].init.body).toBe(original);
    expect(r.value.status).toBe(200);
  });
  test("overloaded, unreachable: each model once, the gateway model through the gateway", async () => {
    const { r, asked } = await fast([OWN, "claude-sonnet-5-5", "deepseek/v4-flash"], m => (m === OWN ? status(529) : m === "claude-sonnet-5-5" ? new Error("ECONNRESET") : ok()));
    expect(asked).toEqual([`${OWN} anthropic`, "claude-sonnet-5-5 anthropic", "deepseek/v4-flash gateway"]);
    expect(r.value.status).toBe(200);
  });
  test("a request the API calls malformed or too long stays on its model", async () => {
    const { r, asked } = await fast([OWN, "deepseek/v4-flash"], () => status(400, {}, "prompt is too long"));
    expect(asked).toEqual([`${OWN} anthropic`]);
    expect(r.value.status).toBe(400);
  });
  test("the last model's failure stands, so the engine's own retries apply to it", async () => {
    const { r, asked } = await fast([OWN, "claude-sonnet-5-5"], () => status(529));
    expect(asked.length).toBe(2);
    expect(r.value.status).toBe(529);
    expect(r.value.headers["x-should-retry"]).toBe(undefined);
    expect((await fast([OWN], () => new Error("down"))).error).toBeTruthy();
  });
});

describe("what a step's request reports", () => {
  test("a failure is read off the answer; a success is none", () => {
    expect(failureIn(ok())).toBe(null);
    expect(failureIn(status(529))).toEqual({ status: 529, message: "" });
    expect(failureIn(status(400, {}, "prompt is too long"))).toEqual({ status: 400, message: "prompt is too long" });
    expect(failureIn({ deny: "blocked" })).toEqual({ status: 0, message: "blocked" });
  });
  test("an answer the chain will move on from tells the engine not to retry it", () => {
    const r = unretried(status(529, { "retry-after": "1" }));
    expect(r.value.headers).toEqual({ "retry-after": "1", "x-should-retry": "false" });
    expect(r.value.status).toBe(529);
  });
});

describe("helpers", () => {
  test("gatewayHeaders drops credentials", () => {
    expect(gatewayHeaders({ authorization: "Bearer x", "X-Api-Key": "k", "x-c": "[redacted]", "anthropic-beta": "b" })).toEqual({ "anthropic-beta": "b" });
  });
  test("agentSpec lowers the compaction window for a smaller model and passes effort and prompt on", () => {
    const s = agentSpec({ name: "s", model: "deepseek/v4-flash", effort: "high", description: "d", prompt: "p" }, VIEW);
    expect(s).toEqual({ name: "s", description: "d", prompt: "p", model: "deepseek/v4-flash", effort: "high", autoCompactWindow: 131072 });
    expect(agentSpec({ name: "s", model: "kimi/k2", effort: null, description: "d", prompt: null }, VIEW).autoCompactWindow).toBe(undefined);
  });
  test("the gateway's /mod-config answer", () => {
    expect(parseGatewayView(GATEWAY, { status: 200, text: JSON.stringify({ ok: true, config: { ...VIEW, agents: [], socket: "x" } }) })).toEqual({ ok: true, view: VIEW });
    const refused = parseGatewayView(GATEWAY, { status: 401, text: "{}" });
    expect(refused.ok).toBe(false);
    expect((refused as { error: string }).error).toContain("/lasso login");
    expect(parseGatewayView(GATEWAY, { status: 200, text: "<html>" }).ok).toBe(false);
  });
});
