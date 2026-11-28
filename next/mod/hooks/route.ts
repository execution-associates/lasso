// Which model requests go to the gateway, and how. Pure (no `$`), so tests run it directly.
import type { AgentEntry } from "./config";
import { classify } from "./chain";

// The gateway's own header names and its thinking-signature prefix: its wire protocol.
export const FALLBACK_HEADER = "x-subagent-models-claude-fallback";
export const EFFORT_HEADER = "x-subagent-models-effort";
export const SERVED_BY_HEADER = "x-subagent-models-served-by";
export const SIG_PREFIX = "smg1.";

/** What the gateway's `/mod-config` reports of the account: its models and their Claude hand-backs. */
export type GatewayView = {
  models: Record<string, { name?: string; contextWindow: number; maxTokens?: number }>;
  claudeFallbacks: Record<string, string[]>;
  providers?: string[];
};

export const EMPTY_VIEW: GatewayView = { models: {}, claudeFallbacks: {}, providers: [] };

/** `/v1/messages` or `/v1/messages/count_tokens` with its query, or null for any other URL. */
export function messagesPath(url: string): string | null {
  const m = /^https?:\/\/[^/]+(\/v1\/messages(?:\/count_tokens)?)(\?.*)?$/.exec(url);
  return m ? m[1]! + (m[2] ?? "") : null;
}

/** An id that could be the gateway's: `<provider>/<model>`, never `anthropic/…`, never a Claude model's. */
export function isGatewayShaped(id: string): boolean {
  return id.indexOf("/") > 0 && !id.startsWith("anthropic/") && !/(^|\/)claude-/.test(id);
}

/**
 * Whether an id routes to the gateway: gateway-shaped, and either named in
 * models.json (an agent's model, a chain's entry) or under a provider the gateway
 * reports. Real Anthropic ids carry no `/`, so they never match.
 */
export function routes(id: string, named: readonly string[], view: GatewayView): boolean {
  if (!isGatewayShaped(id)) return false;
  if (named.includes(id)) return true;
  const providers = view.providers ?? [...new Set(Object.keys(view.models).map(m => m.slice(0, m.indexOf("/"))))];
  return providers.includes(id.slice(0, id.indexOf("/")));
}

const LEAD = /^\{\s*"model"\s*:\s*"([^"\\]{1,300})"/;

/** The model a request body names at its top level, or null. The engine writes it first, so most bodies are never parsed. */
export function topModel(body: string): string | null {
  const m = LEAD.exec(body);
  if (m) return m[1]!;
  if (!body.includes('"model"')) return null;
  try {
    const top = JSON.parse(body)?.model;
    return typeof top === "string" ? top : null;
  } catch { return null; }
}

/** The same body asking another model. */
export function swapModel(body: string, model: string): string {
  const m = LEAD.exec(body);
  if (m) return `{"model":${JSON.stringify(model)}${body.slice(m[0].length)}`;
  const j = JSON.parse(body);
  j.model = model;
  return JSON.stringify(j);
}

/** Headers for the gateway: everything but credentials (the gateway never gets a Claude login). */
export function gatewayHeaders(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) {
    const l = k.toLowerCase();
    if (v === "[redacted]" || l === "authorization" || l === "x-api-key" || l === "cookie" || l === "proxy-authorization") continue;
    out[k] = v;
  }
  return out;
}

const foreignThinking = (b: any) =>
  b && (b.type === "thinking" || b.type === "redacted_thinking") && (typeof b.signature !== "string" || b.signature === "" || b.signature.startsWith(SIG_PREFIX));

/** Messages without the thinking blocks a gateway model produced: Claude refuses a signature it did not write. */
function withoutForeignThinking(messages: any[]): any[] {
  return messages.map((m: any) => {
    if (!m || !Array.isArray(m.content)) return m;
    let content = m.content.filter((b: any) => !foreignThinking(b));
    if (content.length === m.content.length) return m;
    if (m.role === "assistant" && content.length === 0) content = [{ type: "text", text: "(no content)" }];
    return { ...m, content };
  });
}

/**
 * A body on its way to Anthropic. A conversation that ran a step on a gateway model
 * holds that model's thinking blocks; they are removed, and a body without any goes
 * on as the same string.
 */
export function anthropicBody(body: string): string {
  if (!body.includes(`"signature":"${SIG_PREFIX}`) && !body.includes('"signature":""')) return body;
  try {
    const j = JSON.parse(body);
    if (!Array.isArray(j.messages)) return body;
    j.messages = withoutForeignThinking(j.messages);
    return JSON.stringify(j);
  } catch { return body; }
}

const IDENTITY = /You are powered by the model\b[^\n]*/g;

/**
 * The engine's original request, re-aimed at a real Claude model the gateway handed
 * it back to: the model and effort swapped, foreign thinking removed, and the
 * identity line naming the Claude model that now answers.
 */
export function claudeBody(original: string, claudeModel: string, level: string | null): string {
  const j = JSON.parse(original);
  j.model = claudeModel;
  if (level) j.output_config = { ...(j.output_config ?? {}), effort: level === "off" || level === "minimal" ? "low" : level };
  const fixText = (b: any) => (b && b.type === "text" && typeof b.text === "string" ? { ...b, text: b.text.replace(IDENTITY, `You are powered by the model ${claudeModel}.`) } : b);
  if (Array.isArray(j.system)) j.system = j.system.map(fixText);
  if (Array.isArray(j.messages)) j.messages = withoutForeignThinking(j.messages).map((m: any) => (m && Array.isArray(m.content) ? { ...m, content: m.content.map(fixText) } : m));
  return JSON.stringify(j);
}

/** A response the mod answers itself: the engine reads it as an API error and does not retry it. */
export function errorValue(status: number, message: string) {
  return {
    value: {
      status,
      ok: false,
      headers: { "content-type": "application/json", "x-should-retry": "false" } as Record<string, string>,
      text: JSON.stringify({ type: "error", error: { type: status === 404 ? "not_found_error" : "api_error", message } }),
    },
  };
}

/** The general-purpose agent's prompt, for configured agents that give none. */
export const GENERAL_PURPOSE_PROMPT = `You are an agent for Claude Code, Anthropic's official CLI for Claude. Given the user's message, you should use the tools available to complete the task. Complete the task fully—don't gold-plate, but don't leave it half-done. When you complete the task, respond with a concise report covering what was done and any key findings — the caller will relay this to the user, so it only needs the essentials.

Your strengths:
- Searching for code, configurations, and patterns across large codebases
- Analyzing multiple files to understand system architecture
- Investigating complex questions that require exploring many files
- Performing multi-step research tasks

Guidelines:
- For file searches: search broadly when you don't know where something lives. Use Read when you know the specific file path.
- For analysis: Start broad and narrow down. Use multiple search strategies if the first doesn't yield results.
- Be thorough: Check multiple locations, consider different naming conventions, look for related files.
- NEVER create files unless they're absolutely necessary for achieving your goal. ALWAYS prefer editing an existing file to creating a new one.
- NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested.`;

/** The `$.agent.register` spec for a configured agent. */
export function agentSpec(a: AgentEntry, view: GatewayView): Record<string, unknown> {
  const spec: Record<string, unknown> = { name: a.name, description: a.description, prompt: a.prompt ?? GENERAL_PURPOSE_PROMPT, model: a.model };
  if (a.effort) spec.effort = a.effort;
  // A subagent on an id Claude Code does not know gets a 1M window. autoCompactWindow
  // can only lower that, so a model with a smaller window compacts at its own size
  // (Claude Code takes 100K at least).
  const win = view.models[a.model]?.contextWindow;
  if (win && win < 1_000_000) spec.autoCompactWindow = Math.max(100_000, win);
  return spec;
}

/** The gateway as requests reach it: its base URL and the credentials that go with every request. */
export type Remote = { base: string; headers: Record<string, string> };

/** The gateway's `/mod-config` answer, parsed. */
export function parseGatewayView(base: string, res: { status: number; text?: string }): { ok: true; view: GatewayView } | { ok: false; error: string } {
  if (res.status !== 200) {
    let said = "";
    try { const m = JSON.parse(res.text ?? "")?.error?.message; if (typeof m === "string") said = `: ${m.slice(0, 300)}`; } catch {}
    const hint = res.status === 401 || res.status === 403 || res.status === 302
      ? " (sign in again with /lasso login, or check LASSO_GATEWAY_KEY; for a gateway behind Cloudflare Access, LASSO_GATEWAY_ACCESS_ID and LASSO_GATEWAY_ACCESS_SECRET)"
      : "";
    return { ok: false, error: `the gateway at ${base} answered HTTP ${res.status} for /mod-config${said}${hint}` };
  }
  try {
    const c = JSON.parse(res.text ?? "")?.config;
    if (!c || typeof c !== "object") return { ok: false, error: `the gateway at ${base} sent no config in its /mod-config answer` };
    return { ok: true, view: { models: c.models ?? {}, claudeFallbacks: c.claudeFallbacks ?? {}, ...(Array.isArray(c.providers) ? { providers: c.providers } : {}) } };
  } catch { return { ok: false, error: `the gateway at ${base} did not answer /mod-config with JSON (a login page means a Cloudflare Access token is missing or wrong)` }; }
}

/** True for the rejection of a request the person stopped: it is passed on, never answered or retried. */
export function isAbort(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null;
  return e?.name === "AbortError" || (typeof e?.message === "string" && /\babort(ed)?\b/i.test(e.message));
}

type FetchEvent = { url: string; init?: { headers?: Record<string, string>; body?: unknown; compress?: unknown; socketPath?: string; auth?: string; method?: string } };

export type RouteContext = {
  isRouted: (id: string) => boolean;
  /** Null while nobody is signed in and no key is set. */
  remote: Remote | null;
  /** The gateway's base URL, for messages. */
  base: string;
  view: GatewayView;
};

/**
 * The http.fetch decision for one model request, with `send` standing for the
 * hook's `next`: a request for a gateway model goes to the gateway, without the
 * Claude login; a Claude hand-back the gateway's config names is re-sent as the
 * original request with the model swapped; every failure to reach the gateway is a
 * loud error, never a request to Claude; everything else goes on to Anthropic,
 * less any gateway model's thinking.
 */
export async function routeFetch<E extends FetchEvent>(e: E, ctx: RouteContext, send: (e: E) => Promise<any>, log: (m: string) => void = () => {}): Promise<any> {
  const body = e.init?.body;
  if (typeof body !== "string") return send(e);
  const path = messagesPath(e.url);
  if (!path) return send(e);
  const model = topModel(body);
  if (!model || !ctx.isRouted(model)) {
    const clean = anthropicBody(body);
    return send(clean === body ? e : { ...e, init: { ...e.init, body: clean } });
  }
  if (!ctx.remote) return errorValue(503, `lasso: ${model} is served by the gateway at ${ctx.base}, and this session is not signed in to it. Run /lasso login. Nothing was sent to Claude.`);

  const { compress: _c, socketPath: _s, auth: _a, ...init } = e.init ?? {};
  const to = { ...e, url: `${ctx.remote.base}${path}`, init: { ...init, headers: { ...gatewayHeaders(e.init?.headers), ...ctx.remote.headers }, body } };
  let res: any;
  try {
    res = await send(to);
  } catch (err) {
    if (isAbort(err)) throw err;
    return errorValue(503, `lasso: the gateway at ${ctx.base} is not answering (${(err as Error)?.message ?? err}). Nothing was sent to Claude.`);
  }
  if (!res || !("value" in res) || !res.value) {
    return errorValue(503, `lasso: the request to the gateway at ${ctx.base} was refused (${res && "deny" in res ? res.deny : "no answer"}). Nothing was sent to Claude.`);
  }
  const v = res.value as { status: number; headers: Record<string, string> };
  if (v.status === 0) return errorValue(503, `lasso: the gateway at ${ctx.base} did not answer. Nothing was sent to Claude.`);
  const claude = v.headers?.[FALLBACK_HEADER];
  if (!claude) return res;
  // The gateway's own chain reached a Claude entry. Serve it only if the gateway's
  // config, as this session read it, names that Claude model for this id.
  if (!ctx.view.claudeFallbacks[model]?.includes(claude)) {
    return errorValue(503, `lasso: the gateway handed ${model} to Claude model ${claude}, which its fallback chain for ${model} does not name; refused`);
  }
  log(`${model} fell back to Claude (${claude})`);
  return send({ ...e, init: { ...e.init, body: claudeBody(body, claude, v.headers[EFFORT_HEADER] ?? null) } });
}

/** What a routed request's answer says of its failure, or null for a success. */
export function failureIn(res: any): { status: number; message: string } | null {
  if (!res || !("value" in res) || !res.value) return { status: 0, message: res && typeof res.deny === "string" ? res.deny : "" };
  const v = res.value as { status: number; text?: string };
  if (v.status >= 200 && v.status < 400) return null;
  return { status: v.status, message: typeof v.text === "string" ? v.text.slice(0, 500) : "" };
}

/** The same answer, telling the engine not to retry it: the chain moves on instead. */
export function unretried(res: any): any {
  if (!res?.value) return res;
  return { ...res, value: { ...res.value, headers: { ...(res.value.headers ?? {}), "x-should-retry": "false" } } };
}

/**
 * A request for the small/fast model, sent down its chain (its own model first,
 * then the profile's `fast` fallbacks): each model once, in order, moving on for
 * the failures a step's chain moves on for.
 * The last model's answer stands whatever it is, so the engine's own retries apply to it.
 */
export async function fastFetch<E extends FetchEvent>(e: E, chain: readonly string[], ctx: RouteContext, send: (e: E) => Promise<any>, log: (m: string) => void = () => {}): Promise<any> {
  const body = e.init?.body as string;
  for (let i = 0; ; i++) {
    const isLast = i >= chain.length - 1;
    // The first is the request as it came: its own model is never replaced.
    const to = i === 0 ? e : { ...e, init: { ...e.init, body: swapModel(body, chain[i]!) } };
    let res: any;
    try {
      res = await routeFetch(to, ctx, send, log);
    } catch (err) {
      if (isLast || isAbort(err)) throw err;
      continue;
    }
    const f = failureIn(res);
    if (!f || isLast || !classify(f).fallThrough) return res;
  }
}
