// Screenshots of the deployed throne (https://$THRONE_DOMAIN), so an agent can
// see what it shipped: the sandbox's headless Chrome, signed in through Access
// with the verify service token (scripts/verify-token.ts), which reaches the
// sandbox only as environment of this one command. Settings from deploy.env.
//
//   bun scripts/live-shots.ts [--scheme light] [--sizes 1440x900] name:/path …   → packages/ui/shots/live/
import {
  isbCommand,
  main,
  mustIsb,
  notInCloud,
  root,
  run,
  sandboxEnv,
} from "../infra/src/checkout.ts"
import { loadDeployEnv, need, withSecrets } from "../infra/src/deploy-env.ts"
import "../infra/src/former-name.ts"

main(async () => {
  notInCloud("live-shots", "the deployed throne's Access credentials")
  loadDeployEnv()
  need("THRONE_DOMAIN", "THRONE_VERIFY_CLIENT_ID", "THRONE_VERIFY_CLIENT_SECRET")
  process.env.CF_ACCESS_CLIENT_ID = process.env.THRONE_VERIFY_CLIENT_ID
  process.env.CF_ACCESS_CLIENT_SECRET = process.env.THRONE_VERIFY_CLIENT_SECRET
  await mustIsb(["up", "-d"], { quiet: true })
  const shots = process.argv.slice(2)
  const exec = [
    "exec",
    "-e",
    "CF_ACCESS_CLIENT_ID",
    "-e",
    "CF_ACCESS_CLIENT_SECRET",
    "-w",
    "/home/dev/throne/packages/ui",
    "dev",
    "--",
    "bun",
    "scripts/shots.ts",
    "--base",
    process.env.THRONE_LIVE_URL || `https://${process.env.THRONE_DOMAIN}`,
    "--out",
    "shots/live",
    ...(shots.length > 0 ? shots : ["now:/now"]),
  ]
  const argv = withSecrets(isbCommand(exec, root)!)
  // isb with its sandbox named, under `op run` when a setting is a reference.
  return run(argv, { env: sandboxEnv() })
})
