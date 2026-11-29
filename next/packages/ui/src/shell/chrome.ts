// The browser's own chrome in the active theme's colour: the page root's
// background (what shows above the app, under an iPhone's status bar when
// lasso is on the home screen, and past the ends of an overscroll) and the
// `theme-color` a browser tints its bar with. The theme's colours are set on
// `.app`, which the root cannot read, so this mirrors them up.
import { Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"

const paint = (color: string, scheme: string) => {
  const root = document.documentElement
  root.style.backgroundColor = color
  root.style.colorScheme = scheme
  document.body.style.backgroundColor = color
  // The server's page carries one theme-color per scheme (server chrome.ts);
  // the theme on screen now is the one to show, whatever the scheme.
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
  if (metas.length === 0) {
    const meta = document.createElement("meta")
    meta.name = "theme-color"
    document.head.append(meta)
    metas.push(meta)
  }
  for (const meta of metas) {
    meta.removeAttribute("media")
    meta.content = color
  }
}

export const PaintChrome = Mount.makeStream(
  "PaintChrome",
  { args: { color: Schema.String, scheme: Schema.String } },
  (_node: HTMLElement, _args, changes) =>
    Stream.callback<never>(
      Effect.fnUntraced(function* () {
        // `changes` starts with the current args, then each new theme.
        yield* Stream.runForEach(changes, ({ color, scheme }) =>
          Effect.sync(() => paint(color, scheme)),
        ).pipe(Effect.forkScoped)
      }),
    ),
)
