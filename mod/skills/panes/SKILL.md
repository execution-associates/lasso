---
name: panes
description: Open a child terminal beside yourself in lasso that draws a live UI from a JSON file you write - progress bars, a metrics dashboard, charts, tables, a log tail, markdown, or an animated shader; or a tab that shows an HTML page or a Claude artifact without leaving lasso. Panes only show: anything you need from the person goes through lasso's ask_user, never a pane. Use when work runs long enough that the person would like to watch it (a build, a migration, a batch job, a benchmark), when numbers read better as a chart or table than as chat text, to show something visual, or to show the person an artifact or an HTML report or mockup. Needs a lasso terminal ($HC_TERMINAL_ID set) and lasso's start_terminal tool.
---

# Panes

A pane is a terminal tab beside you that draws what you describe. You write `spec.json` into the
pane's folder; the pane redraws within about 150 ms.

**Panes only show. When you need anything from the person (a decision, a choice, an answer, a
go-ahead), use lasso's `ask_user`, never a pane.** The ask reaches their Inbox and their phone, and
its answer comes back to you; a pane reaches only whoever happens to be looking at this tab.

Everything runs through `pane`, in this skill's folder (the base directory given above). It needs
nothing installed: it runs on bun, lasso's own binary, or Node 22.18 and newer, whichever the
machine has, with [tui](https://github.com/vercel-labs/tui) 0.2.1 vendored beside it.

## When to use one

| The need                                                | Use                               |
| ------------------------------------------------------- | --------------------------------- |
| Show progress, live numbers or a log while you work     | a canvas                          |
| An HTML page, or a Claude artifact, shown beside you    | a page pane                       |
| Anything from the person: a decision, a choice, a reply | `ask_user`, never a pane          |
| Something to keep, share or read away from this session | an artifact or a file, not a pane |

A pane lives only as long as its terminal, and only the person at this session sees it.

## Opening a pane

Call lasso's `start_terminal` with your own terminal as the parent, so the pane opens as a tab in a
split beside you and ends with you:

```
start_terminal(parent: "$HC_TERMINAL_ID", title: "build", command: "<skill dir>/pane canvas build")
```

Use the value of `$HC_TERMINAL_ID` (read it with `echo $HC_TERMINAL_ID`), and the absolute path of
`pane`. Every child of one parent is a tab in the same split. A split always runs on its parent's
machine, so the pane, its folder and you share one filesystem.

- `pane canvas <pane>` draws `spec.json`.
- `pane demo` draws a live demo of most widgets: a quick look at what a canvas does.
- `pane dir <pane>` prints the pane's folder, and makes it.

`<pane>` is a name (its folder is `~/.cache/lasso/panes/<name>`, or under `$LASSO_PANES_DIR`) or a
path with a slash in it. Get the folder once with `pane dir <name>` and write there.

The command is typed into a shell that stays when it ends, so the person's Ctrl+C leaves a prompt in
the tab. To start the pane again, `send_terminal` the same command once that prompt is back; a line
sent while the old process is still exiting can be lost.

## Writing the spec

Write the whole file each time, atomically: to a temporary file in the same folder, then rename it
over `spec.json`. A half-written file is never read, and a broken one keeps the last good spec on
screen with `spec error: …` along the bottom.

```sh
d=$(<skill dir>/pane dir build)
cat > "$d/spec.json.tmp" <<'EOF'
{"title": "deploy", "widgets": [
  {"type": "heading", "text": "deploy storefront → production"},
  {"type": "progress", "label": "Typecheck", "value": 1},
  {"type": "progress", "label": "Tests", "value": 0.4, "detail": "480/1204"},
  {"type": "progress", "label": "Upload", "value": null, "detail": "waiting on CDN"},
  {"type": "log", "label": "output", "height": 5, "lines": ["tsc --noEmit", "warn: unused import"]}
]}
EOF
mv "$d/spec.json.tmp" "$d/spec.json"
```

The spec is `{"title": string, "widgets": [...]}`. Widgets draw top to bottom, one blank row apart.
Colors (`tone`, `color`) take `ok`, `warn`, `error`, `info`, `muted` or a `#rrggbb` hex.

| Widget      | Fields                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------- |
| `heading`   | `text`, `color`                                                                                   |
| `text`      | `text`, `tone`                                                                                    |
| `rule`      | a line across                                                                                     |
| `progress`  | `label`, `value` 0..1 (`null`: no known end, a sliding block), `detail`, `tone`                   |
| `sparkline` | `label`, `values` (numbers, newest last), `unit`, `min`, `max`, `color`                           |
| `chart`     | `label`, `height` (rows, 8), `min`, `max`, `series`: [{`name`, `values`, `color`}]                |
| `stats`     | `items`: [{`label`, `value`, `tone`, `delta` ("+8%"), `deltaTone`}], tiles in a row               |
| `table`     | `label`, `columns` (strings, or {`label`, `width`, `align`: "right"}), `rows` (arrays), `maxRows` |
| `log`       | `label`, `height` (rows, 6), `lines`: the last ones show; error and warn lines are colored        |
| `markdown`  | `text`                                                                                            |
| `shader`    | `preset` (`plasma`, `tunnel`, `torus`) or `expr`, `height`, `speed`, `label`                      |

Give a widget an `id` when it should keep its state while widgets above it come and go: a chart's
layout, a progress bar's easing. Without one it is keyed by its type and position.

A `shader` without a `height` takes the rest of the pane. `expr` is a JavaScript expression over
`x, y` (the pixel), `t` (seconds), `w, h` (the picture's size) that returns `rgb(r, g, b)` with
channels 0..1; `sin`, `cos`, `hypot` and `PI` are in scope. Example: `"rgb(x / w, y / h, 0.5 + 0.5 * sin(t))"`.
A pane whose spec has a shader when it starts draws at 30 frames a second, any other at 15.

## Reading and driving a pane: tui's MCP

Every running canvas serves [tui](https://github.com/vercel-labs/tui)'s agent protocol on a socket
only its user can open. That is how you check what the person sees, and drive a pane by its parts
rather than by keystrokes:

```sh
<skill dir>/pane snapshot build    # every drawn component with its ref, state and actions, and the screen as text
<skill dir>/pane act build '[{"ref":"…","action":"…","args":[…]}]'
```

`act` answers `ok`, an `error`, what changed and a fresh snapshot. The same two tools are an MCP
server, `<skill dir>/pane mcp <pane>` (stdio), for when you want them as tools.

### Your own tui app

When a spec isn't enough (something you navigate, a layout of your own, a game), write a tui app
and run it in a pane. tui is vendored at `<skill dir>/vendor/tui/dist`: import `runApp` and its
components from `index.js`, and give `runApp` an `agent` so you can drive it:

```ts
import { agentServer } from "<skill dir>/vendor/tui/dist/agent/index.js"
import { runApp } from "<skill dir>/vendor/tui/dist/index.js"

runApp({
  view: (frame) => {
    /* draw */
  },
  agent: agentServer({ name: "lasso-pane-explorer", allow: () => true }),
})
```

Name the agent `lasso-pane-<pane>` and `pane snapshot`, `pane act` and `pane mcp` drive it as
`<pane>` (here `explorer`). Open it the same way as a canvas, through `start_terminal` with
`command: "bun /abs/path/app.ts"` (or `node`, 22.18 and newer). Read `vendor/tui/dist/*.d.ts` for
the components.

An app you build is for showing things and for you to drive. It is not a way to ask the person
anything: put every question in `ask_user`, even when the app could take input.

## Page panes: HTML and artifacts

A page pane is a tab beside you that shows an HTML file instead of a terminal: a report, a mockup,
a chart in the browser's own drawing, or a Claude artifact. Give `start_terminal` the file's
absolute path as `page`, with your terminal as `parent`:

```
start_terminal(parent: "$HC_TERMINAL_ID", title: "report", page: "/abs/path/report.html")
```

Put the file in a pane's folder (`pane dir <name>`). The tab loads the page again within about a second each time the file changes, so redraw it by rewriting the file
(atomically, as with a spec). It ends with you, like any pane.

### Showing a Claude artifact

To show a Claude artifact without leaving lasso:

1. Read it with the artifacts tools' `read_artifact`.
2. Write its HTML to `index.html` in a pane folder, **exactly as returned**. Leave out the
   `untrusted-document-…` tag that wraps it.
3. Open that file as a page.

What you see is a copy. To show a newer version, read the artifact again and rewrite the file.

### What a page can't do

The page runs in a sandbox with an origin of its own. Its script, styles, fonts and pictures from
the web all work, but it can't reach lasso, read lasso's cookies or call `/api`.

Anything that needs claude.ai's own runtime doesn't work: an artifact's connectors, asking Claude,
its stored data, or a second file (only `index.html` is read).

You can't click the page or read its screen, and the page can't send you anything. Ask the person
with `ask_user`, not with a form in the page.

## Limits

- tui's API is experimental; this skill pins 0.2.1, and the spec formats here are this skill's own.
- On a machine with neither bun, lasso, nor Node 22.18+, `pane` says so and stops.
- A canvas is drawn only in its terminal, and a page only in lasso's tab.
