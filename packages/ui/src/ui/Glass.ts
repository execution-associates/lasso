// Liquid glass for a surface that floats over the page (a dialog, a menu, a
// tip, a toast): put it first among the surface's children. It is an empty
// canvas that takes no room; glass/follow.ts finds it and draws the surface's
// glass into it while liquid glass is on (Appearance), and the surface keeps
// its own plate otherwise. `panel` frosts deep, for text over a page of text;
// `chip` is for something small.
import type { Html } from "@effect/ui/html"
import type { GlassKind } from "../glass/layer.ts"

export const Glass = <M>(h: Html.H<M>, kind: GlassKind = "panel") =>
  h.canvas.class("glass").attr("aria-hidden", "true").attr("data-glass", kind)
