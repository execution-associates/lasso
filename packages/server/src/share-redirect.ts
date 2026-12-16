import type { Db } from "@lasso/chat-server/pg"
import { digest } from "./share-edge.ts"
import type { CfAccounts, CloudflareApi } from "./cf-accounts.ts"
import { publicHostname } from "./cloudflare.ts"
import { settingValue } from "./server-settings.ts"

export async function shareOrigin(db: Db) {
  return publicHostname({
    LASSO_PUBLIC_HOSTNAME: (await settingValue(db, "LASSO_PUBLIC_HOSTNAME")) || undefined,
    LASSO_HOSTNAMES: await settingValue(db, "LASSO_HOSTNAMES"),
  })
}

const phase = "http_request_dynamic_redirect"
type Rule = { id: string; ref: string; expression: string }
type Ruleset = { id: string; rules?: Rule[] }
const expression = (origin: string) =>
  `(http.host eq "${origin}" and starts_with(http.request.uri.path, "/share/") and len(http.request.uri.path) ge 43)`

async function entrypoint(cf: CloudflareApi, root: string) {
  try {
    return await cf.request<Ruleset>(`${root}/phases/${phase}/entrypoint`)
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 404) return
    throw error
  }
}

async function ensure(cf: CloudflareApi, zone: string, origin: string, host: string, ref: string) {
  const root = `/zones/${zone}/rulesets`
  const set = await entrypoint(cf, root)
  const rule = {
    ref,
    enabled: true,
    expression: expression(origin),
    action: "redirect",
    action_parameters: {
      from_value: {
        status_code: 302,
        preserve_query_string: false,
        target_url: {
          expression: `concat("https://${host}/", substring(http.request.uri.path, 7, 43), "/")`,
        },
      },
    },
  }
  // Ruleset mutations return the whole ruleset. An adopted rule may retain
  // its original ref even when the rest of the PATCH succeeds.
  let updated: Ruleset
  let id: string | undefined
  if (!set) {
    updated = await cf.request(root, "POST", {
      name: "Single Redirects",
      kind: "zone",
      phase,
      rules: [rule],
    })
  } else {
    id = (
      set.rules?.find((r) => r.ref === ref) ??
      set.rules?.find((r) => r.expression === rule.expression)
    )?.id
    const path = `${root}/${set.id}/rules`
    updated = id
      ? await cf.request(`${path}/${id}`, "PATCH", rule)
      : await cf.request(path, "POST", rule)
  }
  return updated.rules?.find(
    (r) => (id ? r.id === id : r.ref === ref) && r.expression === rule.expression,
  )?.id
}

export async function setupRedirect(
  db: Db,
  cf: CloudflareApi,
  account: string,
  origin: string,
  host: string,
  install: string,
  zones: { name: string; id: string; redirects: boolean }[],
) {
  const zone = zones
    .filter((z) => origin === z.name || origin.endsWith("." + z.name))
    .toSorted((a, b) => b.name.length - a.name.length)[0]
  // A fixed /share/<uuid> prefix can route to only one shared host. Keep
  // issued links working when a second host is set up in the same account.
  const prior = await db.get<{ host: string }>(
    "SELECT host FROM share_redirects WHERE origin=?",
    origin,
  )
  if (prior && prior.host !== host) return
  if (prior) await db.run("UPDATE share_redirects SET ready=false WHERE origin=?", origin)
  if (!zone?.redirects) return
  const ref = `lasso_share_${install}_${digest(origin).slice(0, 16)}`
  let ruleId
  try {
    ruleId = await ensure(cf, zone.id, origin, host, ref)
  } catch {
    // Redirects are optional. In particular, token policies may be unreadable.
    return
  }
  if (!ruleId) return
  await db.run(
    `INSERT INTO share_redirects(origin,host,account,zone_id,ref,rule_id,ready) VALUES (?,?,?,?,?,?,true)
    ON CONFLICT(origin) DO UPDATE SET zone_id=excluded.zone_id,ref=excluded.ref,rule_id=excluded.rule_id,ready=true`,
    origin,
    host,
    account,
    zone.id,
    ref,
    ruleId,
  )
}

export async function removeRedirects(db: Db, accounts: CfAccounts, account: string) {
  const rows = await db.all<{
    zone_id: string
    ref: string
    origin: string
    rule_id: string | null
  }>("SELECT zone_id,ref,origin,rule_id FROM share_redirects WHERE account=?", account)
  const warnings: string[] = []
  for (const row of rows) {
    try {
      const cf = await accounts.api(account)
      const root = `/zones/${row.zone_id}/rulesets`
      const set = await entrypoint(cf, root)
      const rule = set?.rules?.find((r) => (row.rule_id ? r.id === row.rule_id : r.ref === row.ref))
      if (!set || !rule) continue
      if (rule.expression === expression(row.origin)) {
        await cf.request(`${root}/${set.id}/rules/${rule.id}`, "DELETE")
        continue
      }
    } catch {
      // A revoked token or unavailable zone must not prevent local removal.
    }
    warnings.push(
      `Could not remove Cloudflare Single Redirect ${row.rule_id ?? row.ref} for ${row.origin}/share/ (zone ${row.zone_id}). Review it in Cloudflare and delete it manually if appropriate.`,
    )
  }
  return warnings
}

export async function shortLinks(db: Db) {
  const origin = await shareOrigin(db)
  const route = origin
    ? await db.get<{ host: string; account: string }>(
        "SELECT host,account FROM share_redirects WHERE origin=? AND ready",
        origin,
      )
    : undefined
  return (r: { host: string; account: string; slug: string }) =>
    route &&
    route.host === r.host &&
    route.account === r.account &&
    r.host.startsWith("share.") &&
    r.slug.length === 36
      ? { shortUrl: `https://${origin}/share/${r.slug}` }
      : {}
}
