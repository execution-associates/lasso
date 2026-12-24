// Served as source, both on its own and inline in a sandboxed document.
;(() => {
  if (window.throne) return
  // Throne's former name, which pages written before still call it by.
  const former = "las" + "so"
  const listeners = { hello: new Set(), message: new Set() }
  const secret = window.__throneBridge
  delete window.__throneBridge
  const post = (payload) =>
    window.parent.postMessage({ throne: 1, ...(secret ? { secret } : {}), ...payload }, "*")
  const events = new Map()
  const emit = (name, data) =>
    new Promise((resolve) => {
      const id = `${documentId}:${++nextId}`
      const finish = (result) => {
        clearTimeout(timer)
        events.delete(id)
        resolve(
          result.accepted === true
            ? { accepted: true }
            : { accepted: false, reason: result.reason },
        )
      }
      const timer = setTimeout(() => finish({ reason: "timeout" }), 15000)
      events.set(id, finish)
      try {
        post({ type: "event", id, name, data })
      } catch {
        finish({ reason: "too-large" })
      }
    })
  const changes = new Set()
  const pending = new Map()
  const latest = new Map()
  const nested = window.top && window.parent !== window.top
  const documentId = crypto.getRandomValues(new Uint32Array(4)).join("-")
  let nextId = 0
  // The shell owns the queue: a write is posted at once, without waiting for an
  // earlier reply, so one made just before a reload still lands. A browser that
  // runs this frame in its own process (Chrome does, for a sandboxed frame) may
  // drop what a pagehide or unload handler posts, so a page saves as it goes.
  const request = (op, options, fields) =>
    new Promise((resolve, reject) => {
      if (nested) {
        reject(new Error("Page state is unavailable in a nested frame. Use the outer page."))
        return
      }
      const id = `${documentId}:${++nextId}`
      const scope = options?.scope ?? "shared"
      const mutation =
        scope === "mine" &&
        typeof fields.key === "string" &&
        fields.key.startsWith("ls:") &&
        (op === "set" || op === "delete")
      if (mutation) latest.set(fields.key, id)
      const forget = () => {
        pending.delete(id)
        if (mutation && latest.get(fields.key) === id) latest.delete(fields.key)
      }
      const timer = setTimeout(() => {
        forget()
        reject(new Error("Page state request timed out."))
      }, 15000)
      const finish = (result) => {
        clearTimeout(timer)
        const superseded = mutation && latest.get(fields.key) !== id
        forget()
        if (!result.ok) reject(new Error(result.error || "Could not access page state."))
        else {
          if (mutation) syncLocal?.(fields.key, fields.value, result.rev, false, superseded)
          resolve(op === "get" ? result.value : op === "keys" ? result.keys : result.rev)
        }
      }
      pending.set(id, finish)
      try {
        post({ type: "state", id, op, scope, ...fields })
      } catch (error) {
        finish({ error: String(error) })
      }
    })
  const state = {
    get: (key, options) => request("get", options, { key }),
    set: (key, value, options) => request("set", options, { key, value }),
    delete: (key, options) => request("delete", options, { key }),
    keys: (prefix = "", options) => request("keys", options, { prefix }),
    on(fn) {
      changes.add(fn)
      return () => changes.delete(fn)
    },
  }
  let syncLocal
  const encoder = new TextEncoder()
  const sizeOf = (value) => encoder.encode(JSON.stringify(value)).length
  const sessionPrefix = "throne-session:"
  const storage = (kind, initial) => {
    const local = kind === "local"
    const session = kind === "session"
    const values = new Map()
    const sizes = new Map()
    const revisions = new Map()
    const mine = { scope: "mine" }
    let bytes = 0
    const assign = (key, value, size = value === undefined ? 0 : sizeOf(value)) => {
      bytes += size - (sizes.get(key) ?? 0)
      if (size) sizes.set(key, size)
      else sizes.delete(key)
      if (value === undefined) values.delete(key)
      else values.set(key, typeof value === "string" ? value : JSON.stringify(value))
    }
    if (local) {
      for (const [key, value, rev] of initial?.entries ?? []) {
        assign(key.slice(3), value)
        revisions.set(key, rev)
      }
      // Oversized existing snapshots still carry the keys needed by clear().
      for (const [key, size, rev] of initial?.omitted ?? []) {
        assign(key.slice(3), undefined, size)
        revisions.set(key, rev)
      }
    }
    if (session && window.name?.startsWith(sessionPrefix)) {
      try {
        for (const [key, value] of JSON.parse(window.name.slice(sessionPrefix.length)))
          assign(String(key), String(value))
      } catch {
        values.clear()
      }
    }
    const saveSession = () => {
      if (!session) return
      // The sandbox's browsing context belongs to this tab. Its name is
      // available synchronously before the next document's first script.
      window.name = sessionPrefix + JSON.stringify([...values])
    }
    const warn = (error) => console.warn("Could not save localStorage.", error)
    class PageStorage {
      get length() {
        return values.size
      }
      key(index) {
        return Array.from(values.keys())[Number(index) >>> 0] ?? null
      }
      getItem(key) {
        return values.get(String(key)) ?? null
      }
      setItem(key, value) {
        key = String(key)
        value = String(value)
        const size = sizeOf(value)
        if (
          local &&
          (key.includes("\0") ||
            Array.from(key).length > 197 ||
            size > 256 * 1024 ||
            bytes - (sizes.get(key) ?? 0) + size > 2 * 1024 * 1024 ||
            (!sizes.has(key) && sizes.size >= 5000))
        )
          throw new DOMException(
            "The localStorage key or value exceeds its quota.",
            "QuotaExceededError",
          )
        assign(key, value, size)
        saveSession()
        if (local) void state.set(`ls:${key}`, value, mine).catch(warn)
      }
      removeItem(key) {
        key = String(key)
        if (!sizes.has(key)) return
        assign(key, undefined)
        saveSession()
        if (local) void state.delete(`ls:${key}`, mine).catch(warn)
      }
      clear() {
        for (const key of sizes.keys()) this.removeItem(key)
      }
      get [Symbol.toStringTag]() {
        return "Storage"
      }
    }
    // Native Storage accessors require a browser-internal receiver. Shadow
    // them on a subclass prototype, leaving only stored keys on the instance.
    if (typeof Storage !== "undefined")
      Object.setPrototypeOf(PageStorage.prototype, Storage.prototype)
    const proxy = new Proxy(new PageStorage(), {
      get: (target, key, receiver) =>
        Reflect.has(target, key) ? Reflect.get(target, key, receiver) : values.get(key),
      set: (target, key, value) => {
        target.setItem(key, value)
        return true
      },
      deleteProperty: (target, key) => {
        target.removeItem(key)
        return true
      },
      has: (target, key) => Reflect.has(target, key) || values.has(key),
      ownKeys: () => Array.from(values.keys()),
      getOwnPropertyDescriptor: (_, key) =>
        values.has(key)
          ? { value: values.get(key), writable: true, enumerable: true, configurable: true }
          : undefined,
    })
    if (local)
      syncLocal = (full, value, rev, remote, superseded = false) => {
        if (!rev || rev <= (revisions.get(full) ?? 0)) return false
        revisions.set(full, rev)
        // A pending synchronous write is already visible in this document.
        if (superseded) return false
        const key = full.slice(3)
        const oldValue = proxy.getItem(key)
        assign(key, value)
        const newValue = proxy.getItem(key)
        if (remote && oldValue !== newValue) {
          const event = new StorageEvent("storage", {
            key,
            oldValue,
            newValue,
            url: window.location.href,
          })
          // Web IDL rejects a proxy in the native storageArea constructor slot.
          Object.defineProperty(event, "storageArea", { value: proxy })
          window.dispatchEvent(event)
        }
        return true
      }
    return proxy
  }
  const initial = window.__throneStorage
  delete window.__throneStorage
  try {
    void window.localStorage
  } catch {
    Object.defineProperties(window, {
      localStorage: { configurable: true, value: storage(nested ? "memory" : "local", initial) },
      sessionStorage: { configurable: true, value: storage(nested ? "memory" : "session") },
    })
  }
  let hello
  const receive = ({ data }) => {
    if ((data?.throne ?? data?.[former]) !== 1 || (secret && data.secret !== secret)) return
    if (data.type === "event.result") return events.get(data.id)?.(data)
    if (data.type === "state.result") return pending.get(data.id)?.(data)
    if (data.type === "state.change") {
      if (
        syncLocal &&
        data.scope === "mine" &&
        data.key.startsWith("ls:") &&
        !syncLocal(data.key, data.value, data.rev, true)
      )
        return
      for (const fn of changes) fn(data)
      return
    }
    if (data.type !== "hello" && data.type !== "message") return
    if (data.type === "hello") hello = data
    for (const fn of listeners[data.type]) fn(data.type === "hello" ? data : data.data)
  }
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
            // FormData loses control types. Exclude the whole name on collisions.
            const omitted = new Set()
            for (const control of event.target.elements) {
              if (
                control.type === "password" ||
                (control.type === "hidden" && !rule.pick?.includes(control.name))
              )
                omitted.add(control.name)
            }
            for (const [name, value] of new FormData(event.target)) {
              if (omitted.has(name)) continue
              if (typeof value === "string") data.fields[name] = clip(value)
            }
          }
          post({ type: "event", name: rule.name, data })
        },
        true,
      )
    }
  }
  window.throne = window[former] = {
    state,
    emit,
    forward,
    on(type, fn) {
      if (!Object.hasOwn(listeners, type)) return
      listeners[type].add(fn)
      if (type === "hello" && hello) fn(hello)
      return () => listeners[type].delete(fn)
    },
  }
  if (secret) {
    // A WindowProxy survives navigation. A port belongs to this document alone.
    const channel = new MessageChannel()
    channel.port1.onmessage = receive
    // An older shell replies on the window. Never accept data on that channel.
    window.addEventListener("message", ({ source, data }) => {
      if (
        source !== window.parent ||
        (data?.throne ?? data?.[former]) !== 1 ||
        data.type !== "hello" ||
        hello
      )
        return
      const notice = document.createElement("div")
      notice.setAttribute("role", "alert")
      notice.textContent = "Reload the throne tab to reconnect this Page."
      notice.style.cssText =
        "position:fixed;inset:0 0 auto;z-index:2147483647;padding:12px;background:white;color:black"
      if (document.body) document.body.prepend(notice)
      else
        document.addEventListener("DOMContentLoaded", () => document.body.prepend(notice), {
          once: true,
        })
    })
    window.parent.postMessage({ throne: 1, type: "ready", secret, port: channel.port2 }, "*", [
      channel.port2,
    ])
  } else {
    window.addEventListener("message", (event) => {
      if (event.source === window.parent) receive(event)
    })
    post({ type: "ready" })
  }
})()
