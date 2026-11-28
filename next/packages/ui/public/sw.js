// Lasso's service worker: it only shows what lasso pushes and opens it when
// tapped. It caches nothing and has no fetch handler.
// A new worker takes over at once, so turning notifications on works on
// the first visit, with no reload.
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { title: "lasso", body: event.data ? event.data.text() : "" }
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "lasso", {
      body: data.body || "",
      tag: data.tag,
      data: { url: data.url || "/now" },
      icon: "/favicon-192.png",
    }),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || "/now"
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const one of windows) {
        if ("focus" in one) {
          one.navigate(url)
          return one.focus()
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
