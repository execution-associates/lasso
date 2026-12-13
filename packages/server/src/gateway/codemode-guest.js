// This expression runs only in QuickJS. The host drives the returned function
// with one JSON reply at a time, draining queued calls after each round.
// oxlint-disable-next-line no-unused-vars -- codemode.ts evaluates this file as a function expression in QuickJS
function bootstrap(definitions, signatures, source) {
  const parse = JSON.parse,
    stringify = JSON.stringify,
    logs = [],
    waiting = new Map(),
    queue = []
  let done = false,
    result = null,
    error,
    issued = 0,
    space = 8192
  const codemode = Object.create(null)
  const log = (...args) => {
    if (space <= 0 || logs.length >= 100) return
    const line = args
      .map((v) => (typeof v === "string" ? v : stringify(v)))
      .join(" ")
      .slice(0, space)
    space -= line.length
    logs.push(line)
  }
  globalThis.console = { log, warn: log, error: log }
  globalThis.codemode = codemode
  if (signatures) {
    codemode.tools = () => definitions
    codemode.describe = (name) =>
      signatures[definitions.findIndex((d) => d.name === name)] ?? "unknown"
    codemode.search = (query) => {
      const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean)
      const ranked = definitions
        .map((tool) => ({
          tool,
          score: terms.reduce(
            (score, t) =>
              score +
              (tool.name.toLowerCase().includes(t)
                ? 3
                : tool.description.toLowerCase().includes(t)
                  ? 1
                  : 0),
            0,
          ),
        }))
        .filter((r) => !terms.length || r.score)
        .toSorted((a, b) => b.score - a.score)
      return {
        tools: ranked.slice(0, 50).map((r) => r.tool),
        total: ranked.length,
        truncated: ranked.length > 50,
      }
    }
  } else
    for (const { name } of definitions)
      codemode[name] = (args = {}) =>
        new Promise((resolve, reject) => {
          const id = ++issued
          if (id > 32) throw Error("Tool call limit exceeded")
          waiting.set(id, { resolve, reject })
          queue.push({ id, name, args })
        })
  const AsyncFunction = (async () => {}).constructor
  new AsyncFunction(source)().then(
    (value) => {
      result = value ?? null
      done = true
    },
    (reason) => {
      error = String(reason)
      done = true
    },
  )
  return (response) => {
    if (response) {
      const reply = parse(response),
        call = waiting.get(reply.id)
      waiting.delete(reply.id)
      if (reply.error) call.reject(Error(reply.error))
      else call.resolve(reply.value)
    }
    return stringify(done ? { done, result, error, logs } : { calls: queue.splice(0), logs })
  }
}
