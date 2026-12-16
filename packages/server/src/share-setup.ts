import type { Db } from "@lasso/chat-server/pg"
import { randomBytes } from "node:crypto"
import type { CfAccounts } from "./cf-accounts.ts"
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
  await db.run(
    "INSERT INTO secrets(name,value) VALUES (?,?) ON CONFLICT DO NOTHING",
    name,
    randomBytes(32).toString("hex"),
  )
  return (await readSecret(db, name))!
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
  const report = await cf.inspect(account)
  const zone = report.zones.find(
    (z) =>
      host.endsWith("." + z.name) &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host.slice(0, -z.name.length - 1)),
  )
  if (!zone) throw Error("Choose a subdomain in a zone on this account.")
  const missing = [...report.missing, ...zone.missing]
  if (missing.length) throw Error(missing.join(" "))
  const hosts = await db.all<Host>("SELECT * FROM share_hosts WHERE account=?", account)
  const existing = hosts.find((h) => h.host === host)
  if (
    existing?.slug &&
    existing.slug !== slug &&
    (await db.get("SELECT slug FROM shares WHERE slug=?", existing.slug))
  )
    throw Error("This host already has a Page.")
  const domain = (
    await cf.request<{ hostname: string; service: string }[]>(root + "/workers/domains")
  ).find((d) => d.hostname === host)
  if (domain && domain.service !== manifest.name)
    throw Error("Another Worker uses this hostname. Choose a different subdomain.")
  const scripts = await cf.request<{ id: string; migration_tag?: string }[]>(
    root + "/workers/scripts",
  )
  const script = scripts.find((s) => s.id === manifest.name)
  if (script && !(await readSecret(db, "share-key:" + account)))
    throw Error("A Worker named lasso-share already exists on this account.")
  const key = await accountKey(db, account)
  const buckets = await cf.request<{ buckets: { name: string }[] }>(root + "/r2/buckets")
  if (!buckets.buckets.some((b) => b.name === manifest.name))
    await cf.request(root + "/r2/buckets", "POST", { name: manifest.name })
  const dedicated = Object.fromEntries(
    hosts.filter((h) => h.slug && h.host !== host).map((h) => [h.host, h.slug]),
  )
  if (slug) dedicated[host] = slug
  const sender = zone.sender ?? hosts.find((h) => h.sender)?.sender ?? null
  const { name, migrations, bindings, ...metadata } = manifest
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
          : b.name === "FROM"
            ? { text: "share@" + (sender ?? "invalid.invalid") }
            : b.name === "HOSTS"
              ? { json: JSON.stringify(dedicated) }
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
  return zone.mail
}
