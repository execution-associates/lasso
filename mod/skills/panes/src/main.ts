// The `pane` command for a machine without throne installed (a remote machine
// the mod was handed to): `bun main.ts …`, or `node main.ts …` on Node 22.18 or
// newer, which strips the types itself. Where throne is installed, `throne pane …`
// runs the same code, built into its binary.
import { runPane } from "./pane.ts"

await runPane(process.argv.slice(2))
