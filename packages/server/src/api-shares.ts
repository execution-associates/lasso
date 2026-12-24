import { failure } from "./share-error.ts"
import { shareErrors } from "@throne/protocol"
import { docScope, type Shares, type Config } from "./shares.ts"
export async function shareRoute(request: Request, shares: Shares, local: boolean) {
  try {
    const params = new URL(request.url).searchParams
    if (request.method === "GET") {
      const doc = params.get("doc") ?? undefined
      const page = doc ? docScope : params.get("page")
      if (doc !== undefined && (!doc || params.has("page"))) throw Error(shareErrors.invalid)
      return Response.json({
        hosts: await shares.hosts(),
        ...(page === null
          ? { all: await shares.all() }
          : {
              ...(await shares.availability(page, doc ?? params.get("id") ?? "")),
              failures: (await shares.failures(page)).filter((row) => !doc || row.page_id === doc),
            }),
        shares: await shares.list(page ?? "", undefined, doc),
        accounts: await shares.accounts.list(),
        local,
      })
    }
    if (request.method !== "POST")
      return Response.json({ error: shareErrors.invalid }, { status: 405 })
    const {
      action,
      doc,
      page: pane,
      id: key,
      config,
      email,
      slug,
      revision,
    } = (await request.json()) as {
      doc?: string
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
      if (doc !== undefined && (typeof doc !== "string" || !doc || pane || (key && key !== doc)))
        throw Error(shareErrors.invalid)
      const page = doc ? docScope : pane,
        id = doc ?? key
      if (!page || !id) throw Error(shareErrors.page)
      if (action === "save")
        return Response.json(
          await shares.save(page, id, config, undefined, local, undefined, revision, true),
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
