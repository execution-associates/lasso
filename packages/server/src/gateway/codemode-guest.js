// This expression runs only in QuickJS. The host drives the returned function
// with one JSON reply at a time, draining queued calls after each round.
// oxlint-disable-next-line no-unused-vars -- codemode.ts evaluates this file as a function expression in QuickJS
function bootstrap(definitions, source) {
  const parse = JSON.parse,
    stringify = JSON.stringify,
    empty = Object.setPrototypeOf.bind(Object),
    logs = empty([], null),
    waiting = new Map(),
    get = waiting.get.bind(waiting),
    remove = waiting.delete.bind(waiting),
    set = waiting.set.bind(waiting),
    makeError = Error,
    string = String,
    promise = Promise
  let queue = empty([], null)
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
    logs[logs.length] = line
  }
  globalThis.console = { log, warn: log, error: log }
  globalThis.codemode = codemode
  if (!definitions) {
    const lookup = globalThis.lookup
    delete globalThis.lookup
    codemode.tools = () => parse(lookup("tools", ""))
    codemode.describe = (name) => parse(lookup("describe", string(name)))
    codemode.search = (query) => parse(lookup("search", string(query)))
  } else
    for (const { name } of definitions)
      codemode[name] = (args = {}) =>
        new promise((resolve, reject) => {
          const id = ++issued
          if (id > 32) throw makeError("Tool call limit exceeded")
          set(id, { resolve, reject })
          queue[queue.length] = { __proto__: null, id, name, args }
        })
  const AsyncFunction = (async () => {}).constructor
  new AsyncFunction(source)().then(
    (value) => {
      result = value ?? null
      done = true
    },
    (reason) => {
      error = string(reason)
      done = true
    },
  )
  return (response) => {
    if (response) {
      const reply = parse(response),
        call = get(reply.id)
      remove(reply.id)
      if (reply.error) call.reject(makeError(reply.error))
      else call.resolve(reply.value)
    }
    const calls = queue
    queue = empty([], null)
    return stringify(
      done ? { __proto__: null, done, result, error, logs } : { __proto__: null, calls, logs },
    )
  }
}
