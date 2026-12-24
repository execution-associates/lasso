// throne's entry: a command on the command line runs here, before anything of
// the server loads, so `throne ask` and its links start at once; with no
// command it is the server (main.ts).
// A link to this binary named for one of its commands runs that command:
// `throne-ask` is `throne ask`, `throne-ask-wait` is `throne ask wait`. The name
// it was run by is process.argv0 (process.execPath resolves the link).
import { adoptFolders } from "./former-name.ts"
{
  const { linkCommand, runAsk, runAskWait } = await import("./ask-cli.ts")
  const link = linkCommand(process.argv0)
  if (link === "throne-ask") process.exit(await runAsk(process.argv.slice(2)))
  if (link === "throne-ask-wait") process.exit(await runAskWait(process.argv.slice(2)))
}

// Anything else on the command line is a mistake: starting the server for it
// would run a second throne on this user's state.
const command = process.argv[2]
if (
  command !== undefined &&
  !["--version", "version", "sdk-run", "tap", "llm", "secret", "ask", "mcp", "pane"].includes(
    command,
  )
) {
  console.error(
    `throne: unknown command ${JSON.stringify(command)}; run throne with no arguments for the server`,
  )
  process.exit(2)
}

if (process.argv[2] === "--version" || process.argv[2] === "version") {
  const { throneVersion } = await import("./version.ts")
  console.log(throneVersion)
  process.exit(0)
}

// `throne sdk-run <dir>`: an agent on the Claude Agent SDK (sdk/runner.ts), in
// its own terminal, never the server.
if (process.argv[2] === "sdk-run") {
  const { runSdkAgent } = await import("./sdk/runner.ts")
  process.exit(await runSdkAgent(process.argv[3] ?? ""))
}

// `throne secret …`: an agent's or a script's way to the secrets throne keeps
// for agents (secret-cli.ts, agent-secrets.ts), never the server.
if (process.argv[2] === "secret") {
  const { runSecretCli } = await import("./secret-cli.ts")
  process.exit(await runSecretCli(process.argv.slice(3)))
}

// `throne ask …` and `throne ask wait …`: an agent's or a bot's asks to the
// person, from any harness that can run a command (ask-cli.ts).
if (process.argv[2] === "ask") {
  const { runAsk, runAskWait } = await import("./ask-cli.ts")
  const args = process.argv.slice(3)
  process.exit(await (args[0] === "wait" ? runAskWait(args.slice(1)) : runAsk(args)))
}

// `throne mcp …`: a command line for an MCP server's tools, this throne's own
// /mcp unless told otherwise (mcp-cli.ts).
if (process.argv[2] === "mcp") {
  const { runMcpCli } = await import("./mcp-cli.ts")
  process.exit(await runMcpCli(process.argv.slice(3)))
}

// `throne pane …`: the panes skill's terminal canvas (mod/skills/panes), built in.
if (process.argv[2] === "pane") {
  const { runPane } = await import("../../../mod/skills/panes/src/pane.ts")
  await runPane(process.argv.slice(3))
}

// From here on it is one of throne's services: its folders are found first.
adoptFolders()

// `throne tap`: the proxy Claude Code agents go out through, so their Chats
// stream (tap-proxy.ts). Its own process, under its own unit.
if (process.argv[2] === "tap") {
  const { runTap } = await import("./tap-proxy.ts")
  await runTap()
}

// `throne llm`: the model gateway, its own process under its own unit
// (llm-service.ts), so a throne restart never cuts a model's reply.
if (process.argv[2] === "llm") {
  const { runLlm } = await import("./llm-service.ts")
  await runLlm()
}

await import("./main.ts")

export {}
