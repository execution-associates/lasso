#!/usr/bin/env bun
// A 1Password CLI for tests: the vaults are a JSON file (FAKE_OP_FILE), and
// every call is counted there, so a test can say how much of the quota a
// round spent. It answers what throne asks of `op`: vault list, item list,
// item get, item edit --template and read, as `op` 2.x prints them.
import { readFileSync, writeFileSync } from "node:fs"

export interface FakeField {
  id: string
  label: string
  type?: string
  purpose?: string
  value?: string
}

export interface FakeItem {
  id: string
  title: string
  version: number
  category: string
  vault: { id: string; name: string }
  urls?: Array<{ href: string; primary?: boolean }>
  additional_information?: string
  fields: Array<FakeField>
}

export interface FakeVaults {
  vaults: Array<{ id: string; name: string }>
  items: Array<FakeItem>
  calls: Record<string, number>
}

const flag = (argv: ReadonlyArray<string>, name: string) =>
  argv.find((one) => one.startsWith(`--${name}=`))?.slice(name.length + 3)

/** One call: what `op` prints, or undefined for a failing exit. */
export function fakeOp(state: FakeVaults, argv: ReadonlyArray<string>): string | undefined {
  const [noun, verb] = argv
  const key = noun === "read" ? "read" : `${noun} ${verb}`
  state.calls[key] = (state.calls[key] ?? 0) + 1
  const vaultOf = (given: string | undefined) =>
    state.vaults.find((one) => one.id === given || one.name === given)
  if (noun === "read") {
    const parts = /^op:\/\/([^/]+)\/([^/]+)\/([^/?]+)$/.exec(argv[argv.length - 1] ?? "")
    if (!parts) return undefined
    const vault = vaultOf(parts[1])
    const item = state.items.find(
      (one) => one.vault.id === vault?.id && (one.id === parts[2] || one.title === parts[2]),
    )
    const field = item?.fields.find((one) => one.id === parts[3] || one.label === parts[3])
    return field?.value
  }
  if (key === "vault list") return JSON.stringify(state.vaults)
  if (key === "item list") {
    const vault = vaultOf(flag(argv, "vault"))
    if (!vault) return undefined
    return JSON.stringify(
      state.items
        .filter((one) => one.vault.id === vault.id)
        .map(({ fields: _fields, ...rest }) => rest),
    )
  }
  if (key === "item get") {
    const vault = vaultOf(flag(argv, "vault"))
    const name = argv[argv.indexOf("--") + 1]
    const item = state.items.find(
      (one) => one.vault.id === vault?.id && (one.id === name || one.title === name),
    )
    return item ? JSON.stringify(item) : undefined
  }
  if (key === "item edit") {
    const file = flag(argv, "template")
    const id = argv[2]
    const index = state.items.findIndex((one) => one.id === id)
    if (!file || index < 0) return undefined
    const template = JSON.parse(readFileSync(file, "utf8")) as FakeItem
    const before = state.items[index]!
    state.items[index] = { ...before, fields: template.fields, version: before.version + 1 }
    return JSON.stringify(state.items[index])
  }
  return undefined
}

if (import.meta.main) {
  const file = process.env.FAKE_OP_FILE
  if (!file) process.exit(2)
  const state = JSON.parse(readFileSync(file, "utf8")) as FakeVaults
  const out = fakeOp(state, process.argv.slice(2))
  writeFileSync(file, JSON.stringify(state, null, 2))
  if (out === undefined) process.exit(1)
  process.stdout.write(out)
}
