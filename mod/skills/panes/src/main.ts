// The `pane` command for a machine without lasso installed (a remote machine
// the mod was handed to): `bun main.ts …`, or `node main.ts …` on Node 22.18 or
// newer, which strips the types itself. Where lasso is installed, `lasso pane …`
// runs the same code, built into its binary.
import { runPane } from "./pane.ts"

await runPane(process.argv.slice(2))
