// The programs an agent can run: Claude Code, and Oh My Pi (omp). Agents only:
// bots are Claude Code.

export type HarnessId = "claude" | "omp"

export interface Harness {
  readonly id: HarnessId
  readonly label: string
  /** Its thinking levels, cheapest first; none for a harness lasso does not set one for. */
  readonly effortLevels: ReadonlyArray<string>
  /** Models to offer: the host's own where it has them, else these. Any id may be typed. */
  readonly models: ReadonlyArray<string>
  /** A role alias (`@slow`) and the model it stands for, for the picker's hint. */
  readonly aliases: Readonly<Record<string, string>>
  readonly planMode: boolean
  readonly advisor: boolean
  /** omp's model presets on that machine (its config.yml modelPresets), in config order. */
  readonly presets: ReadonlyArray<string>
}

/**
 * omp's --thinking ladder: pi-catalog's levels plus "off" (no reasoning) and
 * "auto" (omp picks per turn), "auto" last so the ladder stays cheapest-first.
 */
export const ompEffortLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"]

/** For a host where omp has never run: exact provider/id selectors. */
export const ompFallbackModels = [
  "openai-codex/gpt-5.6-sol",
  "openai-codex/gpt-5.6-terra",
  "anthropic/claude-fable-5",
  "anthropic/claude-opus-5",
]

/** Claude Code's thinking efforts (`--effort`), as today's lasso offers them. */
export const claudeEffortLevels: ReadonlyArray<string> = ["low", "medium", "high", "xhigh", "max"]

/**
 * The prompt's border in lasso's Claude Code themes. light-ansi draws it in
 * white, which a light theme keeps as a fill a shade off its ground (a sent
 * prompt's band is painted with it), and a terminal does not lift a
 * box-drawing line's contrast as it does text, so it vanished: there it is the
 * terminal's red, following whichever lasso theme is showing. dark-ansi draws
 * it white too, flat on a dark ground: there it is Orange County AI's rust.
 */
export const promptBorders = {
  light: { promptBorder: "ansi:red", promptBorderShimmer: "ansi:redBright" },
  dark: { promptBorder: "#a23516", promptBorderShimmer: "#dc481f" },
} as const

/**
 * Claude Code's theme for one session in launch mode (claude-theme.ts), by the
 * scheme it is shown in: the ANSI variants paint with the terminal's own
 * colours, which are the lasso theme's. Without it Claude Code paints its own
 * (or a pinned custom) palette, and its dim text can vanish on the ground.
 * Never written to the person's ~/.claude settings: it rides this session's
 * --settings alone.
 *
 * With lasso's look written on the agent's machine (`look`, its folder there),
 * the session paints from the look's theme for the scheme, with its border.
 */
export const claudeSchemeArgs = (scheme: "light" | "dark", look?: string): ReadonlyArray<string> =>
  look
    ? [
        "--plugin-dir",
        look,
        "--settings",
        JSON.stringify({ theme: `custom:${claudeLook.name}:${scheme}` }),
      ]
    : ["--settings", JSON.stringify({ theme: `${scheme}-ansi` })]

/** Lasso's look for Claude Code in launch mode: a plugin holding a theme per scheme. */
export const claudeLook = {
  name: "lasso-look",
  files: {
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "lasso-look",
      version: "1.1.0",
      description: "Lasso's Claude Code themes, one per scheme.",
    }),
    "themes/light.json": JSON.stringify({
      name: "Lasso light",
      base: "light-ansi",
      overrides: promptBorders.light,
    }),
    "themes/dark.json": JSON.stringify({
      name: "Lasso dark",
      base: "dark-ansi",
      overrides: promptBorders.dark,
    }),
  },
} as const

export const claudeHarness: Harness = {
  id: "claude",
  label: "Claude Code",
  effortLevels: claudeEffortLevels,
  // Claude Code's own aliases; any model id may be typed.
  models: ["fable", "opus", "sonnet", "haiku"],
  aliases: {},
  planMode: false,
  advisor: false,
  presets: [],
}

/** The omp harness, its models from the host's omp config when there is one. */
export const ompHarness = (config: string | undefined): Harness => {
  const { models, aliases } =
    config === undefined ? { models: [], aliases: {} } : ompRoleModels(config)
  return {
    id: "omp",
    label: "Oh My Pi",
    effortLevels: ompEffortLevels,
    models: models.length > 0 ? models : ompFallbackModels,
    aliases: models.length > 0 ? aliases : {},
    planMode: true,
    advisor: true,
    presets: config === undefined ? [] : ompPresetNames(config),
  }
}

/** Whether a level is a rung on omp's ladder. */
export const ompEffortLevel = (level: string): boolean =>
  ompEffortLevels.includes(level.trim().toLowerCase())

/**
 * A role assignment as an `omp --model` value: a trailing ":<level>" that is
 * one of omp's levels is dropped (lasso has its own effort field), and any
 * other colon is part of the id (openrouter's "…:free").
 */
export const ompModelSelector = (raw: string): string => {
  const selector = raw.trim()
  const colon = selector.lastIndexOf(":")
  if (colon <= 0 || !ompEffortLevel(selector.slice(colon + 1))) return selector
  return selector.slice(0, colon).trim()
}

type Yaml = Record<string, unknown>

const mapping = (value: unknown): Array<[string, unknown]> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value as Yaml)
    : []

/**
 * The models a host's omp is configured to use, from its config.yml: each
 * named role's @alias first, in config order, then the concrete selectors
 * (roles, per-task-agent overrides, each fallback chain), deduplicated.
 * A file that does not parse gives nothing, and the fallback list stands in.
 */
export const ompRoleModels = (
  text: string,
): { models: ReadonlyArray<string>; aliases: Readonly<Record<string, string>> } => {
  let config: Yaml
  try {
    const parsed: unknown = Bun.YAML.parse(text)
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { models: [], aliases: {} }
    }
    config = parsed as Yaml
  } catch {
    return { models: [], aliases: {} }
  }
  const models: Array<string> = []
  const seen = new Set<string>()
  const aliases: Record<string, string> = {}
  const add = (raw: unknown): string => {
    if (typeof raw !== "string") return ""
    const selector = ompModelSelector(raw)
    // A wildcard ("google/*") matches models without naming one: not a selector.
    if (selector === "" || selector.includes("*")) return ""
    if (!seen.has(selector)) {
      seen.add(selector)
      models.push(selector)
    }
    return selector
  }
  for (const [role, value] of mapping(config.modelRoles)) {
    const selector = add(value)
    if (role.trim() !== "" && selector !== "") aliases[`@${role.trim()}`] = selector
  }
  for (const [, value] of mapping((config.task as Yaml | undefined)?.agentModelOverrides))
    add(value)
  for (const [, chain] of mapping((config.retry as Yaml | undefined)?.fallbackChains)) {
    if (Array.isArray(chain)) for (const one of chain) add(one)
    else add(chain)
  }
  return { models: [...Object.keys(aliases), ...models], aliases }
}

const parseYaml = (text: string | undefined): Yaml | undefined => {
  if (text === undefined || text.trim() === "") return undefined
  try {
    const parsed: unknown = Bun.YAML.parse(text)
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Yaml)
      : undefined
  } catch {
    return undefined
  }
}

const isMapping = (value: unknown): value is Yaml =>
  value !== null && typeof value === "object" && !Array.isArray(value)

/**
 * The model presets an omp config.yml defines, in config order: omp's named
 * snapshots of every role assignment plus a thinking level (`/modelpreset
 * save`). A null entry (how a higher layer hides one) is not a preset.
 */
export const ompPresetNames = (text: string | undefined): ReadonlyArray<string> =>
  mapping(parseYaml(text)?.modelPresets)
    .filter(([, preset]) => isMapping(preset))
    .map(([name]) => name)

/**
 * A preset as config-overlay keys, as today's lasso applies one (omppresets.go):
 * omp has no launch flag for a preset and `/modelpreset switch` WRITES the
 * person's config, so the preset rides this run's `--config` overlay instead.
 * It carries the preset's roles verbatim, a null for every role the global or
 * project config assigns and the preset leaves out (what a switch clears; a
 * null in an overlay is omp's "unset"), and its thinking level. A preset is
 * resolved whole from the project config first, then the global one, never
 * merged across them. `--model` and `--thinking` still win for the main
 * session. Throws when neither defines it, naming the ones that exist.
 */
export const ompPresetOverlay = (
  name: string,
  global: string | undefined,
  project?: string | undefined,
): Yaml => {
  const layers = [parseYaml(project), parseYaml(global)]
  const preset = layers
    .map((layer) => layer?.modelPresets)
    .map((presets) => (isMapping(presets) ? presets[name] : undefined))
    .find(isMapping)
  if (preset === undefined) {
    const defined = [...new Set([...ompPresetNames(project), ...ompPresetNames(global)])]
    throw new Error(
      defined.length === 0
        ? `omp model preset ${name} not found: that machine's omp config defines no presets`
        : `omp model preset ${name} not found (defined there: ${defined.join(", ")})`,
    )
  }
  const roles: Record<string, string | null> = {}
  for (const [role, selector] of mapping(preset.modelRoles)) {
    if (typeof selector === "string" && selector.trim() !== "") roles[role] = selector
  }
  for (const layer of [...layers].reverse()) {
    for (const [role] of mapping(layer?.modelRoles)) if (!(role in roles)) roles[role] = null
  }
  const thinking = preset.defaultThinkingLevel
  return {
    ...(Object.keys(roles).length > 0 ? { modelRoles: roles } : {}),
    ...(typeof thinking === "string" && thinking.trim() !== ""
      ? { defaultThinkingLevel: thinking }
      : {}),
  }
}

/**
 * One run's overlay as text: YAML's flow form (JSON is YAML), so a selector a
 * block scalar would misread (`@slow`, a bare `null`) is always quoted.
 */
export const ompOverlayText = (keys: Yaml, what: string): string =>
  `# lasso's omp overlay for this run: ${what}.\n${JSON.stringify(keys, null, 2)}\n`

/** The plan-mode overlay: omp has no flag for it, so `--config` merges this over the user's config for one run. */
export const ompPlanOverlay = `# lasso's omp overlay: start this session in plan mode (enabled gates defaultOnStartup).
plan:
  enabled: true
  defaultOnStartup: true
`

/**
 * What an agent with no mod is told about asking the person: the command
 * (`scripts/lasso-ask`, on its PATH where lasso is installed) and how the
 * answer comes back (ask-delivery.ts). Claude Code has the mod's note instead.
 */
export const askCommandNote = [
  "# Asking the person (lasso's Inbox)",
  "When something needs the person's judgement (a decision, an approval, a choice between real options, anything you would otherwise stop and wait in the terminal for), ask through lasso instead of waiting. Run this in a shell:",
  '  lasso-ask "<one clear question>" --why "<short context>" --option "<the answer you would pick>" --option "<another>" --label <tag>',
  "It prints the ask's id and returns at once: go on with other work. When they answer, lasso types one line into this terminal, as a message to you: `[lasso inbox] <ask_id> answered <choice> <text>` (choice `-` when they wrote their own words), or `[lasso inbox] <ask_id> dismissed` / `expired`. Act on it once; a line for an ask you have already acted on is a repeat. Dismissed means no.",
  "Before you end a turn that leaves a decision or a go-ahead with the person, file it as an ask. `lasso-ask withdraw <ask_id>` takes one back when they answered some other way; `lasso-ask --help` has the rest. Never put secrets in an ask.",
].join("\n")

export interface OmpLaunch {
  readonly prompt: string
  /** Appended to omp's system prompt (--append-system-prompt): what lasso tells an agent it runs. */
  readonly note?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly advisor?: boolean | undefined
  /** A config overlay to merge for this run (plan mode), as a path on the agent's machine. */
  readonly overlay?: string | undefined
  /** Extra CLI flags (splitArgs), before the prompt. */
  readonly extra?: ReadonlyArray<string> | undefined
}

/**
 * omp's argv for an agent: --yolo (omp's
 * skip-permissions; lasso's worktrees are isolated already), the overlay
 * first, then the model, thinking, advisor and lasso's note, and the prompt after "--" so
 * no value-taking flag swallows it.
 */
/**
 * Extra CLI flags as a person types them (the new-agent form's Advanced), split
 * into words as a shell would: whitespace separates, '…' and "…" keep spaces,
 * a backslash escapes one character. Nothing is expanded: the words go to the
 * CLI as argv, never through a shell. Throws on an unclosed quote or a line break.
 */
export const splitArgs = (text: string): ReadonlyArray<string> => {
  if (/[\r\n\0]/.test(text)) throw new Error("extra CLI args are one line")
  const words: Array<string> = []
  let word = ""
  let started = false
  let quote: "'" | '"' | null = null
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!
    if (quote !== null) {
      if (char === quote) quote = null
      else if (char === "\\" && quote === '"' && at + 1 < text.length) word += text[(at += 1)]
      else word += char
    } else if (char === "'" || char === '"') {
      quote = char
      started = true
    } else if (char === "\\" && at + 1 < text.length) {
      word += text[(at += 1)]
      started = true
    } else if (/\s/.test(char)) {
      if (started) words.push(word)
      word = ""
      started = false
    } else {
      word += char
      started = true
    }
  }
  if (quote !== null) throw new Error("extra CLI args: a quote is not closed")
  if (started) words.push(word)
  if (words.length > 64 || words.some((one) => one.length > 1000)) {
    throw new Error("extra CLI args: at most 64, each under 1000 characters")
  }
  return words
}

export const ompArgv = (launch: OmpLaunch): ReadonlyArray<string> => {
  const argv = ["omp", "--yolo"]
  if (launch.overlay) argv.push("--config", launch.overlay)
  const model = launch.model?.trim()
  if (model) argv.push("--model", model)
  const effort = launch.effort?.trim()
  if (effort) argv.push("--thinking", effort)
  if (launch.advisor) argv.push("--advisor")
  if (launch.note) argv.push("--append-system-prompt", launch.note)
  if (launch.extra) argv.push(...launch.extra)
  if (launch.prompt !== "") argv.push("--", launch.prompt)
  return argv
}

/** One model omp can run on a machine, as the new-agent dialog lists it. */
export interface OmpCatalogModel {
  /** What `omp --model` takes. */
  readonly selector: string
  readonly name: string
  readonly provider: string
  /** Tokens; 0 when omp does not say. */
  readonly contextWindow: number
}

/**
 * `omp models --json` ({"models": […]}) as the dialog's rows: the chat models
 * that have a selector, in omp's own order (grouped by provider). Throws when
 * what omp printed is not that.
 */
export const parseOmpCatalog = (text: string): ReadonlyArray<OmpCatalogModel> => {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    throw new Error("omp models --json did not print JSON (is this omp too old for --json?)")
  }
  const models = (doc as { readonly models?: unknown } | null)?.models
  if (!Array.isArray(models)) throw new Error("omp models --json listed no models")
  const textOf = (value: unknown) => (typeof value === "string" ? value : "")
  return models.flatMap((one: Record<string, unknown> | null) => {
    const selector = textOf(one?.selector)
    const kind = textOf(one?.kind)
    if (selector === "" || (kind !== "" && kind !== "chat")) return []
    return [
      {
        selector,
        name: textOf(one?.name),
        provider: textOf(one?.provider),
        contextWindow: typeof one?.contextWindow === "number" ? one.contextWindow : 0,
      },
    ]
  })
}
