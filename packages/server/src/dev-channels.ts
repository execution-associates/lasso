// Development channels: MCP servers that push events into a Claude Code
// session (`--dangerously-load-development-channels`). Bots launch with them,
// and an agent whose labels name them resumes with them; both need the warning
// Claude Code opens for them answered.

/** The flag that loads development channels. */
export const devChannelFlag = "--dangerously-load-development-channels"

/** An entry as Claude Code takes it: `server:<name>` or `plugin:<name>@<marketplace>`. */
const entryRule =
  /^(?:server:[A-Za-z0-9][A-Za-z0-9_.-]{0,63}|plugin:[A-Za-z0-9][A-Za-z0-9_.-]{0,63}@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/

export const validChannelEntry = (entry: string): boolean => entryRule.test(entry)

/**
 * The flag once per entry, in its `=` form. The flag is variadic: in its
 * spaced form it swallows every word after it that is not a flag, such as a
 * prompt, and Claude Code exits with "entries must be tagged".
 */
export const devChannelArgs = (entries: ReadonlyArray<string>): ReadonlyArray<string> =>
  entries.map((entry) => `${devChannelFlag}=${entry}`)

/**
 * Answers the warning loading a development channel opens. It reports no
 * status to herdr-core and waits for Enter with "I am using this for local
 * development" selected. Only ever called for a terminal throne itself started
 * with channels; it gives up once the session is past the warning or after
 * `tries` reads.
 */
export async function confirmDevChannels(
  read: (address: string) => Promise<string>,
  keys: (address: string, keys: ReadonlyArray<string>) => Promise<void>,
  address: string,
  { tries = 20, every = 1000 }: { tries?: number; every?: number } = {},
): Promise<void> {
  for (let attempt = 0; attempt < tries; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, every))
    const screen = await read(address).catch(() => "")
    if (screen.includes("I am using this for local development")) {
      await keys(address, ["enter"]).catch(() => undefined)
      return
    }
    if (screen.includes("Channels (experimental)")) return
  }
}

/** An agent's channels, as throne launched it: a JSON list of entries. */
export const devChannelsLabel = "throne.devChannels"
/** The MCP config file an agent was launched with for its channels. */
export const mcpConfigLabel = "throne.mcpConfig"

/** Claude Code's flags for an agent's channels and its extra MCP config file. */
export const channelArgs = (
  entries: ReadonlyArray<string>,
  mcpConfig: string | undefined,
): ReadonlyArray<string> => [
  ...(mcpConfig ? [`--mcp-config=${mcpConfig}`] : []),
  ...devChannelArgs(entries),
]

/** The channels and config file an agent's labels say it was launched with. */
export function channelsFromLabels(labels: Readonly<Record<string, string>>): {
  entries: ReadonlyArray<string>
  mcpConfig: string | undefined
} {
  let entries: ReadonlyArray<string> = []
  try {
    const list: unknown = JSON.parse(labels[devChannelsLabel] ?? "[]")
    if (Array.isArray(list)) entries = list.filter((one) => typeof one === "string")
  } catch {
    // A label throne did not write: no channels.
  }
  return { entries: entries.filter(validChannelEntry), mcpConfig: labels[mcpConfigLabel] }
}
