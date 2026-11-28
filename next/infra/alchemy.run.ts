// lasso-next's deployment. Runs only inside the project's isb sandbox
// (scripts/alchemy.sh), never on the host.
//
// - Release: builds lasso and drops a versioned release into ../releases,
//   which the host's lasso-next-release.path installs (deploy/host/).
// - Cloudflare, adopted, never recreated: the lasso.knowsuchagency.ai CNAME to
//   the titan tunnel and the "Lasso" Access application. The tunnel's ingress
//   is titan's local /etc/cloudflared/config.yml and is not managed here.
// - A scoped account token for lasso's own use (Access apps and policies),
//   handed to the host through the release's env.
//
// LASSO_INFRA_TOKEN=0 leaves the runtime token out (and so the release's env),
// for deploying with credentials that cannot create API tokens. Everything in
// Cloudflare is protected: a plan that would delete or replace one of them,
// including by leaving it out once it is in the state, fails instead.
import { join, resolve } from "node:path"
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import { adopt } from "alchemy/AdoptPolicy"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { guardReadOnly } from "./src/readonly.ts"
import * as Lasso from "./src/providers.ts"
import { Release } from "./src/Release.ts"
import { sourceHash } from "./src/tree.ts"

if (process.env.LASSO_INFRA_READONLY === "1") guardReadOnly()

const next = resolve(import.meta.dirname, "..")
const withToken = process.env.LASSO_INFRA_TOKEN !== "0"

// What exists in Cloudflare today, read from the API on 2026-11-28. Adoption
// declares these values verbatim, so taking them over writes nothing.
const ZONE_ID = "e54e041d1aa217f7e6c40ad25ad6f818" // knowsuchagency.ai
const TITAN_TUNNEL_ID = "51bb3536-c9a1-4f9f-920d-e5b9f23cc8a9"
const LASSO_ACCESS_APP_ID = "1a2eae1e-de6b-46f9-9e2b-f8704a068810" // "Lasso", aud 8a66f99a…
// "Access: Apps and Policies Write" at account scope. The name alone resolves
// to the zone-scoped group of the same name.
const ACCESS_APPS_AND_POLICIES_WRITE = "1e13c5124ca64b72b1969a67e8829049"

const cloudflare = Effect.gen(function* () {
  const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment
  const tunnel = Cloudflare.Tunnel.Tunnel.lookup({ tunnelId: TITAN_TUNNEL_ID })

  const hostname = yield* Cloudflare.DNS.Record("LassoHostname", {
    zoneId: ZONE_ID,
    name: "lasso.knowsuchagency.ai",
    type: "CNAME",
    content: `${TITAN_TUNNEL_ID}.cfargotunnel.com`,
    proxied: true,
    ttl: 1,
    comment: "lasso (next) on titan, lasso-next.service access listener",
  }).pipe(adopt(true), RemovalPolicy.protect())

  // Only what identifies the app is declared; every setting left out (its
  // policies, OAuth, session length, cookies) keeps its live value.
  const admin = yield* Cloudflare.Access.Application("LassoAdmin", {
    applicationId: LASSO_ACCESS_APP_ID,
    type: "self_hosted",
    name: "Lasso",
    domain: "lasso.knowsuchagency.ai",
  }).pipe(RemovalPolicy.protect())

  const runtimeToken = withToken
    ? yield* Cloudflare.ApiToken.AccountApiToken("LassoRuntimeToken", {
        name: "lasso-next runtime on titan (Access apps and policies)",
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
      source: next,
      dropDir: join(next, "releases"),
      sourceHash: sourceHash(next),
      env: cf.runtimeToken
        ? {
            LASSO_CLOUDFLARE_API_TOKEN: cf.runtimeToken.value,
            LASSO_CLOUDFLARE_ACCOUNT_ID: cf.accountId,
          }
        : undefined,
      awaitInstallSeconds: Number(process.env.LASSO_AWAIT_INSTALL ?? 90),
    })

    return {
      version: release.version,
      install: release.install,
      hostname: cf.hostname.name,
      tunnel: cf.tunnel.tunnelId,
      accessAud: cf.admin.aud,
      ...(cf.runtimeToken ? { runtimeTokenId: cf.runtimeToken.tokenId } : {}),
    }
  }),
)
