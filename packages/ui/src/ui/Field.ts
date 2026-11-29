// Inputs, selects and text areas: 28px (an area grows), 2px radius, one border.
import { cx } from "./cx.ts"

export const fieldClass = (extra?: string) =>
  cx(
    "field h-control w-full min-w-0 rounded-input border border-input bg-fill px-2 text-13 text-strong",
    "placeholder:text-muted hover:border-input-hover focus:border-accent focus:outline-none disabled:opacity-50",
    extra,
  )

export const areaClass = (extra?: string) =>
  cx(
    "field w-full min-w-0 rounded-input border border-input bg-fill px-2 py-1 text-13 text-strong",
    "placeholder:text-muted hover:border-input-hover focus:border-accent focus:outline-none",
    extra,
  )
