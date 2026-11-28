/** Joins class lists, dropping the falsy ones: the primitives' one helper. */
export const cx = (...parts: ReadonlyArray<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ")
