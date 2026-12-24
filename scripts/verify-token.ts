// Makes the Cloudflare Access service token an agent's headless browser uses
// to load the deployed throne (scripts/live-shots.ts), once: the token, kept in
// 1Password as op://$THRONE_VERIFY_VAULT/throne-verify-token/{CLIENT_ID,CLIENT_SECRET}
// (point THRONE_VERIFY_CLIENT_ID and _SECRET in deploy.env at those), and a
// policy on throne's Access app (THRONE_ACCESS_APP_ID) admitting it. throne itself
// admits it only while its client id is in THRONE_ACCESS_SERVICE_TOKENS (the
// service's env file). The secret is never printed. Running it again changes nothing.
//
//   bun scripts/verify-token.ts
//
// It runs itself again under `op run`, which resolves deploy.env's references.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { main, run } from "../infra/src/checkout.ts"
import { loadDeployEnv, need } from "../infra/src/deploy-env.ts"
import "../infra/src/former-name.ts"

const NAME = "throne verify (agent headless browser)"
// A token made under the name this tool used before is kept as it is.
const EARLIER = "throne-next verify (agent headless browser)"

main(async () => {
  if (process.env.THRONE_VERIFY_TOKEN_RESOLVED !== "1") {
    loadDeployEnv()
    need(
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_ACCOUNT_ID",
      "THRONE_ACCESS_APP_ID",
      "THRONE_VERIFY_VAULT",
    )
    return run(["op", "run", "--", "bun", import.meta.path], {
      env: { THRONE_VERIFY_TOKEN_RESOLVED: "1" },
    })
  }
  const {
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: account,
    THRONE_ACCESS_APP_ID: app,
  } = process.env
  const vault = process.env.THRONE_VERIFY_VAULT!
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/access`
  const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    if (!response.ok)
      throw new Error(`Cloudflare ${init.method ?? "GET"} ${path}: HTTP ${response.status}`)
    return (await response.json()) as { result: any }
  }

  let id: string | undefined = (await api("/service_tokens")).result.find(
    (t: { name: string }) => t.name === NAME || t.name === EARLIER,
  )?.id
  if (id === undefined) {
    const made = (
      await api("/service_tokens", { method: "POST", body: { name: NAME, duration: "8760h" } })
    ).result
    id = made.id as string
    // Straight from the API into 1Password through a template in RAM (0600,
    // removed at once), never through argv or the terminal.
    const dir = mkdtempSync(
      join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`, "verify-token."),
    )
    const template = join(dir, "item.json")
    try {
      writeFileSync(
        template,
        JSON.stringify({
          title: "throne-verify-token",
          category: "API_CREDENTIAL",
          fields: [
            { id: "client_id", label: "CLIENT_ID", type: "CONCEALED", value: made.client_id },
            {
              id: "client_secret",
              label: "CLIENT_SECRET",
              type: "CONCEALED",
              value: made.client_secret,
            },
          ],
        }),
        { mode: 0o600 },
      )
      const code = await run(["op", "item", "create", "--vault", vault, "--template", template], {
        quiet: true,
      })
      if (code !== 0) throw new Error("op item create failed")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log("made the service token")
  }
  const policies: Array<any> = (await api(`/apps/${app}`)).result.policies ?? []
  const admitted = policies.some((p) =>
    (p.include ?? []).some((i: any) => i?.service_token?.token_id === id),
  )
  if (!admitted) {
    await api(`/apps/${app}/policies`, {
      method: "POST",
      body: {
        name: "throne verify token",
        decision: "non_identity",
        include: [{ service_token: { token_id: id } }],
      },
    })
    console.log("admitted it on the Throne app")
  }
  console.log("service token ready")
})
