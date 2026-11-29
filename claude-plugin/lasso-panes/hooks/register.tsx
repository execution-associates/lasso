import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

type Engine = EngineInterface

import type { Session } from '../types'

// The wire format lasso reads (lasso-pane/1): one JSON file per pane under
// ~/.lasso/mod-panes/<HERDR_PANE_ID>/ on the host the session runs on, so a
// session on another machine never has to reach lasso. Presses come back as
// lines in presses.jsonl in that folder, naming a Button by its key.
const PANE = 'session'
const TITLE = 'Session'
const BEAT_MS = 1000
// How often presses.jsonl is checked: a stat, read only when it changed, so a
// press from lasso lands within this instead of a whole beat.
const PRESS_MS = 150

const session = atom({ plugin: 'lasso-panes', key: 'session' } as const, {
  tools: [],
  recent: [],
  counter: 0,
}, { shape: 'session-1' })

// Module state: starts over on a reload, which is fine, since the next beat
// rewrites the file and the press baseline is re-read.
let dir: string | undefined
let rev = 0
let last = ''
let pressSig = ''
let busy = false
const seen = new Set<string>()

// Every Button routes through here by key, so a press in the terminal and one
// relayed from lasso run the same code.
async function act($: Engine, key: string) {
  if (key === 'inc') await update($, session, s => ({ ...s, counter: s.counter + 1 }))
  if (key === 'reset') await update($, session, () => ({ counter: 0, recent: [], tools: [] }))
}

// wire: the copy for lasso. Its Buttons carry no closure, so a beat leaves no
// press handle behind in the engine; lasso's presses arrive by key instead.
async function view($: Engine, t: any, wire = false) {
  const { Box, Text } = t
  // A table Button registers a press handle even without onPress, so the
  // wire copy writes the element as plain data instead.
  const Button = wire
    ? (p: { key: string; label: string }) => ({ type: 'Button', props: { key: p.key, label: p.label } })
    : t.Button
  const press = (key: string) => (wire ? {} : { onPress: () => act($, key) })
  const s = await read($, session)
  const top = [...s.tools].sort((a, b) => b.count - a.count).slice(0, 6)
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1}>
        <Text bold>Counter</Text>
        <Text color="success">{String(s.counter)}</Text>
        <Button key="inc" label="+1" {...press('inc')} />
        <Button key="reset" label="Reset" {...press('reset')} />
      </Box>
      <Box flexDirection="column">
        <Text bold>Tools</Text>
        {top.length === 0 && <Text dimColor>No tool calls yet.</Text>}
        {top.map(x => <Text>{`${x.tool}  ${x.count}`}</Text>)}
      </Box>
      <Box flexDirection="column">
        <Text bold>Recent</Text>
        {s.recent.map(r => <Text dimColor>{r}</Text>)}
      </Box>
    </Box>
  )
}

// The pane as plain data: built against the desktop table, so Buttons carry
// their key and label and the closures stay here.
async function publish($: Engine) {
  if (!dir) return
  const tree = await view($, $.ui.resolve({ surface: 'desktop', component: 'Pane' }), true)
  const body = JSON.stringify(tree)
  if (body !== last) { last = body; rev++ }
  await $.fs.write(`${dir}/${PANE}.json`, JSON.stringify({
    v: 1, mod: 'lasso-panes', id: PANE, title: TITLE, rev, beat: Date.now(), tree,
  }))
}

// baseline: mark what is already there as seen without acting on it (an
// earlier session in this pane wrote those).
async function readPresses($: Engine, baseline: boolean) {
  if (!dir || !(await $.fs.exists(`${dir}/presses.jsonl`))) return
  const text = String(await $.fs.read(`${dir}/presses.jsonl`))
  for (const line of text.split('\n')) {
    if (!line) continue
    let p: any
    try { p = JSON.parse(line) } catch { continue }
    if (typeof p?.nonce !== 'string' || seen.has(p.nonce)) continue
    seen.add(p.nonce)
    if (!baseline && p.id === PANE && typeof p.key === 'string') await act($, p.key)
  }
}

// The fast path: stat the press file, act and republish at once on a change.
async function pressTick($: Engine) {
  if (!dir || busy) return
  busy = true
  try {
    const file = `${dir}/presses.jsonl`
    if (!(await $.fs.exists(file))) return
    const st = await $.fs.stat(file)
    const sig = `${st.size}:${st.mtimeMs}`
    if (sig === pressSig) return
    pressSig = sig
    await readPresses($, false)
    await publish($)
  } catch (err) {
    $.ui.log(`lasso-panes: ${String(err)}`, { to: 'debug' })
  } finally {
    busy = false
  }
}

async function beat($: Engine) {
  try {
    await readPresses($, false)
    await publish($)
  } catch (err) {
    $.ui.log(`lasso-panes: ${String(err)}`, { to: 'debug' })
  }
}

async function start($: Engine) {
  void $.ui.open({ id: PANE, title: TITLE })
  const pane = await $.env.get('HERDR_PANE_ID')
  if (!pane || !/^[A-Za-z0-9:_-]{1,64}$/.test(String(pane))) return
  dir = `${await $.env.get('HOME')}/.lasso/mod-panes/${pane}`
  await readPresses($, true)
  await publish($)
  $.clock.every(BEAT_MS, () => void beat($))
  $.clock.every(PRESS_MS, () => void pressTick($))
}

async function tally($: Engine, tool: string) {
  await update($, session, s => {
    const tools = s.tools.some(x => x.tool === tool)
      ? s.tools.map(x => (x.tool === tool ? { ...x, count: x.count + 1 } : x))
      : [...s.tools, { tool, count: 1 }]
    return { ...s, tools, recent: [tool, ...s.recent].slice(0, 8) }
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await start($)
    return r
  })

  on('tool.call', async ($, e, next) => {
    await tally($, e.tool)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) =>
    view($, $.ui.resolve(e)))
}
