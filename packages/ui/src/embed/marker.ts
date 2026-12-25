/** Where `open_throne`'s result carries what is the page's alone (app-bridge.ts). */
export const viewKey = "throne/view"

/** Whether this page is throne inside Claude (embed/main.ts), not throne's own page. */
export const inClaude = (): boolean =>
  (globalThis as { __throneInClaude?: boolean }).__throneInClaude === true
