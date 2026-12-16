// lasso's deployment. Runs only inside the project's isb sandbox
// (scripts/alchemy.sh), never on the host. Everything specific to one
// install (the domain, the Cloudflare zone and tunnel, who may sign in) comes
// from deploy.env (deploy.env.example lists it), never from this file.
//
// - Release: builds lasso and drops a versioned release into the drop folder
//   (LASSO_RELEASE_DIR, the host's LASSO_RELEASE_DROP as the sandbox sees it,
//   outside this checkout), which the host's lasso-release.path installs
//   (deploy/host/).
// - Database: lasso's Postgres, an isb database on the host published on
//   loopback. Declared here and carried in the release; the host installer
//   adopts it, or creates it when it is missing, and points lasso at it.
// - Cloudflare: the hostname's CNAME to your tunnel and the Access
//   application in front of it, adopted when they exist and never recreated.
//   The tunnel's ingress (hostname to lasso's Access listener) is the
//   tunnel's own config and is not managed here.
// - A scoped account token for lasso's own use (Access apps and policies),
//   handed to the host through the release's env.
//
// LASSO_INFRA_TOKEN=0 leaves the runtime token out (and so the release's env),
// for deploying with credentials that cannot create API tokens. Everything in
// Cloudflare is protected: a plan that would delete or replace one of them,
// including by leaving it out once it is in the state, fails instead.
import { resolve } from "node:path"
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import { adopt } from "alchemy/AdoptPolicy"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { guardReadOnly } from "./src/readonly.ts"
import * as Lasso from "./src/providers.ts"
import { type DatabaseSpec, Release } from "./src/Release.ts"
import { sourceHash } from "./src/tree.ts"

if (process.env.LASSO_INFRA_READONLY === "1") guardReadOnly()

const source = resolve(import.meta.dirname, "..")

// The drop folder, as the sandbox sees it: scripts/alchemy.sh mounts the
// host's LASSO_RELEASE_DROP there (isb.release.yaml). Never a folder inside
// this checkout, which an agent's worktree cleanup could remove.
const dropDir = (): string => {
  const dir = process.env.LASSO_RELEASE_DIR
  if (!dir)
    throw new Error("LASSO_RELEASE_DIR is not set: run the deploy through scripts/alchemy.sh")
  return dir
}
const withToken = process.env.LASSO_INFRA_TOKEN !== "0"

const required = (name: string): string => {
  const value = process.env[name]?.trim()
  if (!value)
    throw new Error(`${name} is not set: copy deploy.env.example to deploy.env and fill it in`)
  return value
}
const optionalEnv = (name: string): string | undefined => process.env[name]?.trim() || undefined

/**
 * Lasso's database: an isb Postgres on the host (Release.ts, DatabaseSpec),
 * declared only when deploy.env names one (LASSO_DB_NAME): a host whose
 * LASSO_DATABASE_URL points elsewhere keeps it. The other settings default
 * to the ones titan's `lasso-db` has.
 */
const DATABASE: DatabaseSpec | undefined =
  optionalEnv("LASSO_DB_NAME") === undefined
    ? undefined
    : {
        org: process.env.LASSO_DB_ORG?.trim() || "default",
        project: process.env.LASSO_DB_PROJECT?.trim() || "lasso",
        name: optionalEnv("LASSO_DB_NAME") as string,
        database: process.env.LASSO_DB_DATABASE?.trim() || "lasso",
        user: process.env.LASSO_DB_USER?.trim() || "lasso",
        port: Number(process.env.LASSO_DB_PORT?.trim() || "5432"),
        memory: process.env.LASSO_DB_MEMORY?.trim() || "2g",
        cpus: Number(process.env.LASSO_DB_CPUS?.trim() || "2"),
      }

/** The hostname lasso is served on, such as lasso.example.com. */
const DOMAIN = required("LASSO_DOMAIN")
const ZONE_ID = required("CLOUDFLARE_ZONE_ID")
/** The Cloudflare tunnel that reaches the host lasso runs on. */
const TUNNEL_ID = required("CLOUDFLARE_TUNNEL_ID")
/** An Access application that already guards DOMAIN, adopted rather than made. */
const ACCESS_APP_ID = optionalEnv("LASSO_ACCESS_APP_ID")
/** Who may sign in as lasso's admin. Required for a new application; for an adopted one, set to manage its policy. */
const ADMIN_EMAILS = (optionalEnv("LASSO_ADMIN_EMAILS") ?? "")
  .split(",")
  .map((one) => one.trim())
  .filter((one) => one !== "")
if (ACCESS_APP_ID === undefined && ADMIN_EMAILS.length === 0) {
  throw new Error("LASSO_ADMIN_EMAILS is not set: a new Access application needs someone it admits")
}
// Cloudflare's "Access: Apps and Policies Write" permission group at account
// scope, the same id in every account. The name alone resolves to the
// zone-scoped group of the same name.
const ACCESS_APPS_AND_POLICIES_WRITE = "1e13c5124ca64b72b1969a67e8829049"

const cloudflare = Effect.gen(function* () {
  const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment
  const tunnel = Cloudflare.Tunnel.Tunnel.lookup({ tunnelId: TUNNEL_ID })

  const hostname = yield* Cloudflare.DNS.Record("LassoHostname", {
    zoneId: ZONE_ID,
    name: DOMAIN,
    type: "CNAME",
    content: `${TUNNEL_ID}.cfargotunnel.com`,
    proxied: true,
    ttl: 1,
    comment: optionalEnv("LASSO_DNS_COMMENT") ?? "lasso, through its Cloudflare tunnel",
  }).pipe(adopt(true), RemovalPolicy.protect())

  // Only what identifies the app is declared; every setting left out (OAuth,
  // session length, cookies, and its policies unless LASSO_ADMIN_EMAILS is
  // set) keeps its live value. Whoever it admits is lasso's admin.
  const admin = yield* Cloudflare.Access.Application("LassoAdmin", {
    ...(ACCESS_APP_ID === undefined ? {} : { applicationId: ACCESS_APP_ID }),
    type: "self_hosted",
    name: optionalEnv("LASSO_ACCESS_APP_NAME") ?? "Lasso",
    domain: DOMAIN,
    ...(ADMIN_EMAILS.length === 0
      ? {}
      : {
          policies: [
            {
              name: "Lasso admin",
              decision: "allow" as const,
              include: ADMIN_EMAILS.map((email) => ({ email })),
            },
          ],
        }),
  }).pipe(RemovalPolicy.protect())

  const runtimeToken = withToken
    ? yield* Cloudflare.ApiToken.AccountApiToken("LassoRuntimeToken", {
        name:
          optionalEnv("LASSO_RUNTIME_TOKEN_NAME") ??
          `lasso runtime for ${DOMAIN} (Access apps and policies)`,
        accountId,
        policies: [
          {
            effect: "allow",
            permissionGroups: [{ id: ACCESS_APPS_AND_POLICIES_WRITE }],
            resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
          },
        ],
      }).pipe(RemovalPolicy.protect())
    : undefined

  return { accountId, tunnel, hostname, admin, runtimeToken }
})

export default Alchemy.Stack(
  "LassoNext",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Lasso.providers()),
    // Local state, git-ignored, in this sandbox-mounted tree (infra/.alchemy).
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const cf = yield* cloudflare

    const release = yield* Release("Release", {
      source,
      dropDir: dropDir(),
      sourceHash: sourceHash(source),
      env: cf.runtimeToken
        ? {
            LASSO_CLOUDFLARE_API_TOKEN: cf.runtimeToken.value,
            LASSO_CLOUDFLARE_ACCOUNT_ID: cf.accountId,
          }
        : undefined,
      ...(DATABASE ? { database: DATABASE } : {}),
      awaitInstallSeconds: Number(process.env.LASSO_AWAIT_INSTALL ?? 90),
    })

    return {
      version: release.version,
      ...(DATABASE
        ? {
            database: `postgresql://${DATABASE.user}@127.0.0.1:${DATABASE.port}/${DATABASE.database} (isb ${DATABASE.org}/${DATABASE.project}/${DATABASE.name})`,
          }
        : {}),
      install: release.install,
      hostname: cf.hostname.name,
      tunnel: cf.tunnel.tunnelId,
      accessAppId: cf.admin.applicationId,
      accessAud: cf.admin.aud,
      ...(cf.runtimeToken ? { runtimeTokenId: cf.runtimeToken.tokenId } : {}),
    }
  }),
)
