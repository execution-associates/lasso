export type DocLevel = "none" | "view" | "edit" | "manage"

export interface DocAccess {
  levelOf(caller: string, docId: string): DocLevel
  ownerName(docId: string): string
}

// Applied only after the listener has admitted an owner request or a tool acting for the owner.
export const ownerAccess: DocAccess = {
  levelOf: () => "manage",
  ownerName: () => "owner",
}
