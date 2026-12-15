// Served as source, both on its own and inline in a sandboxed document.
;(() => {
  if (window.lasso) return
  const listeners = { hello: new Set(), message: new Set() }
  const post = (payload) => window.parent.postMessage({ lasso: 1, ...payload }, "*")
  const emit = (name, data) => post({ type: "event", name, data })
  let hello
  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent || data?.lasso !== 1) return
    if (data.type !== "hello" && data.type !== "message") return
    if (data.type === "hello") hello = data
    for (const fn of listeners[data.type]) fn(data.type === "hello" ? data : data.data)
  })
  const clip = (value) => (typeof value === "string" ? value.slice(0, 4000) : value)
  // DOM accessors live on prototypes. Expose these explicitly, then only
  // traverse own fields (for instance the entries in DOMStringMap).
  const pick = (element, path) => {
    const [key, ...rest] = path.split(".")
    if (
      !["dataset", "value", "textContent", "name", "checked"].includes(key) &&
      !Object.hasOwn(element, key)
    )
      return
    let value = element[key]
    for (const field of rest) {
      if (value == null || !Object.hasOwn(value, field)) return
      value = value[field]
    }
    if (["string", "number", "boolean"].includes(typeof value)) return clip(value)
  }
  const forward = (rules) => {
    for (const rule of rules) {
      document.addEventListener(
        rule.on,
        (event) => {
          let element
          try {
            element = event.target.closest(rule.selector)
          } catch {
            return
          }
          if (!element) return
          const data = Object.create(null)
          for (const path of rule.pick ?? []) {
            const value = pick(element, path)
            if (value !== undefined) data[path] = value
          }
          if (rule.on === "submit") {
            event.preventDefault()
            data.fields = Object.create(null)
            for (const [name, value] of new FormData(event.target)) {
              if (typeof value === "string") data.fields[name] = clip(value)
            }
          }
          emit(rule.name, data)
        },
        true,
      )
    }
  }
  window.lasso = {
    emit,
    forward,
    on(type, fn) {
      if (!Object.hasOwn(listeners, type)) return
      listeners[type].add(fn)
      if (type === "hello" && hello) fn(hello)
      return () => listeners[type].delete(fn)
    },
  }
  post({ type: "ready" })
})()
