import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Wire } from '../types'
// @ts-ignore: built from ../app (mise run sidebar:build), a plain ES module
import { fire, start } from './vendor/sidebar.js'

type Engine = EngineInterface

// lasso's sidebar, drawn in a Claude Code pane. The Effect UI app in ../app
// owns every bit of state and talks to lasso; this module only (1) gives it a
// way to reach lasso's local listener, (2) draws each tree its host commits
// with the surface's own elements, and (3) hands input back by element id.
//
// It reaches lasso at LASSO_LISTEN (default 127.0.0.1:8090) with UI_AUTH when
// set, the same as `lasso ask-hook`. A session on a machine lasso drives has
// no lasso to reach: a machine lasso drives is never a client of lasso, so the
// pane says lasso is not reachable there.
const PANE = 'lasso'
const TITLE = 'lasso'
const tree = atom({ plugin: 'lasso-sidebar', key: 'tree' } as const, [], { shape: 'tree-1' })

let app: any

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

// Tag to element. Props were set by the app on purpose and pass through; the
// surface validates them. Interactive elements are keyed by the host's stable
// element id, so focus survives a redraw.
function draw(t: any, nodes: Wire[]): any[] {
  const out: any[] = []
  for (const n of nodes) {
    if (typeof n === 'string') { out.push(n); continue }
    const p: any = { ...n.props }
    const kids = draw(t, n.children)
    const key = `e${n.id}`
    switch (n.tag) {
      case 'box': out.push(h(t.Box, p, ...kids)); break
      case 'text': out.push(h(t.Text, p, ...kids)); break
      case 'button':
        out.push(h(t.Button, { ...p, key, label: str(p.label) ?? 'button', onPress: () => fire(n.id, 'press') }))
        break
      case 'input':
        out.push(h(t.Input, { ...p, key, onSubmit: (value: string) => fire(n.id, 'submit', { value }) }))
        break
      case 'select':
        out.push(h(t.Select, { ...p, key, onSelect: (value: string) => fire(n.id, 'select', { value }) }))
        break
      default: out.push(h(t.Box, {}, ...kids))
    }
  }
  return out
}

async function view($: Engine, t: any) {
  const nodes = await read($, tree)
  return h(t.Box, { flexDirection: 'column' }, ...draw(t, nodes)) as any
}

async function commit($: Engine, nodes: Wire[]) {
  await update($, tree, () => nodes)
}

async function request($: Engine, base: string, auth: string | undefined, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (auth) headers.authorization = `Basic ${btoa(auth)}`
  const r = await $.http.fetch(`${base}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, text: r.text }
}

async function begin($: Engine) {
  await $.command.register({ name: 'lasso', description: "Open lasso's sidebar: agents, inbox and usage" })
  if (app) return
  const listen = String((await $.env.get('LASSO_LISTEN')) || '127.0.0.1:8090')
  const base = /^https?:\/\//.test(listen) ? listen.replace(/\/$/, '') : `http://${listen}`
  const auth = (await $.env.get('UI_AUTH')) || undefined
  app = start(
    (method: string, path: string, body?: unknown) => request($, base, auth ? String(auth) : undefined, method, path, body),
    (nodes: Wire[]) => void commit($, nodes),
    (err: unknown) => $.ui.log(`lasso-sidebar: ${String(err)}`, { to: 'debug' }),
  )
  void $.ui.open({ id: PANE, title: TITLE })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await begin($)
    return r
  })

  on('command.run', { command: 'lasso' }, async $ => {
    // Asked for, so it takes the keyboard: 1 2 3 switch tabs, Tab walks it.
    await $.ui.open({ id: PANE, title: TITLE, focus: true })
    return { text: 'lasso sidebar open. Esc gives the keyboard back.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (typeof e.props.bodyColumns === 'number') app?.setColumns(e.props.bodyColumns)
    return view($, $.ui.resolve(e))
  })
}
