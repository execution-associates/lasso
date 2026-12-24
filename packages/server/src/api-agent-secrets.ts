// Secrets (agent-secrets.ts) as actions: which secrets throne keeps, adding,
// changing or removing one, and reading one. Everything that reaches throne's
// actions is trusted (its own agents and bots, the person, claude.ai), so a
// value is not kept from who asks but from where it would end up: read_secret
// answers ⟨secret NAME⟩ unless asked to reveal it, and throne's tap masks every
// value in what a session on this machine sends its model unless that session
// unmasked it. Adding, changing or removing one decides what every session can
// use, so, like the other settings that change secrets, it is the local
// listener's only (api-server-settings.ts): never through Access.
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { AgentSecretError, type AgentSecrets } from "./agent-secrets.ts"
import { SecretLinkError, type LoginSummary } from "./secret-links.ts"
import { maskOf } from "./tap.ts"

const S = Schema
const optional = Schema.optionalKey

export const setSecretTool = "set_secret"
export const removeSecretTool = "remove_secret"
export const importSecretsTool = "import_secrets"
export const linkVaultTool = "link_vault"
export const unlinkVaultTool = "unlink_vault"
export const secretsPath = "secrets"
/** Where `throne secret` reads values: a route of its own on the local listener, never an action. */
export const secretValuesPath = "secrets/values"

const refused = (error: unknown): never => {
  if (error instanceof AgentSecretError || error instanceof SecretLinkError)
    throw new ActionError(error.message, error.status)
  throw error
}

const plain = (text: string) => text.toLowerCase().replace(/[_-]+/g, " ")

/** Logins every word of `query` is in (title, urls, username, vault), best first. */
export function matchLogins(
  logins: ReadonlyArray<LoginSummary>,
  query: string,
): ReadonlyArray<LoginSummary> {
  const asked = plain(query).trim()
  const words = asked.split(/\s+/).filter(Boolean)
  const scored = logins.flatMap((one) => {
    if (one.id === query.trim()) return [{ score: -1, one }]
    const title = plain(one.title)
    const rest = plain([...one.urls, one.username ?? "", one.vault].join(" "))
    if (words.length === 0 || !words.every((word) => title.includes(word) || rest.includes(word)))
      return []
    const score =
      title === asked
        ? 0
        : title.startsWith(asked)
          ? 1
          : words.every((w) => title.includes(w))
            ? 2
            : 3
    return [{ score, one }]
  })
  scored.sort((a, b) => a.score - b.score || a.one.title.localeCompare(b.one.title))
  return scored.map((hit) => hit.one)
}

export interface SecretActionDeps {
  readonly secrets: AgentSecrets
  /** The Claude Code session a terminal on this machine runs, for the tap to unmask in. */
  readonly sessionOf?: (terminal: string) => Promise<string | undefined>
  /** The tap stops masking a secret in one session (network-secrets.ts). */
  readonly unmask?: (session: string, name: string) => Promise<void>
  /** Who called, for the read log: an Access email or the owner. */
  readonly caller?: () => string
  /** The jobs whose settings name each secret. */
  readonly usedBy?: () => Promise<ReadonlyMap<string, ReadonlyArray<string>>>
  /** After a change: the tap is handed the secrets again. */
  readonly changed?: () => Promise<void>
}

const Terminal = S.String.annotate({
  description:
    "Your own terminal ($HC_TERMINAL_ID), so throne's tap stops masking the secret in your session.",
})

export function agentSecretActions(
  deps: SecretActionDeps | AgentSecrets,
): ReadonlyArray<ThroneAction> {
  const { secrets, sessionOf, unmask, caller, usedBy, changed } =
    "secrets" in deps ? deps : ({ secrets: deps } as SecretActionDeps)
  const answer = async () => {
    const jobs = (await usedBy?.()) ?? new Map<string, ReadonlyArray<string>>()
    return {
      secrets: (await secrets.list()).map((one) => ({
        ...one,
        usedBy: jobs.get(one.name) ?? [],
      })),
    }
  }
  /**
   * The secrets every word of `query` is in (name, note, 1Password reference
   * or send host, case ignored, `_` and `-` as spaces), best first: a name
   * that is the query, then one that starts with it, then names that hold
   * every word, then the rest.
   */
  const search = async (query: string, limit: number) => {
    const plain = (text: string) => text.toLowerCase().replace(/[_-]+/g, " ")
    const asked = plain(query).trim()
    const words = asked.split(/\s+/).filter(Boolean)
    const jobs = (await usedBy?.()) ?? new Map<string, ReadonlyArray<string>>()
    const scored = (await secrets.list()).flatMap((one) => {
      const name = plain(one.name)
      const rest = plain([one.note ?? "", one.onePassword ?? "", one.send?.host ?? ""].join(" "))
      if (!words.every((word) => name.includes(word) || rest.includes(word))) return []
      const score =
        name === asked
          ? 0
          : name.startsWith(asked)
            ? 1
            : words.every((word) => name.includes(word))
              ? 2
              : 3
      return [{ score, one: { ...one, usedBy: jobs.get(one.name) ?? [] } }]
    })
    scored.sort((a, b) => a.score - b.score || a.one.name.localeCompare(b.one.name))
    const links = secrets.linked()
    const logins = links ? matchLogins(await links.logins(), query) : []
    return {
      total: scored.length,
      secrets: scored.slice(0, limit).map((hit) => hit.one),
      ...(links ? { logins: logins.slice(0, 10), loginsTotal: logins.length } : {}),
    }
  }
  const linksOrRefuse = () => {
    const links = secrets.linked()
    if (!links) throw new ActionError("this throne links no vault", 404)
    return links
  }
  const unmasked = async (terminal: string | undefined, name: string) => {
    if (!terminal || !sessionOf || !unmask) return false
    const session = await sessionOf(terminal)
    if (!session) return false
    await unmask(session, name)
    return true
  }
  return [
    action({
      name: "list_secrets",
      description:
        "The secrets throne keeps (Settings › Connections › Secrets): each one's name, note, where its value comes from (onePassword: a 1Password reference, shown as written; linked: served from a vault throne links, kept in step with it; else kept in throne), the host the tap sends it to as a header (send), the jobs that read it (usedBy), when throne last served it, to whom (readBy) and how often. Never a value. To use one: `throne secret exec NAME -- command` runs a command with it in its environment (its value reaches the command, not your model); a secret with send reaches its host on its own; read_secret reads one. Every value is masked as ⟨secret NAME⟩ in what you send your model. With many kept, search_secrets finds the one you need.",
      method: "GET",
      path: secretsPath,
      run: answer,
    }),
    action({
      name: "search_secrets",
      description:
        'Find secrets by what they are for, instead of listing them all: every word of query must be in a secret\'s name, note, 1Password reference or send host (case ignored; STRIPE_API_KEY matches "stripe key"). Answers the best matches first (a name that is the query, then one that starts with it), up to limit (20; at most 100), and total: how many matched. Each as list_secrets gives it, never a value. Then `throne secret exec NAME -- command` to use one. When throne links a vault of logins, logins (up to 10, loginsTotal in all) are the website logins that match, by title, url or username: read_login reads one.',
      method: "GET",
      path: `${secretsPath}/search`,
      input: S.Struct({
        query: S.String,
        // A number, or one written in a GET's query string.
        limit: optional(S.Union([S.Number, S.String])),
      }),
      run: async ({ query, limit }) => {
        if (query.trim() === "")
          throw new ActionError("query is empty: list_secrets lists them all")
        const asked = limit === undefined || limit === "" ? 20 : Number(limit)
        return search(
          query,
          Math.min(Math.max(Math.floor(Number.isFinite(asked) ? asked : 20), 1), 100),
        )
      },
    }),
    action({
      name: "read_secret",
      description:
        "One secret's value. Masked by default: answers ⟨secret NAME⟩, which says it is set without putting the value in your transcript. reveal: true answers the value itself, logged as read by you; on this machine give terminal too, so throne's tap stops masking it in your session (else the tap masks the answer again before your model reads it). Prefer `throne secret exec NAME -- command`, which hands the value to a command and never to a model.",
      method: "POST",
      path: "secrets/read",
      input: S.Struct({
        name: S.String,
        reveal: optional(S.Boolean),
        terminal: optional(Terminal),
      }),
      run: async ({ name, reveal, terminal }) => {
        if (reveal !== true) {
          const known = (await secrets.entries()).some((one) => one.name === name)
          if (!known) throw new ActionError(`no secret ${name}`, 404)
          return { name, value: maskOf(name), masked: true }
        }
        const by = terminal ?? caller?.() ?? "an MCP caller"
        const got = await secrets.values([name], false, by)
        const value = got.values[name]
        if (value === undefined)
          throw new ActionError(got.missing[name] ?? `no secret ${name}`, 404)
        return { name, value, masked: false, unmaskedHere: await unmasked(terminal, name) }
      },
    }),
    action({
      name: "unmask_secret",
      description:
        "Stop throne's tap masking one secret in your own session from now on (until throne restarts): its value then reaches your model wherever it shows up (a command's output, a file). Logged as read by you. terminal: your $HC_TERMINAL_ID. Only for a session throne started on this machine; anywhere else nothing masks it but read_secret.",
      method: "POST",
      path: "secrets/unmask",
      input: S.Struct({ name: S.String, terminal: Terminal }),
      run: async ({ name, terminal }) => {
        const known = (await secrets.entries()).some((one) => one.name === name)
        if (!known) throw new ActionError(`no secret ${name}`, 404)
        if (!(await unmasked(terminal, name))) {
          throw new ActionError(
            `${terminal} is no Claude Code session throne started on this machine; nothing masks it there`,
            409,
          )
        }
        // The read log says who now sees it, as for a value served.
        await secrets.values([name], false, `${terminal} (unmasked)`)
        return { name, unmasked: true }
      },
    }),
    action({
      name: setSecretTool,
      description:
        "Add a secret, or change one by its name; what is not given stays. name: an environment variable's (STRIPE_API_KEY), which is also the variable `throne secret exec` sets. value: the secret itself, kept in throne (sealed) and never returned, or an op://vault/item/field reference throne reads from 1Password (cached an hour); a new secret needs one, \"\" keeps the saved one. note: what it is for. send: {host, header, template?} has throne's tap set that header on every HTTPS request a session throne started on this machine makes to that one host (template `Bearer {secret}`, default `{secret}`), so the session calls the API without the key; null stops it. A session started before a host was added must be restarted to trust it. A secret served from a linked vault (list_secrets: linked) keeps its value there: a new value is written into the vault, its note and send rule stay in throne; a new name is always kept in throne. Only on this machine's local listener; refused through Access.",
      method: "PUT",
      path: secretsPath,
      input: S.Struct({
        name: S.String,
        value: optional(S.String),
        note: optional(S.String),
        send: optional(
          S.NullOr(S.Struct({ host: S.String, header: S.String, template: optional(S.String) })),
        ),
      }),
      run: async (change) => {
        try {
          await secrets.set(change)
        } catch (error) {
          refused(error)
        }
        await changed?.()
        return answer()
      },
    }),
    action({
      name: "read_login",
      description:
        "A website login from a vault throne links (Settings › Connections › Linked vaults): its username and urls, and with reveal: true its password; with otp: true the current one-time code and the seconds it stays good (throne computes it from the login's seed: no call to the vault). login: its id, or words of its title or url (search_secrets finds one; several matching is refused, naming them). The password is masked as ⟨secret login:TITLE⟩ unless reveal, logged as read by you, and from then on masked by the tap in what sessions send their models. A login acts as the person: signing in to post, send, pay or change settings needs their go-ahead.",
      method: "POST",
      path: "secrets/login",
      input: S.Struct({
        login: S.String,
        reveal: optional(S.Boolean),
        otp: optional(S.Boolean),
        terminal: optional(Terminal),
      }),
      run: async ({ login, reveal, otp, terminal }) => {
        const links = linksOrRefuse()
        const found = matchLogins(await links.logins(), login)
        if (found.length === 0)
          throw new ActionError(`no login matches ${JSON.stringify(login)}`, 404)
        const exact = found.filter(
          (one) => one.id === login.trim() || plain(one.title) === plain(login).trim(),
        )
        const pick = exact.length === 1 ? exact[0]! : found.length === 1 ? found[0]! : undefined
        if (!pick) {
          throw new ActionError(
            `${found.length} logins match: ${found
              .slice(0, 8)
              .map((one) => `${one.title} (${one.id})`)
              .join(", ")}; give its id`,
            409,
          )
        }
        const by = terminal ?? caller?.() ?? "an MCP caller"
        try {
          const got = await secrets.login(pick.link, pick.id, {
            ...(reveal === undefined ? {} : { reveal }),
            ...(otp === undefined ? {} : { otp }),
            by,
          })
          // Before answering: the tap masks the password from the very next request.
          if (reveal) await changed?.()
          if (reveal && terminal) await unmasked(terminal, `login:${pick.title}`)
          return { id: pick.id, title: pick.title, vault: pick.vault, urls: pick.urls, ...got }
        } catch (error) {
          return refused(error)
        }
      },
    }),
    action({
      name: "list_secret_links",
      description:
        "The vaults throne links (Settings › Connections › Linked vaults), each with its provider, vault, item (when one item only), mode (keys: every field a secret named for its label; logins: website logins for read_login), when it last synced, why it could not, how many items and how many secrets or logins it serves; and the providers throne can link to.",
      method: "GET",
      path: "secrets/links",
      run: async () => {
        const links = secrets.linked()
        return links
          ? { providers: links.providerList(), links: await links.list() }
          : { providers: [], links: [] }
      },
    }),
    action({
      name: "list_link_vaults",
      description:
        "The vaults a provider (list_secret_links names them) lets throne read, to link one.",
      method: "GET",
      path: "secrets/links/vaults",
      input: S.Struct({ provider: S.String }),
      run: async ({ provider }) => {
        try {
          return { vaults: await linksOrRefuse().vaults(provider) }
        } catch (error) {
          if (error instanceof ActionError) throw error
          if (error instanceof SecretLinkError) return refused(error)
          throw new ActionError(error instanceof Error ? error.message : String(error), 502)
        }
      },
    }),
    action({
      name: linkVaultTool,
      description:
        "Link a vault, or one item in it, so throne serves what it holds and keeps in step with it both ways: synced every few minutes (one list of the vault; only items whose version changed are read again), a linked secret changed or removed in throne is changed or removed in the vault. provider: as list_secret_links names it (1password). vault: its name or id. item: one item only (its name or id). mode keys: each field a secret named for its label (prefix before it), as an environment variable's; mode logins: each Login item a website login for read_login, read when first asked for. References throne kept to the same fields under the same names become the link's. Only on this machine's local listener; refused through Access.",
      method: "POST",
      path: "secrets/links",
      input: S.Struct({
        provider: S.String,
        vault: S.String,
        item: optional(S.String),
        mode: S.Literals(["keys", "logins"]),
        prefix: optional(S.String),
      }),
      run: async (given) => {
        const links = linksOrRefuse()
        try {
          const link = await links.link(given)
          const adopted = await secrets.adoptLinked()
          await changed?.()
          return { link, adopted: adopted.length }
        } catch (error) {
          return refused(error)
        }
      },
    }),
    action({
      name: unlinkVaultTool,
      description:
        "Unlink a vault: throne stops serving its logins and forgets what it read. Its secrets (keys) stay served, as op:// references throne keeps, read from 1Password as any reference is (keptAsReferences: how many). The vault is untouched. Only on this machine's local listener; refused through Access.",
      method: "DELETE",
      path: "secrets/links/:id",
      input: S.Struct({ id: S.String }),
      run: async ({ id }) => {
        let kept: ReadonlyArray<string> = []
        try {
          kept = await secrets.unlink(id)
        } catch (error) {
          refused(error)
        }
        await changed?.()
        return { links: await linksOrRefuse().list(), keptAsReferences: kept.length }
      },
    }),
    action({
      name: "sync_secret_links",
      description:
        "Bring the linked vaults in step now, instead of at the next sync (every few minutes): after a secret was added, changed or removed in a vault. id: one link only. Answers for each link how many items it listed, read and dropped, and why it could not.",
      method: "POST",
      path: "secrets/links/sync",
      input: S.Struct({ id: optional(S.String) }),
      run: async ({ id }) => {
        const reports = await linksOrRefuse().sync(id)
        await changed?.()
        return { reports }
      },
    }),
    action({
      name: importSecretsTool,
      description:
        "Add a secret for each field of one 1Password item, as an op://vault/item/field reference (its value stays in 1Password; throne reads it as it reads any reference, an item's fields together). item: op://vault/item, the vault and item by name or id. Each is named for its field's label, after prefix if given, and must read as an environment variable's; a name throne keeps already is left as it is. Answers what was added and what was skipped, and why. Only on this machine's local listener; refused through Access.",
      method: "POST",
      path: `${secretsPath}/import`,
      input: S.Struct({ item: S.String, prefix: optional(S.String) }),
      run: async ({ item, prefix }) => {
        // Names may have spaces ("Stripe Keys"): what is kept refers to the ids.
        const parts = /^op:\/\/([^/]+)\/([^/]+?)\/?$/.exec(item.trim())
        if (!parts) throw new ActionError("item reads op://vault/item")
        let done: Awaited<ReturnType<AgentSecrets["importItem"]>> | undefined
        try {
          done = await secrets.importItem(parts[1]!, parts[2]!, (prefix ?? "").trim())
        } catch (error) {
          refused(error)
        }
        if (done!.added.length > 0) await changed?.()
        return done!
      },
    }),
    action({
      name: removeSecretTool,
      description:
        "Remove a secret by its name, its value with it: throne stops serving it, the tap stops sending and masking it. A secret served from a linked vault (list_secrets: linked) is deleted in that vault: its field is taken out of its item there. Only on this machine's local listener; refused through Access.",
      method: "DELETE",
      path: `${secretsPath}/:name`,
      input: S.Struct({ name: S.String }),
      run: async ({ name }) => {
        try {
          await secrets.remove(name)
        } catch (error) {
          refused(error)
        }
        await changed?.()
        return answer()
      },
    }),
  ]
}
