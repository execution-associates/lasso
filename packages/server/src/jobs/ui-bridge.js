// window.lasso.job in a job's HTML UI (ui.ts): the job's tab (JobUi.ts) posts
// the job and its runs in, and runs the job or sends a waiting run an event
// when the document asks. The frame is a sandbox with an opaque origin, so it
// reaches lasso only through its parent: this document says "ready" with the
// key ui.ts gave it, and the tab answers with a port that carries the rest.
;(() => {
  const lasso = (window.lasso = window.lasso || {})
  if (lasso.job) return
  const key = window.__lassoJobKey
  delete window.__lassoJobKey
  const listeners = new Set()
  const pending = new Map()
  const queued = []
  let port
  let latest
  let nextId = 0
  const post = (payload) => {
    const message = { lassoJob: 1, ...payload }
    if (port) port.postMessage(message)
    else queued.push(message)
  }
  const ask = (op, fields) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error("lasso did not answer"))
      }, 15000)
      pending.set(id, (answer) => {
        clearTimeout(timer)
        pending.delete(id)
        if (answer.ok) resolve(answer.value)
        else reject(new Error(answer.error || "refused"))
      })
      post({ type: op, id, ...fields })
    })
  const heard = (event) => {
    const data = event.data
    if (!data || data.lassoJob !== 1) return
    if (data.type === "data") {
      latest = data.data
      for (const listener of listeners) {
        try {
          listener(latest)
        } catch (error) {
          console.error(error)
        }
      }
    } else if (data.type === "answer") pending.get(data.id)?.(data)
  }
  window.addEventListener("message", (event) => {
    if (port || event.source !== window.parent) return
    const data = event.data
    if (!data || data.lassoJob !== 1 || data.type !== "port" || data.key !== key) return
    port = event.ports[0]
    if (!port) return
    port.onmessage = heard
    for (const message of queued.splice(0)) port.postMessage(message)
  })
  lasso.job = {
    on(listener) {
      listeners.add(listener)
      if (latest !== undefined) listener(latest)
      return () => listeners.delete(listener)
    },
    get: () => latest,
    run: (input) => ask("run", input === undefined ? {} : { input }),
    send: (topic, value, run) =>
      ask("send", { topic, ...(value === undefined ? {} : { value }), ...(run ? { run } : {}) }),
    refresh: () => ask("refresh", {}),
  }
  window.parent.postMessage({ lassoJob: 1, type: "ready", key }, "*")
})()
