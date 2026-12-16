import type { Shares, Config } from "./shares.ts"
export async function shareRoute(request: Request, shares: Shares, local: boolean) {
  try {
    const params = new URL(request.url).searchParams
    if (request.method === "GET")
      return Response.json({
        hosts: await shares.hosts(),
        shares: await shares.list(params.get("page") ?? ""),
        accounts: await shares.accounts.list(),
        local,
      })
    if (request.method !== "POST") return new Response(null, { status: 405 })
    const { action, page, id, config, email } = (await request.json()) as {
      email: string
      action: string
      page: string
      id: string
      config: Config
    }
    if (action === "setup") {
      if (!local) return new Response(null, { status: 403 })
      await shares.prepare(config.account, config.host)
    } else {
      if (!page || !id) throw Error("Choose a Page.")
      if (action === "save") return Response.json(await shares.save(page, id, config))
      else if (action === "remove") await shares.remove(page, id)
      else if (action === "resend") await shares.resend(page, id, email)
      else if (action === "signout") await shares.signout(page, id)
      else return new Response(null, { status: 400 })
    }
    return Response.json({ ok: true })
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Sharing failed." },
      { status: 400 },
    )
  }
}
