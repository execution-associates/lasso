import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { IsbDatabase, IsbDatabaseProvider } from "./IsbDatabase.ts"

/** The collection Lasso's own resources register in. */
export class Providers extends Provider.ProviderCollection<Providers>()("Lasso") {}

/**
 * The drop-folder release this stack used to build, kept only so a state that
 * still records one can let it go: removing it touches nothing on the host.
 */
type RetiredRelease = Resource<
  "Lasso.Release",
  Record<string, unknown>,
  Record<string, unknown>,
  never,
  Providers
>
const RetiredRelease = Resource<RetiredRelease>("Lasso.Release")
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
  Layer.effect(Providers, Provider.collection([IsbDatabase, RetiredRelease])).pipe(
    Layer.provide(Layer.mergeAll(IsbDatabaseProvider(), RetiredReleaseProvider())),
  )
