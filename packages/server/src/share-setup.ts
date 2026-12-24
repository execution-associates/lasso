import { FORMER_NAME, shareErrors } from "@throne/protocol"
import type { Db } from "@throne/chat-server/pg"
import { randomBytes } from "node:crypto"
import { CloudflareError, type CfAccounts } from "./cf-accounts.ts"
import { setupRedirect, shareOrigin } from "./share-redirect.ts"
import { readSecret } from "./secrets.ts"
import manifest from "../../share/dist/manifest.json"
import worker from "../../share/dist/worker.mjs" with { type: "text" }
export type Host = {
  host: string
  account: string
  zone: string
  sender: string | null
  slug: string | null
}
export async function accountKey(db: Db, id: string) {
  const name = "share-key:" + id
  const key = await readSecret(db, name)
  if (!key) throw Error(shareErrors.accountSetup)
  return key
}
export async function setup(
  db: Db,
  accounts: CfAccounts,
  account: string,
  host: string,
  slug: string | null,
) {
  const cf = await accounts.api(account),
    root = "/accounts/" + account
  const origin = await shareOrigin(db)
  if (origin === host) throw Error(shareErrors.dns)
  const report = await cf.inspect(account)
  const zone = report.zones.find(
    (z) =>
      host.endsWith("." + z.name) &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host.slice(0, -z.name.length - 1)),
  )
  if (!zone) throw Error(shareErrors.zone)
  const missing = [...report.missing, ...zone.missing]
  if (missing.length) throw Error(shareErrors.permissions)
  const hosts = await db.all<Host>("SELECT * FROM share_hosts WHERE account=?", account)
  const existing = hosts.find((h) => h.host === host)
  if (
    existing?.slug &&
    existing.slug !== slug &&
    (await db.get("SELECT slug FROM shares WHERE slug=?", existing.slug))
  )
    throw Error(shareErrors.taken)
  await db.run(
    "INSERT INTO kv(key,value) VALUES ('share_install',?) ON CONFLICT DO NOTHING",
    randomBytes(4).toString("hex"),
  )
  const install = (await db.get<{ value: string }>(
    "SELECT value FROM kv WHERE key='share_install'",
  ))!.value
  const name = `${FORMER_NAME}-share-${install}` // The Worker and bucket an install has already.
  const domain = (
    await cf.request<{ hostname: string; service: string }[]>(
      root + "/workers/domains?hostname=" + encodeURIComponent(host),
    )
  ).find((d) => d.hostname === host)
  if (domain && domain.service !== name) throw Error(shareErrors.worker)
  if (!domain) {
    const records = await cf.request<{ type: string }[]>(
      `/zones/${zone.id}/dns_records?name.exact=${encodeURIComponent(host)}`,
    )
    if (records.length) throw Error(shareErrors.dns)
  }
  const absent = (e: unknown) => {
    if (e instanceof CloudflareError && e.status === 404) return undefined
    throw e
  }
  const scriptPath = root + "/workers/scripts/" + name
  const settings = await cf
    .request<{ bindings: { name: string; type: string; text?: string }[] }>(
      scriptPath + "/settings",
    )
    .catch(absent)
  if (
    settings &&
    !settings.bindings.some(
      (b) => b.type === "plain_text" && b.name === "INSTALL_ID" && b.text === install,
    )
  )
    throw Error(shareErrors.foreign)
  if (!settings && domain) throw Error(shareErrors.unverified)
  const script = (
    await cf.request<{ id: string; migration_tag?: string }[]>(root + "/workers/scripts")
  ).find((s) => s.id === name)
  if (!!settings !== !!script) throw Error(shareErrors.ownership)
  const bucketPath = root + "/r2/buckets/" + name
  if (!(await cf.request(bucketPath).catch(absent))) {
    try {
      await cf.request(root + "/r2/buckets", "POST", { name })
    } catch (e) {
      if (!(e instanceof CloudflareError && e.status === 409)) throw e
      await cf.request(bucketPath)
    }
  }
  await db.run(
    "INSERT INTO secrets(name,value) VALUES (?,?) ON CONFLICT DO NOTHING",
    "share-key:" + account,
    randomBytes(32).toString("hex"),
  )
  const key = await accountKey(db, account)
  const sender = zone.sender ?? null
  const routes = Object.fromEntries(
    [...hosts, { host, sender, slug }].map((h) => [
      h.host,
      { slug: h.slug, from: h.sender ? "share@" + h.sender : null },
    ]),
  )
  const { name: _name, migrations, bindings, ...metadata } = manifest
  const form = new FormData()
  form.set(
    "metadata",
    JSON.stringify({
      ...metadata,
      ...(!script?.migration_tag ? { migrations } : {}),
      bindings: bindings.map((b) => ({
        ...b,
        ...(b.name === "ACCOUNT_KEY"
          ? { text: key }
          : b.name === "FILES"
            ? { bucket_name: name }
            : b.name === "INSTALL_ID"
              ? { text: install }
              : b.name === "HOSTS"
                ? { json: routes }
                : {}),
      })),
    }),
  )
  form.set(
    metadata.main_module,
    new Blob([worker], { type: "application/javascript+module" }),
    metadata.main_module,
  )
  await cf.request(root + "/workers/scripts/" + name, "PUT", form)
  if (!domain)
    await cf.request(root + "/workers/domains", "PUT", {
      hostname: host,
      service: name,
      zone_id: zone.id,
    })
  await db.run(
    "INSERT INTO share_hosts VALUES (?,?,?,?,?) ON CONFLICT(host) DO UPDATE SET sender=excluded.sender,slug=excluded.slug",
    host,
    account,
    zone.name,
    sender,
    slug,
  )
  if (origin && !slug && host.startsWith("share."))
    await setupRedirect(db, cf, account, origin, host, install, report.zones, accounts.now)
  return zone.mail
}
