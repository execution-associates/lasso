// Secret providers: vaults outside throne it can link to (secret-links.ts) and
// serve from, kept in step both ways. Throne's own sealed store
// (agent-secrets.ts) needs none of them; 1Password is the first.

export interface ProviderVault {
  readonly id: string
  readonly name: string
}

/** An item as a vault lists it: no values, and a version that changes with every edit. */
export interface ProviderItemSummary {
  readonly id: string
  readonly title: string
  readonly version: number
  readonly category: string
  readonly urls: ReadonlyArray<string>
  /** What the vault shows under the title (a login's username), never a secret. */
  readonly subtitle?: string
}

export interface ProviderField {
  readonly id: string
  readonly label: string
  readonly value?: string
  /** USERNAME, PASSWORD, NOTES: what the field is to its item. */
  readonly purpose?: string
  /** CONCEALED, STRING, OTP, … */
  readonly type?: string
  readonly section?: { readonly id?: string; readonly label?: string }
}

export interface ProviderItem extends ProviderItemSummary {
  readonly vault: { readonly id: string; readonly name?: string }
  readonly fields: ReadonlyArray<ProviderField>
}

export class ProviderError extends Error {}

export interface SecretProvider {
  /** "1password" */
  readonly id: string
  /** As people call it: "1Password". */
  readonly label: string
  listVaults(): Promise<ReadonlyArray<ProviderVault>>
  listItems(vault: string): Promise<ReadonlyArray<ProviderItemSummary>>
  readItem(vault: string, item: string): Promise<ProviderItem>
  /** Sets one field's value (by id), the item's other fields as they are. */
  setField(vault: string, item: string, field: string, value: string): Promise<void>
  /** Takes one field (by id) out of its item. */
  deleteField(vault: string, item: string, field: string): Promise<void>
}
