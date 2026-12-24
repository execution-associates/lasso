// 1Password as a secret provider, over the `op` CLI. Every call asks
// 1Password itself (OP_NO_CACHE=1 to titan's caching `op` wrapper): throne
// keeps its own cache (secret-links.ts), and a list it compares versions in
// must be the vault as it is now. A value written goes in a 0600 template
// file, never on a command line, where any process could read it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  ProviderError,
  type ProviderField,
  type ProviderItem,
  type ProviderItemSummary,
  type ProviderVault,
  type SecretProvider,
} from "./index.ts"

/** What `op` printed, or undefined when it failed; its stderr is not kept (it can quote more). */
export type OpRunner = (argv: ReadonlyArray<string>) => Promise<string | undefined>

export const runOp: OpRunner = async (argv) => {
  const child = Bun.spawn(["op", ...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, OP_NO_CACHE: "1" },
  })
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  return code === 0 ? text : undefined
}

interface OpItem {
  id: string
  title: string
  version?: number
  category?: string
  vault: { id: string; name?: string }
  urls?: Array<{ href?: string }>
  additional_information?: string
  fields?: Array<Record<string, unknown>>
}

const summary = (item: OpItem): ProviderItemSummary => ({
  id: item.id,
  title: item.title,
  version: typeof item.version === "number" ? item.version : 0,
  category: item.category ?? "",
  urls: (item.urls ?? []).flatMap((one) => (typeof one.href === "string" ? [one.href] : [])),
  ...(typeof item.additional_information === "string" && item.additional_information !== ""
    ? { subtitle: item.additional_information }
    : {}),
})

const field = (raw: Record<string, unknown>): ProviderField => {
  const section = raw.section as { id?: string; label?: string } | undefined
  return {
    id: String(raw.id ?? ""),
    label: String(raw.label ?? raw.id ?? ""),
    ...(typeof raw.value === "string" ? { value: raw.value } : {}),
    ...(typeof raw.purpose === "string" ? { purpose: raw.purpose } : {}),
    ...(typeof raw.type === "string" ? { type: raw.type } : {}),
    ...(section && (section.id || section.label) ? { section } : {}),
  }
}

const json = <T>(text: string | undefined, what: string): T => {
  if (text === undefined) throw new ProviderError(`1Password could not read ${what}`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ProviderError(`1Password answered ${what} with something not JSON`)
  }
}

export class OnePassword implements SecretProvider {
  readonly id = "1password"
  readonly label = "1Password"

  constructor(
    /** Where a template is written for a moment: a directory only throne reads. */
    private readonly scratch: string,
    private readonly op: OpRunner = runOp,
  ) {}

  /** Templates left by a throne that stopped mid-write: each holds a whole item's values. */
  async clean(): Promise<void> {
    await rm(this.scratch, { recursive: true, force: true })
  }

  async listVaults(): Promise<ReadonlyArray<ProviderVault>> {
    const vaults = json<Array<{ id: string; name: string }>>(
      await this.op(["vault", "list", "--format=json"]),
      "its vaults",
    )
    return vaults.map(({ id, name }) => ({ id, name }))
  }

  async listItems(vault: string): Promise<ReadonlyArray<ProviderItemSummary>> {
    const items = json<Array<OpItem>>(
      await this.op(["item", "list", `--vault=${vault}`, "--format=json"]),
      `vault ${vault}`,
    )
    if (!Array.isArray(items)) throw new ProviderError(`1Password answered vault ${vault} oddly`)
    return items.map(summary)
  }

  async readItem(vault: string, item: string): Promise<ProviderItem> {
    const raw = await this.raw(vault, item)
    return { ...summary(raw), vault: raw.vault, fields: (raw.fields ?? []).map(field) }
  }

  async setField(vault: string, item: string, fieldId: string, value: string): Promise<void> {
    await this.edit(vault, item, (fields) => {
      const found = fields.find((one) => one.id === fieldId)
      if (!found) throw new ProviderError(`op://${vault}/${item} has no field ${fieldId}`)
      found.value = value
      return fields
    })
  }

  async deleteField(vault: string, item: string, fieldId: string): Promise<void> {
    await this.edit(vault, item, (fields) => {
      if (!fields.some((one) => one.id === fieldId)) {
        throw new ProviderError(`op://${vault}/${item} has no field ${fieldId}`)
      }
      return fields.filter((one) => one.id !== fieldId)
    })
  }

  private async raw(vault: string, item: string): Promise<OpItem> {
    // `--` and `--vault=`: a name that starts with "-" is a name, never a flag.
    const raw = json<OpItem>(
      await this.op(["item", "get", `--vault=${vault}`, "--format=json", "--", item]),
      `op://${vault}/${item}`,
    )
    if (!Array.isArray(raw?.fields) || typeof raw.id !== "string" || !raw.vault?.id) {
      throw new ProviderError(`1Password answered op://${vault}/${item} without its fields`)
    }
    return raw
  }

  /**
   * The item read now, its fields changed, written back whole as a template:
   * the one way `op` takes a value without a command line.
   */
  private async edit(
    vault: string,
    item: string,
    change: (fields: Array<Record<string, unknown>>) => Array<Record<string, unknown>>,
  ): Promise<void> {
    const raw = await this.raw(vault, item)
    const template = { ...raw, fields: change((raw.fields ?? []).map((one) => ({ ...one }))) }
    await mkdir(this.scratch, { recursive: true, mode: 0o700 })
    const dir = await mkdtemp(join(this.scratch, "op-"))
    try {
      const file = join(dir, "item.json")
      await writeFile(file, JSON.stringify(template), { mode: 0o600 })
      const done = await this.op([
        "item",
        "edit",
        raw.id,
        `--vault=${raw.vault.id}`,
        `--template=${file}`,
        "--format=json",
      ])
      if (done === undefined)
        throw new ProviderError(`1Password refused to change op://${vault}/${item}`)
      // An edit is one version on from what it was made from; more means someone else
      // edited the item in between, and this write, the whole item, may have undone theirs.
      const after = (() => {
        try {
          return (JSON.parse(done) as { version?: unknown }).version
        } catch {
          return undefined
        }
      })()
      if (
        typeof after === "number" &&
        typeof raw.version === "number" &&
        after !== raw.version + 1
      ) {
        throw new ProviderError(
          `op://${vault}/${item} was changed by someone else at the same time; check its fields in 1Password`,
        )
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
