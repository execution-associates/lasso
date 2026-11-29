export type ToolTally = { tool: string; count: number }
export type Session = { tools: ToolTally[]; recent: string[]; counter: number }

declare module 'claude-code' {
  interface PluginState {
    'lasso-panes': { session: Shaped<Session> }
  }
}
