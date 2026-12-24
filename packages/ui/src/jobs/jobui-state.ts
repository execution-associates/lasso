// A job's UI tab, what does not draw: its state (the spec's own, under
// throne's: the job, its runs, its last output), JSON pointers into it, and the
// actions an element's `on` binds, carried out in order. JobUi.ts draws.
import { jobUiOwnPaths, type JobUiSpec } from "@throne/protocol"
import { resolveActionParam } from "@json-render/core"

export type State = Record<string, unknown>

/** A change to the spec's own state: the value at a path (undefined: removed). */
export interface Op {
  readonly path: string
  readonly value: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A JSON pointer's segments: "/form/name" is ["form", "name"]. */
export const segments = (path: string): ReadonlyArray<string> =>
  path === "" || path === "/"
    ? []
    : path
        .replace(/^\//, "")
        .split("/")
        .map((one) => one.replaceAll("~1", "/").replaceAll("~0", "~"))

export const getAt = (state: unknown, path: string): unknown => {
  let at: unknown = state
  for (const one of segments(path)) {
    if (Array.isArray(at)) at = at[Number(one)]
    else if (isRecord(at)) at = at[one]
    else return undefined
  }
  return at
}

const unsafe = new Set(["__proto__", "prototype", "constructor"])

/** The state with the value at `path` (undefined removes it), the rest shared. */
export const setAt = (state: unknown, path: string, value: unknown): unknown => {
  const [head, ...rest] = segments(path)
  if (head === undefined) return value
  if (unsafe.has(head)) return state
  const tail = rest.length === 0 ? "" : `/${rest.join("/")}`
  if (Array.isArray(state)) {
    const index = head === "-" ? state.length : Number(head)
    if (!Number.isInteger(index) || index < 0) return state
    const next = [...state]
    if (value === undefined && rest.length === 0) next.splice(index, 1)
    else next[index] = setAt(state[index], tail, value)
    return next
  }
  const base = isRecord(state) ? state : {}
  if (value === undefined && rest.length === 0) {
    const { [head]: _gone, ...kept } = base
    return kept
  }
  // A missing level is an array where the next segment is an index.
  const child = base[head] ?? (/^\d+$|^-$/.test(rest[0] ?? "") ? [] : {})
  return { ...base, [head]: setAt(child, tail, value) }
}

/** Whether a path is throne's (its job, runs, output…), which only throne writes. */
export const thrones = (path: string): boolean => jobUiOwnPaths.includes(segments(path)[0] ?? "")

/** The spec's own state as it starts. */
export const seedOf = (spec: JobUiSpec): State =>
  isRecord(spec.state) ? (structuredClone(spec.state) as State) : {}

/** The own state with the ops done in order, throne's paths left alone. */
export const applyOps = (own: State, ops: ReadonlyArray<Op>): State =>
  ops.reduce<State>(
    (state, op) => (thrones(op.path) ? state : (setAt(state, op.path, op.value) as State)),
    own,
  )

/** A binding as an element's `on` holds it, its params resolved when it was drawn. */
export interface Binding {
  readonly action: string
  readonly params?: Record<string, unknown>
  readonly confirm?: { readonly title?: string; readonly message?: string }
  readonly onSuccess?: unknown
  readonly onError?: unknown
}

/** What carrying out a list of bindings did. */
export interface Outcome {
  readonly ops: ReadonlyArray<Op>
  /** The run a run action started. */
  readonly started?: unknown
  readonly error: string | null
  readonly refresh: boolean
  /** A throne path or an https address to open. */
  readonly open?: string
}

/** What actions reach outside the state with. */
export interface Effects {
  readonly run: (input: unknown) => Promise<unknown>
  readonly send: (run: string, topic: string, value: unknown) => Promise<void>
  readonly confirm: (text: string) => boolean
}

const asBindings = (value: unknown): ReadonlyArray<Binding> =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).filter(
    (one): one is Binding => isRecord(one) && typeof one.action === "string",
  )

/** An element's bindings for one event, their params resolved against what is drawn. */
export const bindingsFor = (
  on: Record<string, unknown> | undefined,
  event: string,
  ctx: Parameters<typeof resolveActionParam>[1],
): ReadonlyArray<Binding> =>
  asBindings(on?.[event]).map((one) => ({
    ...one,
    ...(one.params === undefined
      ? {}
      : {
          params: Object.fromEntries(
            Object.entries(one.params).map(([name, value]) => [
              name,
              resolveActionParam(value, ctx),
            ]),
          ),
        }),
  }))

/** The run of this job an event goes to: the one named, if throne's /runs has it, else the newest waiting. */
const wakes = (state: State, named: unknown): string => {
  const runs = (Array.isArray(state.runs) ? state.runs : []).filter(isRecord)
  if (typeof named === "string") {
    if (!runs.some((run) => run.id === named))
      throw new Error(`${named} is no recent run of this job.`)
    return named
  }
  const found = runs.find((run) => run.status === "waiting")
  if (typeof found?.id !== "string") throw new Error("No run of this job is waiting.")
  return found.id
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Carries out bindings in order against a copy of the state: the state's
 * own actions as ops, throne's through `effects`; a step's onSuccess or
 * onError after it. The first failure stops the rest.
 */
export async function perform(
  bindings: ReadonlyArray<Binding>,
  start: State,
  effects: Effects,
): Promise<Outcome> {
  const ops: Array<Op> = []
  let state = start
  let started: unknown
  let refresh = false
  let open: string | undefined
  const set = (path: string, value: unknown) => {
    if (typeof path !== "string" || thrones(path)) return
    ops.push({ path, value })
    state = setAt(state, path, value) as State
  }
  const steps = async (handlers: unknown) => {
    for (const step of Array.isArray(handlers)
      ? handlers
      : handlers === undefined
        ? []
        : [handlers]) {
      if (!isRecord(step)) continue
      if (isRecord(step.set))
        for (const [path, value] of Object.entries(step.set))
          set(path, resolveActionParam(value, { stateModel: state }))
      else if (typeof step.navigate === "string") open = step.navigate
      else if (typeof step.action === "string") {
        const params = isRecord(step.params)
          ? Object.fromEntries(
              Object.entries(step.params).map(([name, value]) => [
                name,
                resolveActionParam(value, { stateModel: state }),
              ]),
            )
          : undefined
        await one({ action: step.action, ...(params ? { params } : {}) }, 1)
      }
    }
  }
  const one = async (binding: Binding, depth: number): Promise<void> => {
    if (depth > 8) throw new Error("actions nest too deep")
    const params = binding.params ?? {}
    if (binding.confirm) {
      const text = [binding.confirm.title, binding.confirm.message].filter(Boolean).join("\n\n")
      if (!effects.confirm(text || "Go ahead?")) throw new Cancelled()
    }
    try {
      switch (binding.action) {
        case "setState":
          set(String(params.statePath), params.value)
          break
        case "pushState": {
          const path = String(params.statePath)
          const list = getAt(state, path)
          set(path, [...(Array.isArray(list) ? list : []), params.value])
          if (typeof params.clearStatePath === "string") set(params.clearStatePath, "")
          break
        }
        case "removeState": {
          const path = String(params.statePath)
          const list = getAt(state, path)
          if (Array.isArray(list))
            set(
              path,
              list.filter((_, index) => index !== Number(params.index)),
            )
          break
        }
        case "run":
          started = await effects.run(params.input)
          // What comes after it in the chain reads the run it started.
          state = { ...state, started }
          refresh = true
          break
        case "send_event": {
          const run = wakes(state, params.run)
          if (typeof params.topic !== "string") throw new Error("send_event needs a topic.")
          await effects.send(run, params.topic, params.value ?? null)
          refresh = true
          break
        }
        case "refresh":
          refresh = true
          break
        case "open":
          if (typeof params.href === "string") open = params.href
          break
        default:
          throw new Error(`${binding.action} is no action`)
      }
    } catch (error) {
      if (error instanceof Cancelled || binding.onError === undefined) throw error
      await steps(binding.onError)
      return
    }
    await steps(binding.onSuccess)
  }
  try {
    for (const binding of bindings) await one(binding, 0)
  } catch (error) {
    if (error instanceof Cancelled) return { ops, error: null, refresh, ...(open ? { open } : {}) }
    return {
      ops,
      ...(started === undefined ? {} : { started }),
      error: messageOf(error),
      refresh,
    }
  }
  return {
    ops,
    ...(started === undefined ? {} : { started }),
    error: null,
    refresh,
    ...(open ? { open } : {}),
  }
}

class Cancelled extends Error {}

/**
 * An address an `open` or a link may go to: a throne path, or https. A path
 * with a backslash, a space or a control character is neither: a browser
 * reads "/\\host" as another site.
 */
export const openable = (href: string): "app" | "web" | undefined =>
  /^https:\/\//i.test(href)
    ? "web"
    : href.startsWith("/") &&
        !href.startsWith("//") &&
        ![...href].some((char) => char === "\\" || char.charCodeAt(0) <= 32)
      ? "app"
      : undefined

/** Whether a change at `changed` changes what `watched` holds: the same path, under it, or over it. */
export const touches = (watched: string, changed: string): boolean =>
  watched === changed || changed.startsWith(`${watched}/`) || watched.startsWith(`${changed}/`)
