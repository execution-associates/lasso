// The stack's programs other than throne's machine (alchemy.run.ts has that
// one): what each target declares.
import * as Effect from "effect/Effect"
import { sandboxName } from "./checkout.ts"
import { IsbSandbox } from "./IsbSandbox.ts"
import type { Providers } from "./providers.ts"
import { GitHubRelease, IosBuild, MacApp } from "./release/resources.ts"

export type Target = "host" | "sandbox" | "mac" | "ios"

const version = (): string => {
  const value = process.env.THRONE_RELEASE_VERSION
  if (!value) throw new Error("THRONE_RELEASE_VERSION is not set (infra/release.ts sets it)")
  return value
}

export const programs = (
  target: Exclude<Target, "host">,
  source: string,
): Effect.Effect<Record<string, unknown>, never, Providers> => {
  switch (target) {
    case "sandbox":
      return Effect.gen(function* () {
        const sandbox = yield* IsbSandbox("Sandbox", {
          checkout: source,
          name: sandboxName(source),
        })
        return { sandbox: sandbox.name, postgres: sandbox.postgres }
      })
    case "mac":
      return Effect.gen(function* () {
        const app = yield* MacApp("MacApp", { source, version: version() })
        const release = yield* GitHubRelease("GitHubRelease", {
          version: version(),
          dist: app.dist,
        })
        return { tag: release.tag, latest: release.latest }
      })
    case "ios":
      return Effect.gen(function* () {
        const build = yield* IosBuild("IosBuild", { source, version: version() })
        return { version: build.version, build: build.build }
      })
  }
}
