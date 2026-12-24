import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { IsbDatabase, IsbDatabaseProvider } from "./IsbDatabase.ts"
import { IsbSandbox, IsbSandboxProvider } from "./IsbSandbox.ts"
import {
  GitHubRelease,
  GitHubReleaseProvider,
  IosBuild,
  IosBuildProvider,
  MacApp,
  MacAppProvider,
} from "./release/resources.ts"

/** The collection Throne's own resources register in. */
export class Providers extends Provider.ProviderCollection<Providers>()("Throne") {}

/**
 * The drop-folder release this stack used to build, kept only so a state that
 * still records one can let it go: removing it touches nothing on the host.
 */
type RetiredRelease = Resource<
  "Throne.Release",
  Record<string, unknown>,
  Record<string, unknown>,
  never,
  Providers
>
const RetiredRelease = Resource<RetiredRelease>("Throne.Release")
const RetiredReleaseProvider = () =>
  Provider.succeed(
    RetiredRelease,
    RetiredRelease.Provider.of({
      reconcile: ({ output }) => Effect.succeed(output ?? {}),
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )

export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([IsbDatabase, RetiredRelease, IsbSandbox, MacApp, GitHubRelease, IosBuild]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        IsbDatabaseProvider(),
        RetiredReleaseProvider(),
        IsbSandboxProvider(),
        MacAppProvider(),
        GitHubReleaseProvider(),
        IosBuildProvider(),
      ),
    ),
  )
