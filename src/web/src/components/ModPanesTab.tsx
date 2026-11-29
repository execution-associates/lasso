import { useQuery } from "@tanstack/react-query"
import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { ApiError, api, type ModPane, type ModPaneNode } from "@/lib/api"
import { useApp } from "@/lib/app-store"
import { cn } from "@/lib/utils"

// The Panes tab: the side panes Claude Code mods draw in the FOCUSED pane's
// session, mirrored through ~/.lasso/mod-panes on that pane's host
// (modpanes.go, claude-plugin/lasso-panes). The tree is an agent's data, so
// every element and prop is mapped by name here and nothing is spread or
// injected as markup.

const POLL_MS = 1000
// After a press, poll this fast until the mod's next drawing arrives (or the
// window ends): the mod checks for presses every 150ms, so a press shows in a
// few hundred milliseconds instead of a couple of seconds.
const FAST_MS = 100
const FAST_WINDOW_MS = 3000

type Pending = { pane: string; rev: number; key: string; until: number }

// Theme keys a mod names, onto lasso's own tokens. Anything else draws in the
// foreground color: a raw color from an agent is not painted.
const COLOR: Record<string, string> = {
  success: "text-good",
  error: "text-bad",
  warning: "text-warn",
  accent: "text-primary",
  permission: "text-primary",
  suggestion: "text-primary",
  subtle: "text-muted-foreground",
  inactive: "text-muted-foreground",
  secondaryText: "text-muted-foreground",
}

const GAP: Record<number, string> = {
  0: "gap-0",
  1: "gap-1.5",
  2: "gap-3",
  3: "gap-4",
}

type Press = (key: string) => void

// Whether a Button with this key is still in the drawing, so a press that
// raced a redraw can be sent again against the new one.
function hasButton(node: ModPaneNode, key: string): boolean {
  if (Array.isArray(node)) return node.some((c) => hasButton(c, key))
  if (!node || typeof node !== "object") return false
  if (node.type === "Button" && node.props?.key === key) return true
  return (node.children ?? []).some((c) => hasButton(c, key))
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined
}

function Node({
  node,
  press,
  pendingKey,
}: {
  node: ModPaneNode
  press: Press
  pendingKey?: string
}) {
  if (typeof node === "string" || typeof node === "number") return <>{node}</>
  if (typeof node === "boolean" || node == null) return null
  if (Array.isArray(node))
    return (
      <>
        {node.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a static drawing
          <Node key={i} node={c} press={press} pendingKey={pendingKey} />
        ))}
      </>
    )
  const p = node.props ?? {}
  const kids = (node.children ?? []).map((c, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a static drawing
    <Node key={i} node={c} press={press} pendingKey={pendingKey} />
  ))
  switch (node.type) {
    case "Box": {
      const row = p.flexDirection === "row"
      const gap = typeof p.gap === "number" ? (GAP[p.gap] ?? "gap-4") : ""
      return (
        <div
          className={cn(
            "flex min-w-0",
            row ? "flex-row flex-wrap items-center" : "flex-col",
            gap,
            p.borderStyle && "rounded-md border border-border p-2",
            p.flexGrow ? "flex-1" : ""
          )}
        >
          {kids}
        </div>
      )
    }
    case "Text":
      return (
        <span
          className={cn(
            "whitespace-pre-wrap break-words",
            p.bold && "font-semibold",
            p.italic && "italic",
            p.underline && "underline",
            p.strikethrough && "line-through",
            p.dimColor && "text-muted-foreground",
            p.mono && "font-mono",
            COLOR[str(p.color) ?? ""]
          )}
        >
          {kids}
        </span>
      )
    case "Code":
      return (
        <pre className="overflow-x-auto rounded bg-muted p-2 font-mono text-xs">
          {str(p.code) ?? kids}
        </pre>
      )
    case "Button": {
      const key = str(p.key)
      const label = str(p.label) ?? key ?? "button"
      return (
        <Button
          size="sm"
          variant={p.variant === "primary" ? "default" : "outline"}
          className={cn(
            "h-7 px-2.5",
            key && key === pendingKey && "animate-pulse"
          )}
          aria-busy={key !== undefined && key === pendingKey}
          disabled={!key}
          onClick={() => key && press(key)}
        >
          {label}
        </Button>
      )
    }
    default:
      // An element the server kept as a fragment.
      return <>{kids}</>
  }
}

function PaneCard({
  pane,
  pendingKey,
  onPress,
}: {
  pane: ModPane
  pendingKey?: string
  onPress: (pane: ModPane, key: string) => void
}) {
  const press = React.useCallback(
    (key: string) => onPress(pane, key),
    [pane, onPress]
  )
  return (
    <section
      className={cn(
        "flex flex-col gap-2 border-border border-b px-3 py-3 text-sm",
        pane.stale && "opacity-50"
      )}
    >
      <header className="flex items-baseline gap-2">
        <h3 className="font-label font-semibold text-xs uppercase tracking-wide">
          {pane.title}
        </h3>
        <span className="text-muted-foreground text-xs">{pane.mod}</span>
        {pane.stale && (
          <span className="ml-auto text-muted-foreground text-xs">
            not running
          </span>
        )}
      </header>
      <Node
        node={pane.tree}
        press={pane.stale ? () => {} : press}
        pendingKey={pendingKey}
      />
    </section>
  )
}

export function ModPanesTab({ active }: { active: boolean }) {
  const { activePaneID, host } = useApp()
  const [pending, setPending] = React.useState<Pending | null>(null)
  const pendingRef = React.useRef(pending)
  pendingRef.current = pending
  const q = useQuery({
    queryKey: ["mod-panes", host, activePaneID],
    queryFn: () => api.modPanes.list(activePaneID ?? ""),
    enabled: active && !!activePaneID,
    refetchInterval: () => {
      if (!active) return false
      const p = pendingRef.current
      return p && Date.now() < p.until ? FAST_MS : POLL_MS
    },
  })
  const { data, refetch } = q

  // The press is answered once the mod's drawing moves past the one pressed,
  // or the fast window runs out.
  React.useEffect(() => {
    if (!pending) return
    const cur = data?.panes.find((p) => `${p.mod}/${p.id}` === pending.pane)
    if (!cur || cur.rev !== pending.rev || Date.now() >= pending.until)
      setPending(null)
  }, [data, pending])

  const onPress = React.useCallback(
    (pane: ModPane, key: string) => {
      if (!activePaneID) return
      const id = `${pane.mod}/${pane.id}`
      const send = (rev: number) =>
        api.modPanes.press({
          pane: activePaneID,
          mod: pane.mod,
          id: pane.id,
          key,
          rev,
        })
      setPending({
        pane: id,
        rev: pane.rev,
        key,
        until: Date.now() + FAST_WINDOW_MS,
      })
      send(pane.rev)
        .then(() => void refetch())
        .catch(async (e: unknown) => {
          // A quick second click can race the redraw of the first one: when
          // the same button is still there, send it again against the drawing
          // now on disk rather than dropping it.
          if (e instanceof ApiError && e.status === 409) {
            const fresh = (await refetch()).data?.panes.find(
              (p) => `${p.mod}/${p.id}` === id
            )
            if (fresh && !fresh.stale && hasButton(fresh.tree, key)) {
              setPending({
                pane: id,
                rev: fresh.rev,
                key,
                until: Date.now() + FAST_WINDOW_MS,
              })
              return send(fresh.rev).then(() => void refetch())
            }
          }
          throw e
        })
        .catch((e: Error) => {
          setPending(null)
          toast.error(e.message)
        })
    },
    [activePaneID, refetch]
  )

  if (!activePaneID)
    return <Empty>Focus a pane to see the panes its session draws.</Empty>
  if (q.error) return <Empty>{(q.error as Error).message}</Empty>
  const panes = data?.panes ?? []
  if (data && panes.length === 0)
    return (
      <Empty>
        No mod panes in this session. A Claude Code session with the lasso-panes
        mod shows its panes here.
      </Empty>
    )
  return (
    <div className="h-full overflow-y-auto">
      {panes.map((p) => (
        <PaneCard
          key={`${p.mod}/${p.id}`}
          pane={p}
          pendingKey={
            pending?.pane === `${p.mod}/${p.id}` ? pending.key : undefined
          }
          onPress={onPress}
        />
      ))}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="p-4 text-muted-foreground text-sm">{children}</div>
}
