// How a Claude Code session on lasso's model gateway runs its permission
// checks. Auto mode's check runs on Anthropic's server as part of each model
// request (the `safeguards` request field and the `safeguard_results` of the
// answer). A model the gateway translates for another provider (Codex, an
// OpenAI-format API) never reaches that server, so the check cannot come
// back, and Claude Code says so in a dialog that holds the first checked
// action until someone presses Enter, which from lasso's phone UI nobody can.
//
// Until Claude Code's own built-in check ends (2027-02-16), such a session
// keeps auto mode and is told not to ask the server: the built-in check runs
// on the session's own model through the gateway, with no dialog. From then
// on auto mode would ask before, or refuse, every checked action (refuse for
// subagents), so the session starts in accept edits mode instead, whose
// prompts are ordinary permission dialogs that lasso answers.
//
// A model on an Anthropic-format provider is passed through untouched,
// header, field and results, so its session is left as it is.
import type { Database } from "bun:sqlite"
import type { Provider } from "@lasso/protocol"
import { codexName } from "./llm/codex.ts"
import { listProviders } from "./llm/providers.ts"

/** When Claude Code stops running its built-in auto mode check for gateway sessions. */
export const builtInCheckEndsMs = Date.UTC(2027, 1, 16)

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
  readonly env: Readonly<Record<string, string>>
  /** Flags for `claude`, before any `--resume`. */
  readonly args: ReadonlyArray<string>
}

const none: GatewayMode = { env: {}, args: [] }

/**
 * What a session on lasso's gateway starts with so no auto mode dialog holds
 * it: nothing for a pass-through model, nor where the launch already picks a
 * permission mode (plan mode).
 */
export function gatewayMode(options: {
  readonly translated: boolean
  readonly nowMs: number
  readonly modeChosen: boolean
}): GatewayMode {
  if (!options.translated) return none
  if (options.nowMs < builtInCheckEndsMs)
    return { env: { CLAUDE_CODE_AUTO_MODE_SERVER: "0" }, args: [] }
  return options.modeChosen ? none : { env: {}, args: ["--permission-mode", "acceptEdits"] }
}

/** The mode for a session whose environment is `env`: on the gateway at `gatewayUrl`, or not. */
export function gatewayModeFor(
  db: Database,
  env: Readonly<Record<string, string>>,
  gatewayUrl: string | undefined,
  options: { readonly nowMs?: number; readonly modeChosen?: boolean } = {},
): GatewayMode {
  const model = env.ANTHROPIC_MODEL
  if (gatewayUrl === undefined || env.ANTHROPIC_BASE_URL !== gatewayUrl || !model) return none
  return gatewayMode({
    translated: translatedModel(listProviders(db), model),
    nowMs: options.nowMs ?? Date.now(),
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
