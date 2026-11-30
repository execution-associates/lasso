// Handing a browser to an agent or a bot: its address as LASSO_BROWSER_URL,
// a line telling the session what that is, and, for a bot, a
// chrome-devtools-mcp server in its .mcp.json pointed at the same address.
// The tools run on the session's own machine, so a screenshot lands where the
// session can read it.
import type { BotFolder } from "./folder.ts"

/** The chrome-devtools-mcp a bot's .mcp.json runs when none is on PATH. */
export const devtoolsMcpPackage = "chrome-devtools-mcp@1.10.1"

/** The note a session gets with its browser. */
export const browserNote =
  "A Chromium is yours to drive at $LASSO_BROWSER_URL, a DevTools (CDP) address: its /json/version and /json/list answer, and its browser socket is $LASSO_BROWSER_URL/devtools/browser (chrome-devtools-mcp --wsEndpoint takes that; Playwright's connectOverCDP takes the address itself). Others may use the same browser: open a page of your own and close it when done. Keep the address out of what you write; it is a credential."

/**
 * What a Claude Code agent is told of lasso's browsers: each is its own MCP
 * server, `browser-<id>`, so the person can say "use macmini" in plain words.
 */
export const agentBrowsersNote = (ids: ReadonlyArray<string>, fallback: string): string =>
  `Lasso's browsers are yours to drive: ${ids.join(", ")}. Each is an MCP server named browser-<name> with chrome-devtools tools (mcp__browser-${fallback}__navigate_page, take_snapshot, click, take_screenshot, …). When told to use a browser by name, use that server's tools; when none is named, use browser-${fallback} (also at $LASSO_BROWSER_URL, a DevTools address; its socket is $LASSO_BROWSER_URL/devtools/browser). Others may use the same browsers: open a page of your own and close it when done. A browser's address is a credential: keep it out of what you write.`

/** One agent launch's browser servers, as `claude --mcp-config` reads them: `browser-<id>` each. */
export function agentBrowserConfig(
  browsers: ReadonlyArray<{ readonly id: string; readonly url: string }>,
  installed: string | null,
): { readonly mcpServers: Record<string, { command: string; args: ReadonlyArray<string> }> } {
  return {
    mcpServers: Object.fromEntries(
      browsers.map((one) => [`browser-${one.id}`, devtoolsServer(one.url, installed)]),
    ),
  }
}

/** How a bot's session starts chrome-devtools-mcp: the installed one, else npx. */
export function devtoolsServer(
  url: string,
  installed: string | null,
): { command: string; args: ReadonlyArray<string> } {
  // Its websocket, not --browserUrl: chrome-devtools-mcp asks /json/version
  // at the root of a --browserUrl, losing lasso's /cdp/b/<id>/<token> path.
  // lasso resolves the id-less devtools/browser to the browser's current socket.
  const socket = `${url.replace(/^http/, "ws").replace(/\/+$/, "")}/devtools/browser`
  const flags = ["--wsEndpoint", socket, "--no-usage-statistics", "--no-performance-crux"]
  return installed
    ? { command: installed, args: flags }
    : { command: "npx", args: ["-y", devtoolsMcpPackage, ...flags] }
}

interface McpFile {
  mcpServers?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}

/** An entry lasso wrote: chrome-devtools-mcp at one of lasso's /cdp/b/ addresses. */
const lassos = (entry: Record<string, unknown> | undefined): boolean =>
  Array.isArray(entry?.args) &&
  (entry.args as Array<unknown>).some((one) => typeof one === "string" && one.includes("/cdp/b/"))

/**
 * Writes a bot's browser servers into its .mcp.json: `browser` for the first,
 * `browser-<id>` for the rest, dropping those it no longer holds. An entry of
 * the same name that lasso did not write is the bot's own and stays; the
 * browser then takes `browser-<id>`.
 */
export async function writeBotBrowsers(
  folder: BotFolder,
  browsers: ReadonlyArray<{ readonly id: string; readonly url: string }>,
  installed: string | null,
): Promise<void> {
  let file: McpFile = {}
  try {
    const value: unknown = JSON.parse((await folder.read(".mcp.json")) ?? "{}")
    if (typeof value === "object" && value !== null) file = value as McpFile
  } catch {
    // A file that does not parse is left for its owner; lasso writes none over it.
    if ((await folder.read(".mcp.json")) !== undefined) return
  }
  const servers = { ...file.mcpServers }
  const before = JSON.stringify(servers)
  for (const [name, entry] of Object.entries(servers)) {
    if ((name === "browser" || name.startsWith("browser-")) && lassos(entry)) delete servers[name]
  }
  browsers.forEach((browser, index) => {
    const name = index === 0 && servers.browser === undefined ? "browser" : `browser-${browser.id}`
    if (servers[name] !== undefined) return
    servers[name] = { ...devtoolsServer(browser.url, installed) }
  })
  if (JSON.stringify(servers) === before) return
  await folder.write(
    ".mcp.json",
    `${JSON.stringify({ ...file, mcpServers: servers }, null, 2)}\n`,
    0o600,
  )
}
