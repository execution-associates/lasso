import { removeRedirects } from "./share-redirect.ts"
import { failure } from "./share-error.ts"
import { shareErrors } from "@throne/protocol"
import type { Db } from "@throne/chat-server/pg"
import { readSecret, writeSecret, resolveRef } from "./secrets.ts"
import { settingValue } from "./server-settings.ts"

type Account = { id: string; label: string; access: boolean }
type Policy = {
  effect: string
  resources: Record<string, string | Record<string, string>>
  permission_groups: { name: string }[]
}
export class CloudflareError extends Error {
  constructor(readonly status: number) {
    super(shareErrors.cloudflare)
  }
}
export class CloudflareApi {
  constructor(
    private token: string,
    private base = "https://api.cloudflare.com/client/v4",
  ) {}
  async request<T>(path: string, method = "GET", body?: FormData | object): Promise<T> {
    if (method !== "GET" && process.env.THRONE_INFRA_READONLY === "1")
      throw Error(shareErrors.readonly)
    const form = body instanceof FormData
    const response = await fetch(this.base + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(form ? {} : { "Content-Type": "application/json" }),
      },
      body: form ? body : JSON.stringify(body),
    })
    if (!response.ok) throw new CloudflareError(response.status)
    const data = (await response.json()) as {
      success: boolean
      result: T
      result_info?: { page: number; total_pages: number }
    }
    if (!data.success) throw new CloudflareError(response.status)
    const info = data.result_info
    if (info && info.page > 0 && info.page < info.total_pages && Array.isArray(data.result)) {
      const url = new URL(this.base + path)
      url.searchParams.set("page", String(info.page + 1))
      return data.result.concat(await this.request(path.split("?")[0] + url.search)) as T
    }
    return data.result
  }
  async inspect(id: string) {
    const root = `/accounts/${id}`
    let prefix = root + "/tokens"
    const verify = () => this.request<{ id: string; status: string }>(prefix + "/verify")
    const token = await verify().catch(() => {
      prefix = "/user/tokens"
      return verify()
    })
    if (token.status !== "active") throw Error(shareErrors.inactive)
    const details = await this.request<{ policies: Policy[] }>(
      prefix + "/" + encodeURIComponent(token.id),
    ).catch(() => null)
    const warnings = details
      ? []
      : [
          "Cannot check Workers Scripts, custom domains, R2 and DNS permissions. Grant " +
            (prefix.startsWith("/user") ? "API Tokens Read" : "Account API Tokens Read") +
            " to check them.",
        ]
    const missing: string[] = []
    const check = (resource: string, permissions: string[], label: string, issues = missing) => {
      if (!details) return true
      const matches = details.policies.filter(
        (p) =>
          Object.entries(p.resources).some(([k, v]) => {
            const matches = (key: string) =>
              key === resource || key === resource.replace(/[^.]+$/, "*") || key === "*"
            return typeof v === "string"
              ? matches(k)
              : resource.startsWith("com.cloudflare.api.account.zone.") &&
                  ["com.cloudflare.api.account." + id, "com.cloudflare.api.account.*"].includes(
                    k,
                  ) &&
                  Object.keys(v).some(matches)
          }) && p.permission_groups.some((g) => permissions.includes(g.name)),
      )
      if (!matches.some((p) => p.effect === "allow") || matches.some((p) => p.effect === "deny")) {
        issues.push("Grant " + label + ".")
        return false
      }
      return true
    }
    check(
      "com.cloudflare.api.account." + id,
      ["Workers Scripts Write", "Workers Admin", "Workers Editor"],
      "Workers Scripts Edit for uploads and custom domains",
    )
    check(
      "com.cloudflare.api.account." + id,
      ["Workers R2 Storage Write"],
      "Workers R2 Storage Edit",
    )
    const zones = await this.request<{ id: string; name: string }[]>(
      "/zones?account.id=" + id,
    ).catch(() => [])
    if (!zones.length) missing.push("Grant Zone Read for at least one zone.")
    const result = []
    for (const zone of zones) {
      const start = missing.length
      check(
        "com.cloudflare.api.account.zone." + zone.id,
        ["DNS Write", "Zone DNS Edit"],
        "DNS Edit on " + zone.name,
      )
      const redirects = check(
        "com.cloudflare.api.account.zone." + zone.id,
        ["Dynamic URL Redirects Write"],
        "Zone › Single Redirect › Edit (Dynamic URL Redirects Write) on " +
          zone.name +
          " for short share links",
        warnings,
      )
      const senders = await this.request<{ name: string; enabled: boolean }[]>(
        `/zones/${zone.id}/email/sending/subdomains`,
      ).catch(() => {
        missing.push("Grant Email Sending Read on " + zone.name + ".")
        return []
      })
      const sender = senders.find((s) => s.enabled && !s.name.includes("*"))?.name
      result.push({
        id: zone.id,
        redirects,
        name: zone.name,
        sender,
        missing: missing.splice(start),
        ...(!sender
          ? {
              mail:
                "In Cloudflare Email Sending, enable a sending subdomain for " +
                zone.name +
                " and verify its DNS records.",
            }
          : {}),
      })
    }
    return { zones: result, missing, warnings }
  }
}
export class CfAccounts {
  constructor(
    private db: Db,
    private base?: string,
    readonly now = Date.now,
  ) {}
  async list(): Promise<Account[]> {
    const access = await settingValue(this.db, "THRONE_CLOUDFLARE_ACCOUNT_ID")
    const rows = await this.db.all<{ id: string; label: string }>(
      "SELECT id,label FROM cf_accounts ORDER BY label",
    )
    return [
      ...(access
        ? [
            {
              id: access,
              label: rows.find((r) => r.id === access)?.label ?? "Access",
              access: true,
            },
          ]
        : []),
      ...rows.filter((r) => r.id !== access).map((r) => ({ ...r, access: false })),
    ]
  }
  async api(id: string) {
    const account = (await this.list()).find((a) => a.id === id)
    if (!account || !/^\w+$/.test(id)) throw Error(shareErrors.account)
    const token =
      (await readSecret(this.db, "cf:" + id)) ??
      (account.access ? await settingValue(this.db, "THRONE_CLOUDFLARE_API_TOKEN") : "")
    if (!token) throw Error(shareErrors.token)
    return new CloudflareApi(await resolveRef(token), this.base)
  }
  async route(request: Request, local: boolean) {
    try {
      if (request.method === "GET") return Response.json(await this.list())
      if (!local || request.method !== "POST")
        return Response.json({ error: shareErrors.local }, { status: 403 })
      const { id, label, token, action } = (await request.json()) as Record<string, string>
      if (action === "inspect" && id) return Response.json(await (await this.api(id)).inspect(id))
      if (action === "remove" && id) {
        if (await this.db.get("SELECT slug FROM shares WHERE account=?", id))
          return Response.json({ error: shareErrors.inUse }, { status: 409 })
        const warnings = await removeRedirects(this.db, this, id)
        await this.db.tx(async () => {
          await this.db.run("DELETE FROM share_redirects WHERE account=?", id)
          await this.db.run("DELETE FROM share_hosts WHERE account=?", id)
          await this.db.run("DELETE FROM cf_accounts WHERE id=?", id)
          await writeSecret(this.db, "cf:" + id, "")
        })
        return Response.json({ ok: true, warnings })
      }
      if (!token) throw Error(shareErrors.enterToken)
      const visible = await new CloudflareApi(await resolveRef(token), this.base).request<
        { id: string; name: string }[]
      >("/accounts")
      if (!id) return Response.json(visible.map(({ id, name }) => ({ id, name })))
      if (!visible.some((a) => a.id === id) || !label?.trim()) throw Error(shareErrors.label)
      await this.db.tx(async () => {
        await writeSecret(this.db, "cf:" + id, token)
        await this.db.run(
          "INSERT INTO cf_accounts VALUES (?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label",
          id,
          label.trim(),
        )
      })
      return Response.json({ ok: true })
    } catch (e) {
      return Response.json({ error: failure(e) }, { status: 400 })
    }
  }
}
