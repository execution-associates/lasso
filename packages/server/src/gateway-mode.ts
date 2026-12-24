// How a Claude Code session on throne's model gateway runs its permission
// checks. Auto mode's check runs on Anthropic's server as part of each model
// request (the `safeguards` request field and the `safeguard_results` of the
// answer). A model the gateway translates for another provider (Codex, an
// OpenAI-format API) never reaches that server, so the check cannot come
// back, and Claude Code says so in a dialog that holds the first checked
// action until someone presses Enter, which from throne's phone UI nobody can.
//
// Such a session starts in bypass permissions mode, as throne's bots do, so
// no check runs and nothing holds it. Claude Code ends its built-in check
// for gateway sessions on 2027-02-16 anyway, after which auto mode would ask
// before, or refuse, every checked action. A dialog that still opens (the
// person switching to auto mode) takes Enter or Esc from its card.
//
// A model on an Anthropic-format provider is passed through untouched,
// header, field and results, so its session is left as it is.
import type { Db } from "@throne/chat-server/pg"
import type { Provider } from "@throne/protocol"
import { codexName } from "./llm/codex.ts"
import { listProviders } from "./llm/providers.ts"

/**
 * Whether a gateway model is answered by a provider that does not speak
 * Anthropic's Messages API. A model whose provider is not found counts as
 * translated: only an Anthropic-format provider can carry the check.
 */
export function translatedModel(providers: ReadonlyArray<Provider>, id: string): boolean {
  const slash = id.indexOf("/")
  const name = slash > 0 ? id.slice(0, slash) : ""
  if (name === codexName) return true
  return providers.find((one) => one.name === name)?.api !== "anthropic"
}

export interface GatewayMode {
  /** Flags for `claude`, before any `--resume`. */
  readonly args: ReadonlyArray<string>
}

const none: GatewayMode = { args: [] }

/**
 * What a session on throne's gateway starts with so no auto mode dialog holds
 * it: nothing for a pass-through model, nor where the launch already picks a
 * permission mode (plan mode, which may exit into bypass).
 */
export function gatewayMode(options: {
  readonly translated: boolean
  readonly modeChosen: boolean
}): GatewayMode {
  if (!options.translated || options.modeChosen) return none
  return { args: ["--permission-mode", "bypassPermissions"] }
}

/**
 * The mode for a session whose environment is `env`: on one of the gateway's
 * addresses (throne's own /llm, or `throne llm`'s, llm-service.ts), or not.
 */
export async function gatewayModeFor(
  db: Db,
  env: Readonly<Record<string, string>>,
  gatewayUrls: ReadonlyArray<string>,
  options: { readonly modeChosen?: boolean } = {},
): Promise<GatewayMode> {
  const model = env.ANTHROPIC_MODEL
  const base = env.ANTHROPIC_BASE_URL
  if (base === undefined || !gatewayUrls.includes(base) || !model) return none
  return gatewayMode({
    translated: translatedModel(await listProviders(db), model),
    modeChosen: options.modeChosen ?? false,
  })
}

/** `argv` with the mode's flags after `claude`, unless it already names a permission mode. */
export function withGatewayArgs(
  argv: ReadonlyArray<string>,
  mode: GatewayMode,
): ReadonlyArray<string> {
  if (mode.args.length === 0) return argv
  if (argv.some((one) => one === "--permission-mode" || one === "--dangerously-skip-permissions"))
    return argv
  return [argv[0] ?? "claude", ...mode.args, ...argv.slice(1)]
}
