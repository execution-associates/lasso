// The values the mod keeps in $.state (the pane draws from them). A contract names
// nothing outside it, so the shapes of hooks/config.ts are repeated here.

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

/** The model gateway as the mod last asked it for its models. */
export type GatewayView = {
  url: string;
  /** Where the URL came from: `LASSO_GATEWAY_URL`, `models.json`, or `default`. */
  source: string;
  /** Null until the first check has come back. */
  answers: boolean | null;
  /** The `<provider>/<model>` ids it lists. */
  models: string[];
  error: string | null;
};

export type Edit =
  | null
  | { kind: "agent"; original: string | null; name: string; model: string; description: string }
  | { kind: "chain"; profile: string; which: "session" | "subagent" | "fast"; text: string };

export type PaneState = {
  file: FileView;
  gateway: GatewayView;
  error: string | null;
  notice: string | null;
  edit: Edit;
};

declare module "claude-code" {
  interface PluginState {
    lasso: { pane: PaneState };
  }
}
