export type Wire =
  | string
  | { tag: string; id: number; props: Record<string, unknown>; children: Wire[]; events: string[] }

declare module 'claude-code' {
  interface PluginState {
    'lasso-sidebar': { tree: Shaped<Wire[]> }
  }
}
