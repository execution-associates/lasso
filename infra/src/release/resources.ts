// The release targets' resources. Each is idempotent per version: it asks
// GitHub or App Store Connect what is already there first, so running a
// published version again changes nothing, and a version a run left half
// done is finished.
//
// - Lasso.MacApp: the Mac app of throne <version>, built, signed and notarized
//   on the Mac (desktop.ts) into desktop/dist, unless release v<version>
//   already carries it.
// - Lasso.GitHubRelease: release v<version> carrying the Mac app (its DMG,
//   update archive and latest.json entry), and marked Latest once every
//   download the README links to is attached (github.ts).
// - Lasso.IosBuild: a processed TestFlight build of throne <version> (ios.ts).
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { Providers } from "../providers.ts"
import { tree } from "../checkout.ts"
import { buildMac, builtTree } from "./desktop.ts"
import { attachMac, checkMac, macMissing, markLatest } from "./github.ts"
import { buildIos, buildNumber, processedBuild, waitFor } from "./ios.ts"

export class ReleaseError extends Data.TaggedError("ReleaseError")<{ readonly message: string }> {}

const attempt = <A>(what: string, body: () => Promise<A>) =>
  Effect.tryPromise({
    try: body,
    catch: (error) =>
      new ReleaseError({
        message: `${what}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  })

/** Every run: what is published is GitHub's or Apple's to say, and asking changes nothing. */
const always = ({ news }: { readonly news: unknown }) =>
  Effect.sync(() => (isResolved(news) ? ({ action: "update" } as const) : undefined))

export interface MacAppProps {
  /** The checkout whose desktop/ is built. */
  readonly source: string
  readonly version: string
}
export interface MacAppAttributes {
  readonly version: string
  /** Where the build is (desktop/dist), or "" when the release already carried it and nothing was built. */
  readonly dist: string
}
export type MacApp = Resource<"Lasso.MacApp", MacAppProps, MacAppAttributes, never, Providers>
export const MacApp = Resource<MacApp>("Lasso.MacApp")

/** A finished build of this version and this very tree already in desktop/dist. */
const builtAlready = (source: string, version: string) => {
  const dist = join(source, "desktop/dist")
  const marker = join(dist, builtTree)
  const now = tree(source)
  return now !== undefined &&
    existsSync(join(dist, `Throne-${version}.dmg`)) &&
    existsSync(marker) &&
    readFileSync(marker, "utf8") === now
    ? dist
    : undefined
}

export const MacAppProvider = () =>
  Provider.succeed(
    MacApp,
    MacApp.Provider.of({
      diff: always,
      read: ({ output }) => Effect.succeed(output),
      reconcile: ({ news }) =>
        attempt(`the Mac app ${news.version}`, async () => {
          if (macMissing(news.version)?.length === 0) {
            console.log(`v${news.version} carries the Mac app already: nothing to build`)
            return { version: news.version, dist: "" }
          }
          const dist =
            builtAlready(news.source, news.version) ?? (await buildMac(news.source, news.version))
          return { version: news.version, dist }
        }),
      // A build is a file on GitHub's release once attached; removing the resource leaves it.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )

export interface GitHubReleaseProps {
  readonly version: string
  /** MacApp's dist: "" when there is nothing to attach. */
  readonly dist: string
}
export interface GitHubReleaseAttributes {
  readonly tag: string
  readonly latest: boolean
}
export type GitHubRelease = Resource<
  "Lasso.GitHubRelease",
  GitHubReleaseProps,
  GitHubReleaseAttributes,
  never,
  Providers
>
export const GitHubRelease = Resource<GitHubRelease>("Lasso.GitHubRelease")

export const GitHubReleaseProvider = () =>
  Provider.succeed(
    GitHubRelease,
    GitHubRelease.Provider.of({
      diff: always,
      read: ({ output }) => Effect.succeed(output),
      reconcile: ({ news }) =>
        attempt(`release v${news.version}`, async () => {
          // The workflow's updater-json job can write latest.json after a Mac
          // build was attached, which drops the Mac: then it is added again.
          if (macMissing(news.version)?.length !== 0) {
            if (news.dist === "")
              throw new Error(`v${news.version} lacks the Mac app and there is no build to attach`)
            await attachMac(news.version, news.dist)
          }
          checkMac(news.version)
          const latest = await markLatest(news.version)
          return { tag: `v${news.version}`, latest }
        }),
      // The release is the workflow's: removing the resource leaves it.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )

export interface IosBuildProps {
  readonly source: string
  readonly version: string
}
export interface IosBuildAttributes {
  readonly version: string
  /** The TestFlight build of that version. */
  readonly build: string
}
export type IosBuild = Resource<
  "Lasso.IosBuild",
  IosBuildProps,
  IosBuildAttributes,
  never,
  Providers
>
export const IosBuild = Resource<IosBuild>("Lasso.IosBuild")

export const IosBuildProvider = () =>
  Provider.succeed(
    IosBuild,
    IosBuild.Provider.of({
      diff: always,
      read: ({ output }) => Effect.succeed(output),
      reconcile: ({ news }) =>
        attempt(`the iPhone app ${news.version}`, async () => {
          const there = processedBuild(news.source, news.version)
          if (there !== undefined) {
            console.log(`TestFlight has ${news.version} (${there}) already: nothing to upload`)
            return { version: news.version, build: there }
          }
          const build = buildNumber()
          await buildIos(news.source, news.version, build, true)
          await waitFor(news.source, build)
          return { version: news.version, build }
        }),
      // A TestFlight build stays Apple's: removing the resource leaves it.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )
