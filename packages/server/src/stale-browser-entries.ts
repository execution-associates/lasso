// Throne 10.37 and earlier wrote chrome-devtools-mcp servers into a bot's
// .mcp.json, pointed at its /cdp/b/ addresses, which nothing answers. They are
// taken out as the bot starts. Kept for one release, then delete this file.
import type { BotFolder } from "./folder.ts"
import { readMcpFile, writeMcpFile } from "./provision.ts"

/** An entry throne wrote: `browser` or `browser-<id>` at one of its /cdp/b/ addresses. */
const thrones = (name: string, entry: Record<string, unknown> | undefined): boolean =>
  (name === "browser" || name.startsWith("browser-")) &&
  Array.isArray(entry?.args) &&
  (entry.args as Array<unknown>).some((one) => typeof one === "string" && one.includes("/cdp/b/"))

export async function removeStaleBrowserEntries(folder: BotFolder): Promise<void> {
  // A file that does not parse is left for its owner.
  const file = await readMcpFile(folder).catch(() => undefined)
  if (!file?.mcpServers) return
  const kept = Object.entries(file.mcpServers).filter(([name, entry]) => !thrones(name, entry))
  if (kept.length === Object.keys(file.mcpServers).length) return
  await writeMcpFile(folder, { ...file, mcpServers: Object.fromEntries(kept) })
}
