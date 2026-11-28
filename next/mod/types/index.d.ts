// The values the mod keeps in $.state (the pane draws from them). A contract names
// nothing outside it, so the shapes of hooks/config.ts and hooks/account.ts are
// repeated here.

export type Api = "openai-completions" | "anthropic-messages";
export type Model = { id: string; key: string; name: string; contextWindow: number; maxTokens: number };
export type Provider = { id: string; name: string; api: Api; baseUrl: string; keyLast4: string; models: Model[] };

export type Auth =
  /** A key from the settings or LASSO_GATEWAY_KEY, or a Cloudflare Access token alone. */
  | { kind: "key"; base: string }
  | { kind: "signed-out"; base: string }
  /** A device sign-in waiting for the person to approve it in a browser. */
  | { kind: "device"; base: string; userCode: string; url: string; expiresAt: number }
  | { kind: "signed-in"; base: string; email: string | null };

/** models.json as the mod last read it. */
export type FileView = {
  path: string;
  error: string | null;
  active: string;
  /** The profile this session follows and why, in words; differs from `active` under LASSO_MODEL_PROFILE. */
  follows: string;
  profiles: Record<string, { session: string[]; subagent: string[]; fast: string[] }>;
  agents: { name: string; model: string; description: string }[];
};

export type Edit =
  | null
  | { kind: "agent"; original: string | null; name: string; model: string; description: string }
  | { kind: "provider-new"; preset: string; name: string; api: Api; baseUrl: string; apiKey: string; available: string[] | null; filter: string; picked: string[] }
  | { kind: "provider"; id: string; add: string };

export type PaneState = {
  auth: Auth;
  file: FileView;
  providers: Provider[] | null;
  busy: string | null;
  error: string | null;
  notice: string | null;
  edit: Edit;
};

declare module "claude-code" {
  interface PluginState {
    lasso: { pane: PaneState };
  }
}
