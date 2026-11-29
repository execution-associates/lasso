// Small builders over `h.el` for the tags the mod maps onto Claude Code's
// elements: box, text, button, input, select, progress. Props go on as
// element props; undefined ones are left off.

type H = any
type Child = unknown
// Optional props also take undefined (exactOptionalPropertyTypes), so a
// caller can pass a computed maybe-value.
type Loose<T> = { [K in keyof T]?: T[K] | undefined }

const el = (h: H, tag: string, props: Record<string, unknown>, children: Child[]) => {
  let e = h.el(tag)
  for (const [k, v] of Object.entries(props)) if (v !== undefined) e = e.prop(k, v)
  const kids = children.flat().filter((c) => c !== false && c !== null && c !== undefined)
  return kids.length > 0 ? e.children(...kids) : e
}

export type BoxProps = Loose<{
  flexDirection?: "row" | "column"
  flexGrow?: number
  flexShrink?: number
  alignItems?: "flex-start" | "center" | "flex-end" | "stretch"
  justifyContent?: "flex-start" | "center" | "flex-end" | "space-between"
  gap?: number
  columnGap?: number
  width?: number | string
  minWidth?: number
  padding?: number
  paddingX?: number
  paddingY?: number
  marginTop?: number
  borderStyle?: "round" | "single" | "bold" | "double"
  borderColor?: string
  borderDimColor?: boolean
  backgroundColor?: string
  hover?: { backgroundColor?: string; borderColor?: string }
  key?: string
}>

export type TextProps = Loose<{
  color?: string
  backgroundColor?: string
  bold?: boolean
  dimColor?: boolean
  italic?: boolean
  inverse?: boolean
  strikethrough?: boolean
  underline?: boolean
  wrap?: "wrap" | "truncate-end" | "truncate-middle"
  hover?: { color?: string; bold?: boolean }
}>

export const box = (h: H, props: BoxProps, ...children: Child[]) => el(h, "box", props, children)
export const row = (h: H, props: BoxProps, ...children: Child[]) =>
  el(h, "box", { flexDirection: "row", ...props }, children)
export const col = (h: H, props: BoxProps, ...children: Child[]) =>
  el(h, "box", { flexDirection: "column", ...props }, children)
export const text = (h: H, props: TextProps, ...children: Child[]) => el(h, "text", props, children)

export const button = (
  h: H,
  props: { label: string; hotkey?: string; plain?: true; dimColor?: boolean; variant?: "primary" | "secondary" },
  onPress: unknown
) => el(h, "button", props, []).on("press", onPress)

export const input = (
  h: H,
  props: { placeholder?: string; value?: string; submitLabel?: string; label?: string },
  onSubmit: (p: { value: string }) => unknown
) => el(h, "input", props, []).on("submit", onSubmit)

export const progress = (h: H, props: { label: string; value: number; max: number; valueText?: string; color?: string }) =>
  el(h, "progress", props, [])
