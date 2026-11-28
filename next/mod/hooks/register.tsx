// lasso: model profiles with fallback chains, subagents on other models, and
// lasso's channel tools kept in front.
//
// ~/.config/lasso/models.json names the gateway, the profiles, the one in force and
// the agents; the lasso server reads and writes the same file. A profile gives the
// main loop, the subagents and the small/fast model each an ordered chain of
// fallbacks. A step asks the model the engine was about to ask, untouched; when
// that request fails in a way another model could survive, the same step is asked
// of the next in the chain (`turn.step`), and the next turn starts from the
// session's own model again. LASSO_MODEL_PROFILE picks the profile per session.
//
// Every model request the engine sends passes `http.fetch`. One whose model is a
// gateway id (deepseek/deepseek-v4-flash, ...) goes to the gateway instead of
// Anthropic, without the Claude login; every other goes on as it came.
import { atom, read, update } from "claude-code";
import type { EngineInterface, Register } from "claude-code";
import { bodyWithNote, noteApplies, withNote } from "./skillsnote";
import type { Auth, Edit, FileView, PaneState, Provider } from "../types";
import { type Fetch, PRESETS, call, loadProviders, matching, modelKey, pollDevice, startDevice } from "./account";
import { type Attempt, type Failure, chainFor, classify, fallbackChain, sameModel, walk } from "./chain";
import {
  type Config, type Followed, DEFAULT_FILE, EMPTY_CONFIG, EMPTY_PROFILE, HOSTED_GATEWAY, defaultDescription, followedProfile, namedModels, parseConfig,
  serialize, validModel, validName, withActive, withAgent, withoutAgent,
} from "./config";
import {
  type GatewayView, type Remote, type RouteContext, EMPTY_VIEW, agentSpec, errorValue, failureIn, fastFetch, isAbort, isGatewayShaped,
  messagesPath, parseGatewayView, routeFetch, routes, topModel, unretried,
} from "./route";

const PANE = "lasso";
const COMMAND = "lasso";
const TITLE = "Lasso models";
const NO_FILE: FileView = { path: "", error: null, active: "", follows: "", profiles: {}, agents: [] };
const INITIAL: PaneState = { auth: { kind: "signed-out", base: HOSTED_GATEWAY }, file: NO_FILE, providers: null, busy: null, error: null, notice: null, edit: null };
const pane = atom({ plugin: "lasso", key: "pane" } as const, INITIAL);

// ---- what the module holds between hooks (a reload starts these over; the file,
// the store and $.state bring them back at session.start)

let options: Record<string, unknown> = {};
let config: Config = EMPTY_CONFIG;
let named: string[] = [];
let configPath = "";
let configStamp = "";
let configError: string | null = null;
const warned = new Set<string>();

let view: GatewayView = EMPTY_VIEW;
let viewAt = 0;
/** The gateway's base URL: LASSO_GATEWAY_URL, else the file's. */
let base = HOSTED_GATEWAY;
let envBase: string | null = null;
/** A key from the settings or the environment: it wins over a signed-in account. */
let fixedKey: string | null = null;
let accessHeaders: Record<string, string> = {};
let account: { key: string; email: string | null } | null = null;
let remote: Remote | null = null;
let devicePoll: { cancel: () => void } | null = null;
/** Model ids the environment names as the small/fast model. */
let fastIds: string[] = [];

/** Where each turn's chain stands: a step that fell back keeps the rest of its turn there. */
const turns = new Map<string, { index: number }>();
/** LASSO_MODEL_PROFILE as this session has it, and the profile that follows from it and the file. */
let envProfile: string | undefined;
let followed: Followed = { name: "", profile: EMPTY_PROFILE, source: "file", problem: null };
/** Steps in flight per model id asked, and how many of them have a model left to fall to. */
const inflight = new Map<string, { steps: number; canFall: number; main: number }>();
const failures: (Failure & { model: string; at: number })[] = [];
let stoppedAt = 0;
let isNoteShown = false;

/** The model the main loop's turn is on now, for the skills note; "" from its turn.start to its first request. */
let mainModel = "";

const accountKey = (b: string) => `account:${b}`;
const viewKey = (b: string) => `view:${b}`;
const host = (b: string) => b.replace(/^https?:\/\//, "");
const message = (e: unknown) => (e as Error)?.message ?? String(e);

const keyInUse = () => fixedKey ?? account?.key ?? null;
/** A gateway of one's own behind Cloudflare Access may take the Access token alone. */
const credentialed = () => keyInUse() !== null || Object.keys(accessHeaders).length > 0;
const isRouted = (id: string) => routes(id, named, view);
const needsGateway = () => named.some(isGatewayShaped);
const routeContext = (): RouteContext => ({ isRouted, remote, base, view });
const isFastModel = (id: string) => fastIds.includes(id) || /haiku/i.test(id);

function stepFor(model: string): { steps: number; canFall: number; main: number } | null {
  for (const [entry, s] of inflight) if (sameModel(entry, model)) return s;
  return null;
}

function useKey() {
  const key = keyInUse();
  remote = credentialed() ? { base, headers: { ...accessHeaders, ...(key ? { authorization: `Bearer ${key}` } : {}) } } : null;
}

function httpFetch($: EngineInterface): Fetch {
  return async (url, init) => {
    const r = await $.http.fetch(url, { method: init.method, headers: { ...accessHeaders, ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }) });
    return { status: r.status, text: r.text };
  };
}

function setPane($: EngineInterface, fn: (s: PaneState) => PaneState): Promise<void> {
  return update($, pane, fn).then(() => {}, () => {});
}

function fileView(): FileView {
  return {
    path: configPath,
    error: configError,
    active: config.active,
    follows: followsText(),
    profiles: config.profiles,
    agents: config.agents.map(a => ({ name: a.name, model: a.model, description: a.description })),
  };
}

function authNow(): Auth {
  if (fixedKey || Object.keys(accessHeaders).length) return { kind: "key", base };
  return account ? { kind: "signed-in", base, email: account.email } : { kind: "signed-out", base };
}

/** The status line when no fallback note is up: how to sign in, when the file needs the gateway. */
function restStatus(): string | undefined {
  return needsGateway() && !credentialed() ? `sign in with /${COMMAND} login` : undefined;
}

/** Which profile this session follows, and why, in words. */
function followsText(): string {
  if (followed.source === "environment") {
    return followed.name ? `profile ${followed.name} (LASSO_MODEL_PROFILE)` : `no profile (LASSO_MODEL_PROFILE=${(envProfile ?? "").trim()})`;
  }
  return followed.name ? `profile ${followed.name} (the file's active one)` : "no profile (the file names none in force)";
}

/** Reads LASSO_MODEL_PROFILE and settles the profile this session follows; an unknown name is logged once. */
async function followProfile($: EngineInterface) {
  envProfile = await $.env.get("LASSO_MODEL_PROFILE").catch(() => undefined);
  followed = followedProfile(config, envProfile);
  if (followed.problem && !warned.has(followed.problem)) { warned.add(followed.problem); $.ui.log(followed.problem); }
}

// ---- models.json

async function resolveConfigPath($: EngineInterface): Promise<string> {
  const explicit = await $.env.get("LASSO_MODELS_CONFIG");
  if (explicit) return explicit;
  const xdg = await $.env.get("XDG_CONFIG_HOME");
  const home = await $.env.get("HOME");
  return `${xdg || `${home}/.config`}/lasso/models.json`;
}

async function registerAgents($: EngineInterface) {
  for (const a of config.agents) {
    try {
      await $.agent.register(agentSpec(a, view) as Parameters<EngineInterface["agent"]["register"]>[0]);
    } catch (e) {
      $.ui.log(`agent ${a.name} not registered: ${message(e)}`);
    }
  }
}

/** The gateway in force changed (the file's URL, or the first load): its saved sign-in and view. */
async function useGateway($: EngineInterface, force = false) {
  const b = envBase ?? config.gateway.url;
  if (b !== base || force) {
    base = b;
    devicePoll?.cancel();
    devicePoll = null;
    account = ((await $.store.get(accountKey(base)).catch(() => undefined)) as typeof account) ?? null;
    view = ((await $.store.get(viewKey(base)).catch(() => undefined)) as GatewayView | undefined) ?? EMPTY_VIEW;
    viewAt = 0;
  }
  useKey();
}

/**
 * Reads models.json when it changed since the last read (one stat otherwise), and
 * creates it, mode 600, when it is missing. A file that does not parse leaves the
 * last good one in force. Resolves true when a new config took effect.
 */
async function loadConfig($: EngineInterface, force = false): Promise<boolean> {
  if (!configPath) configPath = await resolveConfigPath($);
  const fail = async (error: string) => {
    if (error !== configError) $.ui.log(`${error}${config === EMPTY_CONFIG ? "" : " (keeping the previous config)"}`);
    configError = error;
    await setPane($, s => ({ ...s, file: fileView() }));
    return false;
  };
  let stat: { mtimeMs: number; size: number } | null = null;
  try { stat = await $.fs.stat(configPath); } catch {}
  if (!stat) {
    try {
      await $.fs.write(configPath, serialize(DEFAULT_FILE));
      await $.process.run(["chmod", "600", configPath]).catch(() => {});
      stat = await $.fs.stat(configPath);
    } catch (e) {
      return fail(`cannot create ${configPath}: ${message(e)}`);
    }
  }
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  if (!force && stamp === configStamp) return false;
  configStamp = stamp;
  let text: string;
  try { text = await $.fs.read(configPath); } catch (e) { return fail(`cannot read ${configPath}: ${message(e)}`); }
  const p = parseConfig(text);
  if (!p.ok) return fail(`${configPath}: ${p.error}`);
  configError = null;
  config = p.config;
  named = namedModels(config);
  await followProfile($);
  for (const w of p.warnings) if (!warned.has(w)) { warned.add(w); $.ui.log(`${configPath}: ${w}`); }
  await useGateway($);
  await registerAgents($);
  await setPane($, s => ({ ...s, file: fileView(), auth: s.auth.kind === "device" && s.auth.base === base ? s.auth : authNow() }));
  return true;
}

/** One edit of models.json: the file read afresh, changed, written, and loaded. */
async function editConfig($: EngineInterface, what: string, change: (raw: Record<string, unknown>) => Record<string, unknown>): Promise<string | null> {
  try {
    const p = parseConfig(await $.fs.read(configPath));
    if (!p.ok) throw new Error(p.error);
    await $.fs.write(configPath, serialize(change(p.raw)));
    await loadConfig($, true);
    await setPane($, s => ({ ...s, edit: null, error: null, notice: what }));
    return null;
  } catch (e) {
    const error = `${configPath} not changed: ${message(e)}`;
    await setPane($, s => ({ ...s, error }));
    return error;
  }
}

// ---- the gateway: what it reports of the account, signing in and out

async function refreshView($: EngineInterface, force = false) {
  if (!remote) return;
  const now = Date.now();
  if (!force && now - viewAt < 60_000) return;
  viewAt = now;
  const r = remote;
  let p: ReturnType<typeof parseGatewayView>;
  let status = 0;
  try {
    const res = await $.http.fetch(`${r.base}/mod-config`, { method: "GET", headers: r.headers });
    status = res.status;
    p = parseGatewayView(r.base, res);
  } catch (e) {
    p = { ok: false, error: `the gateway at ${r.base} is not answering (${message(e)})` };
  }
  if (r.base !== base) return;
  if (!p.ok) {
    if (status === 401 && account && !fixedKey) await signedOut($, "Your sign-in to the gateway ended (the key was revoked). Sign in again.");
    else if (force) $.ui.log(`${p.error}`);
    return;
  }
  if (JSON.stringify(p.view) === JSON.stringify(view)) return;
  view = p.view;
  await $.store.set(viewKey(base), view).catch(() => {});
  await registerAgents($);
}

async function reloadProviders($: EngineInterface) {
  const key = keyInUse();
  if (!key) return;
  const r = await loadProviders(httpFetch($), base, key);
  if (!r.ok) {
    if (r.status === 401 && account && !fixedKey) return signedOut($, "Your sign-in to the gateway ended. Sign in again.");
    await setPane($, s => ({ ...s, error: r.error }));
    return;
  }
  await setPane($, s => ({ ...s, providers: r.data }));
}

async function signedOut($: EngineInterface, why: string | null) {
  account = null;
  await $.store.delete(accountKey(base)).catch(() => {});
  await $.store.delete(viewKey(base)).catch(() => {});
  view = EMPTY_VIEW;
  useKey();
  if (!isNoteShown) $.ui.status(restStatus());
  await setPane($, s => ({ ...s, auth: authNow(), providers: null, busy: null, edit: null, notice: null, error: why }));
}

async function clientName($: EngineInterface) {
  const name = (await $.env.get("HOSTNAME").catch(() => undefined)) || "";
  return name ? `Claude Code on ${name}` : "Claude Code";
}

/** Starts a device sign-in; the poll carries on in the background. */
async function signIn($: EngineInterface): Promise<{ url: string; userCode: string } | { error: string }> {
  const b = base;
  devicePoll?.cancel();
  const d = await startDevice(httpFetch($), b, await clientName($));
  if ("error" in d) {
    await setPane($, s => ({ ...s, error: d.error }));
    return d;
  }
  await setPane($, s => ({ ...s, auth: { kind: "device", base: b, userCode: d.userCode, url: d.url, expiresAt: d.expiresAt }, error: null, notice: null }));
  let interval = d.intervalMs;
  const tick = async () => {
    devicePoll = null;
    if (b !== base) return;
    if (Date.now() > d.expiresAt) {
      await setPane($, s => ({ ...s, auth: authNow(), error: "The sign-in code expired. Start again." }));
      return;
    }
    const p = await pollDevice(httpFetch($), b, d.deviceCode);
    if (p.kind === "pending") {
      if (p.intervalMs) interval = Math.max(interval, p.intervalMs);
      devicePoll = $.clock.after(interval, () => { void tick(); });
      return;
    }
    if (p.kind === "failed") {
      await setPane($, s => ({ ...s, auth: authNow(), error: p.message }));
      return;
    }
    account = { key: p.apiKey, email: p.email };
    await $.store.set(accountKey(b), account).catch(() => {});
    useKey();
    if (!isNoteShown) $.ui.status(restStatus());
    $.ui.toast(`Signed in to the gateway${p.email ? ` as ${p.email}` : ""}`);
    await setPane($, s => ({ ...s, auth: authNow(), error: null }));
    await refreshView($, true).catch(() => {});
    await reloadProviders($);
  };
  devicePoll = $.clock.after(interval, () => { void tick(); });
  return { url: d.url, userCode: d.userCode };
}

async function signOut($: EngineInterface) {
  devicePoll?.cancel();
  devicePoll = null;
  if (account) await call(httpFetch($), base, account.key, "DELETE", "/keys/current").catch(() => {});
  await signedOut($, null);
}

/** One change to the gateway's providers: busy while it runs, then the pane and the view reloaded. */
async function change($: EngineInterface, what: string, method: string, path: string, body: unknown, after: Edit = null) {
  const key = keyInUse();
  if (!key) return;
  await setPane($, s => ({ ...s, busy: what, error: null, notice: null }));
  const r = await call<unknown>(httpFetch($), base, key, method, path, body);
  if (!r.ok) {
    await setPane($, s => ({ ...s, busy: null, error: r.error }));
    return;
  }
  await reloadProviders($);
  await refreshView($, true).catch(() => {});
  await setPane($, s => ({ ...s, busy: null, edit: after, notice: `${what}: done` }));
}

async function fetchModels($: EngineInterface, d: Extract<Edit, { kind: "provider-new" }>) {
  const key = keyInUse();
  if (!key) return;
  await setPane($, s => ({ ...s, busy: "Fetching the models", error: null }));
  const r = await call<{ ok: boolean; models: string[]; error?: string }>(httpFetch($), base, key, "POST", "/providers/test", { api: d.api, baseUrl: d.baseUrl, apiKey: d.apiKey.trim() });
  const err = !r.ok ? r.error : r.data.ok ? null : (r.data.error ?? "the provider refused");
  await setPane($, s => ({
    ...s, busy: null, error: err,
    edit: s.edit?.kind === "provider-new" ? { ...s.edit, available: r.ok && r.data.ok ? r.data.models.sort() : s.edit.available } : s.edit,
  }));
}

async function saveProvider($: EngineInterface, d: Extract<Edit, { kind: "provider-new" }>) {
  const models = d.picked.map(id => ({ key: modelKey(id), upstreamId: id }));
  const name = d.name.trim();
  // The provider's API key goes to the gateway, which stores it; the mod keeps no copy.
  await change($, `Provider ${name} added`, "POST", "/providers", { name, api: d.api, baseUrl: d.baseUrl.trim(), apiKey: d.apiKey.trim(), models });
}

async function saveAgent($: EngineInterface, d: Extract<Edit, { kind: "agent" }>) {
  const name = d.name.trim();
  const model = d.model.trim();
  if (!validName(name)) return setPane($, s => ({ ...s, error: "An agent's name is lowercase letters, digits and hyphens." }));
  if (!validModel(model)) return setPane($, s => ({ ...s, error: "Give the agent a model id." }));
  if (d.original !== name && config.agents.some(a => a.name === name)) return setPane($, s => ({ ...s, error: `There is already an agent named ${name}.` }));
  await editConfig($, `Agent ${name} saved`, raw => withAgent(raw, { name, model, description: d.description.trim() }, d.original ?? undefined));
}

async function switchProfile($: EngineInterface, name: string): Promise<string | null> {
  if (!config.profiles[name]) return `no profile named ${name} in ${configPath}`;
  return editConfig($, `Profile ${name} is in force`, raw => withActive(raw, name));
}

// ---- describing where things stand, for the command's text

const chainText = (c: readonly string[]) => (c.length ? c.join(" → ") : "no fallbacks");

function statusText(a: Auth, model: string): string {
  const gateway =
    a.kind === "signed-out" ? `not signed in to ${host(a.base)}${needsGateway() ? ` (run /${COMMAND} login)` : ""}`
    : a.kind === "device" ? `waiting for you to approve code ${a.userCode} at ${a.url}`
    : a.kind === "signed-in" ? `signed in to ${host(a.base)}${a.email ? ` as ${a.email}` : ""}`
    : `using a gateway key for ${host(a.base)}`;
  const p = followed.profile;
  const order = model ? fallbackChain(model, p.session) : [];
  const lines = [
    `${gateway[0]!.toUpperCase()}${gateway.slice(1)}.`,
    `This session follows ${followsText()}.`,
    ...(followed.name ? [`Fallbacks: session ${chainText(p.session)}; subagents ${chainText(p.subagent)}; small/fast ${chainText(p.fast)}.`] : []),
    model ? (order.length > 1 ? `On ${model}, a failed request falls back to ${order.slice(1).join(" → ")}.` : `On ${model}, a failed request has no fallback.`) : "",
    config.agents.length ? `Agents: ${config.agents.map(x => `lasso:${x.name} (${x.model})`).join(", ")}.` : "No agents.",
    model ? `Skills note: ${isRouted(model) ? "in this session's system prompt (its model is served by the gateway)" : "not in this session's system prompt (its model is Anthropic's); added on a turn that falls back to a gateway model"}.` : "",
    `Configured in ${configPath}.`,
  ];
  if (configError) lines.push(`Problem: ${configError}`);
  if (followed.problem) lines.push(`Problem: ${followed.problem}`);
  return lines.filter(Boolean).join("\n");
}

// ---- the hooks

async function onSessionStart($: EngineInterface, e: any, next: any) {
  try {
    const setting = typeof options.gatewayKey === "string" && options.gatewayKey.trim() ? options.gatewayKey.trim() : null;
    const url = ((await $.env.get("LASSO_GATEWAY_URL")) || "").trim();
    envBase = /^https?:\/\/[^/\s]+/.test(url) ? url.replace(/\/+$/, "") : null;
    fixedKey = (await $.env.get("LASSO_GATEWAY_KEY")) || setting;
    const id = await $.env.get("LASSO_GATEWAY_ACCESS_ID");
    const secret = await $.env.get("LASSO_GATEWAY_ACCESS_SECRET");
    accessHeaders = id && secret ? { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret } : {};
    fastIds = [await $.env.get("ANTHROPIC_SMALL_FAST_MODEL"), await $.env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL")].filter((x): x is string => !!x);
    configPath = "";
    configStamp = "";
    await loadConfig($, true);
    await followProfile($);
    await useGateway($, true);
    await registerAgents($);
    await setPane($, s => ({ ...s, file: fileView(), auth: authNow(), busy: null, error: null }));
  } catch (err) { $.ui.log(`${message(err)}`); }

  await $.command.register({ name: COMMAND, description: "Model profiles and fallbacks, agents on other models, and the gateway sign-in (login, logout, status, profile <name>)" }).catch(() => {});

  isNoteShown = false;
  const rest = restStatus();
  if (rest) {
    $.ui.status(rest);
    // The file asks for the gateway and nobody is signed in: show the pane once, unasked.
    if (!(await $.store.get("introduced").catch(() => true))) {
      await $.store.set("introduced", true).catch(() => {});
      void $.ui.open({ id: PANE, title: TITLE }).catch(() => {});
    }
  } else {
    void refreshView($, true).catch(() => {});
  }
  return next(e);
}

async function onCommand($: EngineInterface, run: any) {
  await loadConfig($).catch(() => {});
  const s = await read($, pane);
  const model = await $.session.model().catch(() => "");
  const [verb = "", arg = ""] = String(run.args ?? "").trim().split(/\s+/);
  switch (verb.toLowerCase()) {
    case "login": case "signin": case "sign-in": {
      if (s.auth.kind === "key") return { text: statusText(s.auth, model) };
      const r = await signIn($);
      if ("error" in r) return { text: r.error };
      void $.ui.open({ id: PANE, title: TITLE }).catch(() => {});
      return { text: `To sign in, open ${r.url} and approve the code ${r.userCode}. New to the gateway? The same page creates your account. Claude Code picks the sign-in up on its own.` };
    }
    case "logout": case "signout": case "sign-out":
      await signOut($);
      return { text: "Signed out; this machine's gateway key is revoked." };
    case "status":
      return { text: statusText(s.auth, model) };
    case "profile": {
      const names = Object.keys(config.profiles).join(", ") || "none";
      if (!arg) return { text: `This session follows ${followsText()}. The file's active profile is ${config.active || "(none)"}. Profiles: ${names}.` };
      const error = await switchProfile($, arg);
      if (error) return { text: error };
      return { text: followed.source === "environment"
        ? `Profile ${arg} is now the file's active one. This session does not follow it: LASSO_MODEL_PROFILE is set, and it follows ${followsText()}.`
        : `Profile ${arg} is in force from the next turn.` };
    }
  }
  void reloadProviders($).catch(() => {});
  const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE, focus: true }).catch(() => ({ isPlaced: false }));
  return { text: isPlaced ? "" : `${statusText(s.auth, model)}\nRun /${COMMAND} status, login, logout or profile <name>.` };
}

/** A `lasso:` agent the file no longer lists stays registered until the mod reloads; the model is not offered it. */
async function onAgentOffer($: EngineInterface, e: any, next: any) {
  if (typeof e.agent !== "string" || !e.agent.startsWith("lasso:")) return next(e);
  const name = e.agent.slice(6);
  return config.agents.some(a => a.name === name) ? next(e) : { isOffered: false };
}

/** A deferred channel tool is not called: lasso's (`mcp__parley__*`) stay in the prompt's own list. */
async function onToolDescribe($: EngineInterface, e: any, next: any) {
  const described = await next(e);
  return typeof e.tool === "string" && e.tool.startsWith("mcp__parley__") ? { ...described, isDeferred: false } : described;
}

/**
 * On a gateway model the system prompt ends with one note: load the skills that
 * cover a reply before sending it. A Claude model's prompt is left as it is. Read
 * per render, so a Claude session's turn that fell back to a gateway model has it.
 */
async function onPromptCompose($: EngineInterface, e: any, next: any) {
  const composed = await next(e);
  return { ...composed, sections: withNote(composed.sections, noteApplies(String(e.model), mainModel, isRouted)) };
}

async function onTurnStart($: EngineInterface, e: any, next: any) {
  try {
    if (e.agentId === undefined) {
      await loadConfig($);
      void refreshView($).catch(() => {});
      mainModel = "";
      // A fallback note lasts until the next turn, which starts from the first choice again.
      isNoteShown = false;
      $.ui.status(restStatus());
    }
  } catch (err) { $.ui.log(`${message(err)}`); }
  return next(e);
}

async function onTurnComplete($: EngineInterface, e: any, next: any) {
  turns.delete(e.turnId);
  return next(e);
}

async function onSessionStop($: EngineInterface, e: any, next: any) {
  stoppedAt = Date.now();
  return next(e);
}

/** One request of a step, counted while it is in flight so `http.fetch` knows it for a step's. */
async function* attempt(e: any, next: any, a: Attempt): AsyncGenerator<any, any> {
  if (e.agentId === undefined) mainModel = a.model;
  const f = inflight.get(a.model) ?? { steps: 0, canFall: 0, main: 0 };
  inflight.set(a.model, f);
  f.steps += 1;
  if (e.agentId === undefined) f.main += 1;
  if (a.canFall) f.canFall += 1;
  try {
    return yield* next(a.model === e.model ? e : { ...e, model: a.model });
  } finally {
    f.steps -= 1;
    if (e.agentId === undefined) f.main -= 1;
    if (a.canFall) f.canFall -= 1;
    if (f.steps <= 0) inflight.delete(a.model);
  }
}

async function* onTurnStep($: EngineInterface, e: any, next: any): AsyncGenerator<any, any> {
  // The step's own model is asked first, as the engine made the request; the profile only says where it falls.
  const chain = chainFor(followed.profile, e);
  if (chain.length <= 1) return yield* attempt(e, next, { model: e.model, canFall: false });
  const turn = turns.get(e.turnId) ?? { index: 0 };
  turns.set(e.turnId, turn);
  let startedAt = Date.now();
  return yield* walk<any, any>({
    chain,
    start: turn.index,
    send: a => { startedAt = Date.now(); return attempt(e, next, a); },
    isContent: c => c?.kind === "text" || c?.kind === "thinking" || c?.kind === "tool" || c?.kind === "input" || (c?.kind === "stop" && c.stopReason != null),
    isResponse: r => r != null && r.stopReason != null,
    failureOf: a => {
      for (let i = failures.length - 1; i >= 0; i--) {
        const f = failures[i]!;
        if (f.at >= startedAt && sameModel(a.model, f.model)) return failures.splice(i, 1)[0]!;
      }
      return null;
    },
    isAborted: () => next.signal?.aborted === true || stoppedAt >= startedAt,
    onFallback: (from, to, why, index) => {
      turn.index = index;
      isNoteShown = true;
      $.ui.status(`${e.agentId === undefined ? "" : "a subagent is "}on ${to} (${from} ${why})`);
    },
  });
}

function noteFailure(model: string, f: Failure) {
  failures.push({ ...f, model, at: Date.now() });
  if (failures.length > 50) failures.splice(0, failures.length - 50);
}

async function onHttpFetch($: EngineInterface, e: any, next: any) {
  if (next.origin?.plugin !== "engine") return next(e);
  const body = e.init?.body;
  const path = messagesPath(e.url);
  if (typeof body !== "string" || path === null) return next(e);
  const model = topModel(body);
  if (!model) return next(e);
  const ctx = routeContext();
  const send = (x: any) => next(x);
  const log = (m: string) => $.ui.log(`${m}`);
  const isCount = path.startsWith("/v1/messages/count_tokens");
  const step = isCount ? null : stepFor(model);
  if (!step && !isCount && isFastModel(model)) {
    const chain = fallbackChain(model, followed.profile.fast);
    if (chain.length > 1) return fastFetch(e, chain, ctx, send, log);
  }
  // The main loop's step, asked of a gateway model: its prompt was composed for the model
  // the engine meant to ask, so after a fallback the skills note is added here.
  if (step && step.main > 0 && isRouted(model)) {
    const noted = bodyWithNote(body);
    if (noted !== body) e = { ...e, init: { ...e.init, body: noted } };
  }
  let res: any;
  try {
    res = await routeFetch(e, ctx, send, log);
  } catch (err) {
    if (step && !isAbort(err)) noteFailure(model, { status: 0, message: message(err) });
    throw err;
  }
  if (!step) return res;
  const f = failureIn(res);
  if (!f) return res;
  noteFailure(model, f);
  // A model is left in the chain: the engine's own retries would only hold the step on this one.
  return step.canFall > 0 && classify(f).fallThrough ? unretried(res) : res;
}

/** The routing hook failed. A request for a gateway model must not slip through to Anthropic as is. */
async function onHttpFetchFailed($: EngineInterface, e: any, next: any) {
  if (next.called) return next(e);
  const body = e.init?.body;
  const model = typeof body === "string" && messagesPath(e.url) ? topModel(body) : null;
  return model && isRouted(model) ? errorValue(503, `lasso: the routing hook failed for ${model}; nothing was sent to Claude. Run claude --debug for the reason`) : next(e);
}

async function onPane($: EngineInterface, e: any) {
  const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e);
  const s = await read($, pane);
  const set = (fn: (x: PaneState) => PaneState) => { void update($, pane, fn); };
  const setEdit = <K extends NonNullable<Edit>["kind"]>(kind: K, patch: Partial<Extract<NonNullable<Edit>, { kind: K }>>) =>
    set(x => (x.edit?.kind === kind ? { ...x, edit: { ...x.edit, ...patch } as Edit } : x));
  const rows = e.viewport?.rows ?? 30;
  const a = s.auth;
  const f = s.file;
  const d = s.edit;

  const messages = (
    <Box flexDirection="column">
      {s.busy && <Text dimColor>{s.busy}…</Text>}
      {s.error && <Text color="error">{s.error}</Text>}
      {!s.error && s.notice && <Text color="success">{s.notice}</Text>}
    </Box>
  );
  const back = <Button key="back" onPress={() => set(x => ({ ...x, edit: null, error: null }))}>Cancel</Button>;

  if (a.kind === "device") {
    const mins = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 60_000));
    return (
      <Box flexDirection="column" gap={1}>
        <Text>Open this link and approve the code:</Text>
        <Link href={a.url} />
        <Text bold size="title" mono>{a.userCode}</Text>
        <Text dimColor>Waiting for you to approve it (the code lasts {mins} more minute{mins === 1 ? "" : "s"}).</Text>
        <Box><Button key="cancel-sign-in" onPress={() => { devicePoll?.cancel(); devicePoll = null; set(x => ({ ...x, auth: authNow() })); }}>Cancel</Button></Box>
        {messages}
      </Box>
    );
  }

  if (d?.kind === "agent") {
    const models = (s.providers ?? []).flatMap(p => p.models.map(m => m.id));
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>{d.original ? `Agent ${d.original}` : "New agent"}</Text>
        <Input key="agent-name" label="Name " value={d.name} onInput={(v: string) => setEdit("agent", { name: v })} onSubmit={(v: string) => setEdit("agent", { name: v })} />
        <Input key="agent-model" label="Model " placeholder="deepseek/deepseek-v4-flash, or a Claude model id" value={d.model} onInput={(v: string) => setEdit("agent", { model: v })} onSubmit={(v: string) => setEdit("agent", { model: v })} />
        {models.length > 0 && <Select key="agent-model-pick" label="From the gateway " value={models.includes(d.model) ? d.model : models[0]} options={models.map(m => ({ value: m }))} onSelect={(v: string) => setEdit("agent", { model: v, ...(d.description.trim() === defaultDescription(d.model) ? { description: defaultDescription(v) } : {}) })} />}
        <Input key="agent-description" label="When to use it " rows={3} value={d.description} onInput={(v: string) => setEdit("agent", { description: v })} onSubmit={(v: string) => setEdit("agent", { description: v })} />
        <Box flexDirection="row" gap={1}>
          <Button key="agent-save" variant="primary" onPress={() => { void saveAgent($, d); }}>{d.original ? "Save" : "Add agent"}</Button>
          {d.original && <Button key="agent-delete" onPress={() => { void editConfig($, `Agent ${d.original} deleted`, raw => withoutAgent(raw, d.original!)); }}>Delete</Button>}
          {back}
        </Box>
        {messages}
      </Box>
    );
  }

  if (d?.kind === "provider-new") {
    const shown = d.available ? matching(d.available, d.filter, Math.max(4, Math.min(12, rows - 22))) : [];
    const preset = PRESETS.find(p => p.id === d.preset);
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>Add a provider</Text>
        <Select key="provider-preset" label="Provider " value={d.preset} options={PRESETS.map(p => ({ value: p.id, label: p.label }))}
          onSelect={(v: string) => { const p = PRESETS.find(x => x.id === v)!; setEdit("provider-new", { preset: v, name: p.name, api: p.api, baseUrl: p.baseUrl, available: null, picked: [] }); }} />
        {preset?.id === "custom" ? (
          <Box flexDirection="column" gap={1}>
            <Input key="provider-name" label="Name " placeholder="lowercase, used in model ids" value={d.name} onInput={(v: string) => setEdit("provider-new", { name: v })} onSubmit={(v: string) => setEdit("provider-new", { name: v })} />
            <Select key="provider-api" label="API " value={d.api} options={[{ value: "openai-completions", label: "OpenAI chat completions" }, { value: "anthropic-messages", label: "Anthropic messages" }]} onSelect={(v: string) => setEdit("provider-new", { api: v as typeof d.api })} />
            <Input key="provider-url" label="Base URL " placeholder="https://…/v1" value={d.baseUrl} onInput={(v: string) => setEdit("provider-new", { baseUrl: v })} onSubmit={(v: string) => setEdit("provider-new", { baseUrl: v })} />
          </Box>
        ) : <Text dimColor>{d.baseUrl}</Text>}
        <Input key="provider-key" label="API key " placeholder="paste it; the gateway stores it encrypted, this mod keeps no copy" value={d.apiKey}
          onInput={(v: string) => setEdit("provider-new", { apiKey: v })} onSubmit={(v: string) => { setEdit("provider-new", { apiKey: v }); void fetchModels($, { ...d, apiKey: v }); }} />
        <Box><Button key="provider-fetch" onPress={() => { void fetchModels($, d); }}>{d.available ? "Fetch the models again" : "Check the key and list its models"}</Button></Box>
        {d.available && (
          <Box flexDirection="column">
            <Input key="provider-filter" label="Find a model " placeholder={`${d.available.length} available`} value={d.filter} onInput={(v: string) => setEdit("provider-new", { filter: v })} onSubmit={(v: string) => setEdit("provider-new", { filter: v })} />
            {shown.map(id => {
              const picked = d.picked.includes(id);
              return <Button key={`pick:${id}`} plain dimColor={!picked} onPress={() => setEdit("provider-new", { picked: picked ? d.picked.filter(x => x !== id) : [...d.picked, id] })}>{picked ? "[x]" : "[ ]"} {id}</Button>;
            })}
          </Box>
        )}
        <Input key="provider-add-model" label="Or add a model id " placeholder="as the provider names it; Enter adds it" value=""
          onSubmit={(v: string) => { const id = v.trim(); if (id && !d.picked.includes(id)) setEdit("provider-new", { picked: [...d.picked, id] }); }} />
        <Text dimColor>{d.picked.length ? `Chosen: ${d.picked.join(", ")}` : "Choose at least one model."}</Text>
        <Box flexDirection="row" gap={1}>
          <Button key="provider-save" variant="primary" onPress={() => { void saveProvider($, d); }}>Add provider</Button>
          {back}
        </Box>
        {messages}
      </Box>
    );
  }

  if (d?.kind === "provider") {
    const p = s.providers?.find(x => x.id === d.id);
    if (!p) return <Box flexDirection="column">{back}</Box>;
    const here: Edit = { kind: "provider", id: p.id, add: "" };
    const current = p.models.map(m => ({ key: m.key }));
    const patchModels = (keys: { key: string; upstreamId?: string }[], what: string) => void change($, what, "PATCH", `/providers/${p.id}`, { models: keys }, here);
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>{p.name}</Text>
        <Text dimColor>{p.baseUrl} · key …{p.keyLast4}</Text>
        <Box flexDirection="column">
          {p.models.slice(0, Math.max(5, rows - 16)).map(m => (
            <Button key={`model:${m.id}`} plain dimColor onPress={() => { if (p.models.length > 1) patchModels(current.filter(x => x.key !== m.key), `Removed ${m.id}`); }}>× {m.id}</Button>
          ))}
        </Box>
        <Input key="provider-more" label="Add a model id " placeholder="Enter adds it" value={d.add} onInput={(v: string) => setEdit("provider", { add: v })}
          onSubmit={(v: string) => { const id = v.trim(); if (id) patchModels([...current, { key: modelKey(id), upstreamId: id }], `Added ${p.name}/${modelKey(id)}`); }} />
        <Input key="provider-new-key" label="Replace the API key " placeholder="Enter sends it to the gateway" value=""
          onSubmit={(v: string) => { if (v.trim()) void change($, `${p.name}'s key replaced`, "PATCH", `/providers/${p.id}`, { apiKey: v.trim() }, here); }} />
        <Box flexDirection="row" gap={1}>
          <Button key="provider-delete" onPress={() => { void change($, `Provider ${p.name} deleted`, "DELETE", `/providers/${p.id}`, undefined); }}>Delete provider</Button>
          <Button key="back" onPress={() => set(x => ({ ...x, edit: null, error: null }))}>Back</Button>
        </Box>
        {messages}
      </Box>
    );
  }

  // The overview: the profile in force, the agents, the gateway.
  const names = Object.keys(f.profiles);
  const p = f.profiles[f.active] ?? { session: [], subagent: [], fast: [] };
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text bold>Profile</Text>
        {names.length > 0
          ? <Select key="profile" label="Active in the file " value={f.active || names[0]} options={names.map(n => ({ value: n }))} onSelect={(v: string) => { void switchProfile($, v); }} />
          : <Text dimColor>None yet. A profile gives the session, its subagents and the small/fast model each a chain of models to fall back to.</Text>}
        {f.active !== "" && <Text dimColor>Session falls back to: {chainText(p.session)}</Text>}
        {f.active !== "" && <Text dimColor>Subagents fall back to: {chainText(p.subagent)}</Text>}
        {f.active !== "" && <Text dimColor>Small/fast falls back to: {chainText(p.fast)}</Text>}
        <Text dimColor>This session follows {f.follows}.</Text>
      </Box>
      <Box flexDirection="column">
        <Text bold>Agents</Text>
        {f.agents.length === 0 && <Text dimColor>None yet. An agent is a subagent type Claude can start, on a model you choose.</Text>}
        {f.agents.map(x => (
          <Button key={`agent:${x.name}`} plain onPress={() => set(y => ({ ...y, edit: { kind: "agent", original: x.name, name: x.name, model: x.model, description: x.description }, error: null, notice: null }))}>
            lasso:{x.name} <Text dimColor>{x.model}</Text>
          </Button>
        ))}
        <Button key="add-agent" plain hotkey="a" dimColor onPress={() => {
          const model = s.providers?.[0]?.models[0]?.id ?? "";
          let name = "worker";
          for (let i = 2; f.agents.some(x => x.name === name); i++) name = `worker-${i}`;
          set(y => ({ ...y, edit: { kind: "agent", original: null, name, model, description: defaultDescription(model) }, error: null, notice: null }));
        }}>+ New agent</Button>
      </Box>
      <Box flexDirection="column">
        <Text bold>Gateway</Text>
        <Box flexDirection="row" gap={2}>
          <Text dimColor>{a.kind === "signed-in" ? `${a.email ?? "Signed in"} · ${host(a.base)}` : a.kind === "key" ? `Gateway key · ${host(a.base)}` : `Not signed in · ${host(a.base)}`}</Text>
          {a.kind === "signed-out" && <Button key="sign-in" variant="primary" hotkey="s" onPress={() => { void signIn($); }}>Sign in</Button>}
          {a.kind !== "signed-out" && <Button key="refresh" plain hotkey="r" dimColor onPress={() => { void reloadProviders($); }}>Refresh</Button>}
          {a.kind === "signed-in" && <Button key="sign-out" plain dimColor onPress={() => { void signOut($); }}>Sign out</Button>}
        </Box>
        {a.kind === "signed-out" && <Text dimColor>The gateway serves the models that are not Claude's (ids like deepseek/deepseek-v4-flash) from your own providers' API keys. New here? The sign-in link creates your account.</Text>}
        {a.kind !== "signed-out" && (s.providers ?? []).map(x => (
          <Button key={`provider:${x.id}`} plain onPress={() => set(y => ({ ...y, edit: { kind: "provider", id: x.id, add: "" }, error: null, notice: null }))}>
            {x.name} <Text dimColor>{x.models.length} model{x.models.length === 1 ? "" : "s"}</Text>
          </Button>
        ))}
        {a.kind !== "signed-out" && s.providers?.length === 0 && <Text dimColor>No providers yet. Add one with an API key from OpenRouter, OpenAI, DeepSeek, Moonshot…</Text>}
        {a.kind !== "signed-out" && <Button key="add-provider" plain hotkey="p" dimColor onPress={() => {
          const first = PRESETS[0]!;
          set(x => ({ ...x, error: null, notice: null, edit: { kind: "provider-new", preset: first.id, name: first.name, api: first.api, baseUrl: first.baseUrl, apiKey: "", available: null, filter: "", picked: [] } }));
        }}>+ Add a provider</Button>}
      </Box>
      <Text dimColor>{f.path}</Text>
      {f.error && <Text color="error">{f.error}</Text>}
      {messages}
    </Box>
  );
}

export const register: Register = (on, opts) => {
  options = (opts ?? {}) as Record<string, unknown>;
  on("session.start", onSessionStart);
  on("command.run", { command: COMMAND }, onCommand);
  on("agent.offer", onAgentOffer);
  on("tool.describe", { tool: /^mcp__parley__/ }, onToolDescribe);
  on("prompt.compose", onPromptCompose);
  on("turn.start", onTurnStart);
  on("turn.step", onTurnStep);
  on("turn.complete", onTurnComplete);
  on("session.stop", onSessionStop);
  on("http.fetch", onHttpFetch).catch(onHttpFetchFailed);
  on("ui.render", { component: "Pane", requestId: PANE }, onPane);
};
