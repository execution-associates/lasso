import * as Provider from "alchemy/Provider"
import * as Layer from "effect/Layer"
import { Providers, Release, ReleaseProvider } from "./Release.ts"

/** Lasso's own resources, merged into the stack beside Cloudflare's. */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Release])).pipe(Layer.provide(ReleaseProvider()))
