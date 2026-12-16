import { failure } from "./share-error.ts"
import { shareErrors } from "@lasso/protocol"
import type { Shares, Config } from "./shares.ts"
export async function shareRoute(request: Request, shares: Shares, local: boolean) {
  try {
    const params = new URL(request.url).searchParams
    if (request.method === "GET")
      return Response.json({
        hosts: await shares.hosts(),
        ...(!params.has("page")
          ? { all: await shares.all() }
          : {
              ...(await shares.availability(params.get("page")!, params.get("id") ?? "")),
              failures: await shares.failures(params.get("page")!),
            }),
        shares: await shares.list(params.get("page") ?? ""),
        accounts: await shares.accounts.list(),
        local,
      })
    if (request.method !== "POST")
      return Response.json({ error: shareErrors.invalid }, { status: 405 })
    const { action, page, id, config, email, slug, revision } = (await request.json()) as {
      slug: string
      revision?: string | null
      email: string
      action: string
      page: string
      id: string
      config: Config
    }
    if (action === "setup") {
      if (!local) return Response.json({ error: shareErrors.local }, { status: 403 })
      await shares.prepare(config.account, config.host)
    } else {
      if (!page || !id) throw Error(shareErrors.page)
      if (action === "save")
        return Response.json(
          await shares.save(page, id, config, undefined, local, undefined, revision),
        )
      else if (action === "forget" && slug) await shares.forget(page, id, slug)
      else if (action === "remove") {
        if (!(await shares.remove(page, id))) throw Error(shareErrors.notShared)
      } else if (action === "resend") await shares.resend(page, id, email)
      else if (action === "signout") await shares.signout(page, id)
      else return Response.json({ error: shareErrors.invalid }, { status: 400 })
    }
    return Response.json({ ok: true })
  } catch (e) {
    return Response.json({ error: failure(e) }, { status: 400 })
  }
}
