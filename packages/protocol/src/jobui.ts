// A job's own UI, its UI tab: either a json-render spec
// (https://github.com/vercel-labs/json-render) drawn with throne's components
// from the catalog below, or an HTML document drawn in a sandboxed frame like
// a page. The server checks one as a job is saved (checkJobUi) and the tools'
// descriptions carry the catalog (jobUiHelp); the UI draws it (JobUi.ts).

/** A json-render element: its component, its props, the keys of its children. */
export interface JobUiElement {
  readonly type: string
  readonly props?: Record<string, unknown>
  readonly children?: ReadonlyArray<string>
  readonly visible?: unknown
  readonly on?: Record<string, unknown>
  readonly repeat?: { readonly statePath: string; readonly key?: string }
  readonly watch?: Record<string, unknown>
}

/** A json-render spec: a flat map of elements, the root's key, and the state it starts with. */
export interface JobUiSpec {
  readonly root: string
  readonly elements: Record<string, JobUiElement>
  readonly state?: Record<string, unknown>
}

/** A job's UI: a spec, or a whole HTML document. */
export type JobUi = { readonly spec: JobUiSpec } | { readonly html: string }

interface Component {
  /** Its props, as the tools' descriptions say them. */
  readonly props: string
  /** The events its `on` can bind. */
  readonly events?: ReadonlyArray<string>
  /** Whether it draws its children. */
  readonly children?: boolean
}

/** The components a spec may name. */
export const jobUiComponents = {
  Stack: {
    props:
      'direction ("vertical" | "horizontal"), gap ("sm" | "md" | "lg"), align ("start" | "center" | "end"), wrap',
    children: true,
  },
  Grid: { props: "columns (1 to 4; one on a phone)", children: true },
  Card: { props: "title, description", children: true },
  Separator: { props: "" },
  Heading: { props: "text, level (1 to 3)" },
  Text: { props: 'text, tone ("muted" | "ok" | "warn" | "error"), mono' },
  Markdown: { props: "text" },
  Badge: { props: 'text, tone ("neutral" | "accent" | "outline")' },
  Alert: { props: 'title, message, tone ("info" | "ok" | "warn" | "error")' },
  Stat: { props: 'label, value, detail, tone ("ok" | "warn" | "error")' },
  Progress: { props: "label, value (0 to 1, or null when unknown), detail" },
  Table: {
    props:
      'columns ([{key, label, align: "left" | "right"}], or strings that are both key and label), rows (objects by key, or arrays in column order), empty (what an empty table says)',
  },
  Json: { props: "value, label: any JSON, pretty-printed" },
  Image: { props: "src (https or data:), alt" },
  Link: { props: "label, href (https, or a throne path such as /jobs)" },
  Runs: { props: 'runs (default { "$state": "/runs" }), limit' },
  Button: {
    props: 'label, variant ("primary" | "secondary" | "quiet" | "danger"), disabled',
    events: ["press"],
  },
  Input: {
    props:
      'label, value (bind it: { "$bindState": "/form/name" }), placeholder, type ("text" | "number" | "email" | "url" | "date" | "time"), disabled',
    events: ["change", "submit"],
  },
  Textarea: { props: "label, value (bind it), placeholder, rows", events: ["change"] },
  Select: {
    props: "label, value (bind it), options ([{label, value}], or strings)",
    events: ["change"],
  },
  Checkbox: { props: "label, checked (bind it)", events: ["change"] },
  Switch: { props: "label, checked (bind it)", events: ["change"] },
} satisfies Record<string, Component>

export type JobUiComponent = keyof typeof jobUiComponents

/** What an element's `on` can do, by name: json-render's state actions and throne's own. */
export const jobUiActions = {
  run: 'run this job now; params.input is the run\'s input (any JSON, e.g. { "$state": "/form" }; its settings\' input when left out). /started is the run it started',
  refresh: "read the job and its runs again now (they are read every 3 seconds anyway)",
  send_event:
    "send_run_event: params.topic, params.value, params.run (the newest run waiting when left out), waking a waitFor(topic)",
  open: "params.href: a throne path (/runs/<id>) or an https address, opened",
  setState: "params.statePath, params.value",
  pushState:
    "params.statePath (an array), params.value, params.clearStatePath (set to empty after)",
  removeState: "params.statePath (an array), params.index",
} as const

export type JobUiAction = keyof typeof jobUiActions

/** What throne keeps in a spec's state, read again every 3 seconds; the rest is the spec's own. */
export const jobUiState = {
  "/job": "{name, description, enabled, revision}",
  "/runs":
    "the last 10 runs, newest first: {id, n, status, step, trigger_kind, started_at, ended_at, error, href}",
  "/last": "the newest run, or null",
  "/output": "the output of the newest run that succeeded, or null",
  "/started": "the run the last run action started, or null",
  "/error": "why the last action failed, or null",
} as const

/** The paths throne writes, which a spec's own state never sets. */
export const jobUiOwnPaths = Object.keys(jobUiState).map((path) => path.slice(1))

/** What a UI may weigh, its spec as JSON or its document. */
export const jobUiLimit = 512 * 1024

const kept = new Set(["visible", "on", "repeat", "watch", "children"])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Why a UI could not be drawn, or null when it can. */
export function checkJobUi(ui: unknown): string | null {
  if (!isRecord(ui)) return "a UI is {spec} or {html}"
  const keys = Object.keys(ui)
  if (keys.length !== 1 || (keys[0] !== "spec" && keys[0] !== "html"))
    return "a UI is {spec} or {html}, one of them"
  if ("html" in ui) {
    if (typeof ui.html !== "string" || ui.html.trim() === "") return "html is a whole document"
    if (ui.html.length > jobUiLimit) return "a UI's html is at most 512 KB"
    return null
  }
  const spec = ui.spec
  if (!isRecord(spec)) return "spec is {root, elements, state?}"
  if (JSON.stringify(spec).length > jobUiLimit) return "a UI's spec is at most 512 KB"
  if (typeof spec.root !== "string" || spec.root === "") return "spec.root names an element"
  if (!isRecord(spec.elements)) return "spec.elements is a map of elements by key"
  const elements = spec.elements
  if (!Object.hasOwn(elements, spec.root)) return `spec.root ${spec.root} is no element`
  if (spec.state !== undefined) {
    if (!isRecord(spec.state)) return "spec.state is an object"
    const own = jobUiOwnPaths.find((path) => Object.hasOwn(spec.state as object, path))
    if (own)
      return `spec.state.${own} is throne's (${jobUiState[`/${own}` as keyof typeof jobUiState]})`
  }
  for (const [key, element] of Object.entries(elements)) {
    if (!isRecord(element)) return `${key} is no element`
    if (typeof element.type !== "string" || !Object.hasOwn(jobUiComponents, element.type))
      return `${key}: ${JSON.stringify(element.type)} is no component (${Object.keys(jobUiComponents).join(", ")})`
    if (element.props !== undefined && !isRecord(element.props)) return `${key}: props is an object`
    for (const name of Object.keys(element.props ?? {}))
      if (kept.has(name)) return `${key}: ${name} goes on the element, beside props, not in them`
    if (element.children !== undefined) {
      if (!Array.isArray(element.children)) return `${key}: children is a list of keys`
      for (const child of element.children)
        if (typeof child !== "string" || !Object.hasOwn(elements, child))
          return `${key}: child ${JSON.stringify(child)} is no element`
    }
    if (element.repeat !== undefined) {
      const repeat = element.repeat
      if (!isRecord(repeat) || typeof repeat.statePath !== "string")
        return `${key}: repeat is {statePath, key?}`
    }
    if (element.on !== undefined) {
      if (!isRecord(element.on)) return `${key}: on maps events to actions`
      for (const [event, bound] of Object.entries(element.on))
        for (const one of Array.isArray(bound) ? bound : [bound]) {
          if (!isRecord(one) || typeof one.action !== "string")
            return `${key}: on.${event} is {action, params?}`
          if (!Object.hasOwn(jobUiActions, one.action))
            return `${key}: ${JSON.stringify(one.action)} is no action (${Object.keys(jobUiActions).join(", ")})`
        }
    }
  }
  return null
}

/** The catalog, as create_job's and update_job's descriptions give it. */
export const jobUiHelp =
  "ui: the job's own UI tab. Either {spec}: a json-render spec (json-render.dev) drawn with throne's components, " +
  '{root: "main", elements: {main: {type: "Stack", props: {}, children: ["title", "go"]}, title: {type: "Heading", props: {text: "Deploy"}}, go: {type: "Button", props: {label: "Run"}, on: {press: {action: "run", params: {input: {"$state": "/form"}}}}}}, state: {form: {}}}; ' +
  'props take json-render\'s expressions ({"$state": "/path"}, {"$bindState": "/form/x"} for an input\'s value or a checkbox\'s checked, {"$template": "Hi ${/job/name}"}, {"$cond": …, "$then": …, "$else": …}, and {"$item": "field"} / {"$index": true} inside a repeat); ' +
  "an element may have visible (a condition), repeat ({statePath}: its children once per item), and on ({press: {action, params, confirm: {title, message}, onSuccess, onError}}). " +
  `Components: ${Object.entries(jobUiComponents)
    .map(
      ([name, one]: [string, Component]) =>
        `${name}(${one.props}${one.events ? `; on: ${one.events.join(", ")}` : ""}${one.children ? "; children" : ""})`,
    )
    .join("; ")}. ` +
  `Actions: ${Object.entries(jobUiActions)
    .map(([name, what]) => `${name}: ${what}`)
    .join("; ")}. ` +
  `State throne keeps: ${Object.entries(jobUiState)
    .map(([path, what]) => `${path}: ${what}`)
    .join("; ")}. ` +
  "Or {html}: a whole HTML document with its CSS and script, drawn in a sandbox like a page; its script gets window.throne.job: " +
  "on(fn) gets {job, runs, last, output} now and every 3 seconds, run(input) starts a run and resolves to it, send(topic, value, run?) wakes a waitFor, refresh(). " +
  "The UI is saved with the job's script, a new revision; null removes it."
