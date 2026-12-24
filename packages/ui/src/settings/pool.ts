import type { Provider } from "@throne/protocol"
import { Schema } from "effect"
import { request } from "../api.ts"
import { Fallbacks } from "./FallbacksPanel.ts"

/** Every model in the pool that is switched on, as `<provider>/<model>`. */
export const poolOf = (providers: ReadonlyArray<Provider>): ReadonlyArray<string> =>
  providers.flatMap((provider) =>
    provider.models
      .filter((model) => model.available !== false)
      .map((model) => `${provider.name}/${model.id}`),
  )

const decode = Schema.decodeUnknownSync(Fallbacks)

/** `GET /api/fallbacks`: each model's fallbacks, and the policy they follow. */
export const readFallbacks = async (): Promise<
  { readonly ok: true; readonly value: Fallbacks } | { readonly ok: false; readonly reason: string }
> => {
  const answer = await request("GET", "/api/fallbacks")
  if (!answer.ok) return { ok: false, reason: answer.reason }
  try {
    return { ok: true, value: decode(answer.body) }
  } catch {
    return { ok: false, reason: "throne's answer made no sense" }
  }
}
