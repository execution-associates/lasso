// System One: the API Typesafe made for Jev, which Cloudflare's Clef follows
// on Workers AI (its account and model are in the address), and which anyone
// can serve.
import { DecisionError, type DecisionModel, record, tokens, type Wire } from "./model.ts"

function address({ provider, account, model, url }: DecisionModel): string {
  switch (provider) {
    case "cloudflare":
      return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account ?? "")}/ai/run/@cf/cloudflare/${encodeURIComponent(model)}`
    case "typesafe":
      return "https://api.typesafe.ai/v1/systemone"
    default:
      return url ?? ""
  }
}

export const systemOne: Wire = {
  request: (model, key, state, questions) => ({
    url: address(model),
    headers: { authorization: `Bearer ${key}` },
    body: { model: model.model, state, questions },
  }),
  answer(body) {
    // Cloudflare's REST API puts a model's answer in `result`; its docs show it bare.
    const outer = record(body)
    const inner = outer.answers === undefined ? record(outer.result) : outer
    if (typeof inner.answers !== "object" || inner.answers === null)
      throw new DecisionError("it answered without answers")
    return {
      ...(typeof inner.model === "string" ? { model: inner.model } : {}),
      answers: record(inner.answers),
      input_tokens: tokens(record(inner.usage).input_tokens),
    }
  },
}
