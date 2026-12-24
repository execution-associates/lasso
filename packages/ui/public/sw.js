// Throne's service worker: it only shows what throne pushes and opens it when
// tapped. It caches nothing and has no fetch handler.
// A new worker takes over at once, so turning notifications on works on
// the first visit, with no reload.
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

// Every notification throne shows stands for something in its Inbox, by a tag
// (agent:<address>, ask:<id>, bot-alert:<bot>). When that thing leaves the
// Inbox throne sends { close: [tags] }, and the notifications go; a page that
// opens closes those whose thing it no longer finds in the Inbox.
self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { title: "throne", body: event.data ? event.data.text() : "" }
  }
  if (Array.isArray(data.close)) {
    event.waitUntil(closeTagged(data.close))
    return
  }
  // A bot's ask, from chat's notifier: its tag is its own, and it opens at
  // its card on Now (@throne/protocol's askLink).
  const ask = data.type === "ask" && typeof data.ask_id === "string" ? data.ask_id : null
  const tag = data.tag || (ask ? `ask:${ask}` : undefined)
  const url =
    data.url ||
    (ask
      ? `/now?ask=${encodeURIComponent(ask)}`
      : data.type && typeof data.bot === "string"
        ? `/bot/${encodeURIComponent(data.bot)}`
        : "/now")
  event.waitUntil(
    self.registration.showNotification(data.title || "throne", {
      body: data.body || "",
      tag,
      data: { url },
      icon: "/favicon-192.png",
    }),
  )
})

/** Closes the notifications showing with these tags. */
async function closeTagged(tags) {
  for (const tag of tags) {
    if (typeof tag !== "string") continue
    for (const one of await self.registration.getNotifications({ tag })) one.close()
  }
}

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
