// Screenshots of the deployed lasso (https://$LASSO_DOMAIN), so an agent can
// see what it shipped: the sandbox's headless Chrome, signed in through Access
// with the verify service token (scripts/verify-token.ts), which reaches the
// sandbox only as environment of this one command. Settings from deploy.env.
//
//   bun scripts/live-shots.ts [--scheme light] [--sizes 1440x900] name:/path …   → packages/ui/shots/live/
import { main, mustIsb, run, sandboxEnv } from "../infra/src/checkout.ts"
import { loadDeployEnv, need, withSecrets } from "../infra/src/deploy-env.ts"

main(async () => {
  loadDeployEnv()
  need("LASSO_DOMAIN", "LASSO_VERIFY_CLIENT_ID", "LASSO_VERIFY_CLIENT_SECRET")
  process.env.CF_ACCESS_CLIENT_ID = process.env.LASSO_VERIFY_CLIENT_ID
  process.env.CF_ACCESS_CLIENT_SECRET = process.env.LASSO_VERIFY_CLIENT_SECRET
  await mustIsb(["up", "-d"], { quiet: true })
  const shots = process.argv.slice(2)
  const argv = withSecrets([
    "isb",
    "exec",
    "-e",
    "CF_ACCESS_CLIENT_ID",
    "-e",
    "CF_ACCESS_CLIENT_SECRET",
    "-w",
    "/home/dev/lasso/packages/ui",
    "dev",
    "--",
    "bun",
    "scripts/shots.ts",
    "--base",
    process.env.LASSO_LIVE_URL || `https://${process.env.LASSO_DOMAIN}`,
    "--out",
    "shots/live",
    ...(shots.length > 0 ? shots : ["now:/now"]),
  ])
  // isb with its sandbox named, under `op run` when a setting is a reference.
  return run(argv, { env: sandboxEnv() })
})
