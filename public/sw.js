// Service worker of the account screens (docs/CONTRACT.md §8.13). It does two things: show a notification when a push
// arrives, and open the right screen when it is tapped (an open window is also told of the tap). It has no fetch handler, so it never serves, caches or keeps
// anything the gateway sends: account data is never stored by the worker.
//
// The notification text comes from this file, by the kind `k` of the push, never from the payload's `t` or `u`. A push
// whose payload cannot be read still shows the generic notice, because a push that shows nothing can end the subscription.

const NOTICES = {
  plan_ready: { title: '검토할 계획이 있습니다', path: '/#/rebalance' },
  attention: { title: '확인할 일이 있습니다', path: '/#/home' },
  service_down: { title: '서비스가 제대로 돌지 않습니다', path: '/#/home' },
  service_back: { title: '서비스가 꺼졌다가 다시 켜졌습니다', path: '/#/home' },
}
const FALLBACK = 'attention'
const PATHS = ['/#/home', '/#/rebalance']

function kindOf(event) {
  try {
    const body = JSON.parse(event.data ? event.data.text() : '')
    const k = body && typeof body === 'object' ? body.k : undefined
    return typeof k === 'string' && Object.prototype.hasOwnProperty.call(NOTICES, k) ? k : FALLBACK
  } catch (error) {
    return FALLBACK
  }
}

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  const k = kindOf(event)
  const notice = NOTICES[k]
  event.waitUntil(self.registration.showNotification(notice.title, { tag: k, data: { path: notice.path } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const wanted = event.notification.data && event.notification.data.path
  const path = typeof wanted === 'string' && PATHS.includes(wanted) ? wanted : NOTICES[FALLBACK].path
  const target = new URL('.' + path, self.registration.scope).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.startsWith(self.registration.scope))
      if (!open) return self.clients.openWindow(target)
      // The app reads the account again on this word: moving to the address it is already on may change nothing.
      open.postMessage({ pbl: 'notification' })
      // A window this worker does not control refuses navigate(); then a new window is opened on the screen instead.
      return open
        .focus()
        .then(() => open.navigate(target))
        .catch(() => self.clients.openWindow(target))
    }),
  )
})
