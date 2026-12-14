/* Service worker (§7): precached app shell, a short-lived read cache for the
 * schedule, and Web Push for staff. Built by vite-plugin-pwa (injectManifest). */
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { NetworkFirst } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import { appUrl } from './app/links.js'
import { API_CACHE } from './app/pwaShared.js'

precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()

// Every page is the single-page app; the API is never answered from here.
if (!import.meta.env.DEV) {
  registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/v1\//, /^\/healthz/] }))
}

// Read cache: the network first, the last answer when offline or slow. Only
// the data a staff member needs to see their day; cleared at logout.
const CACHED_READS = /^\/v1\/(me\/|appointments|branches|staff|services|rooms|notifications)/
registerRoute(
  ({ url, request }) => request.method === 'GET' && url.origin === self.location.origin && CACHED_READS.test(url.pathname),
  new NetworkFirst({
    cacheName: API_CACHE,
    networkTimeoutSeconds: 5,
    plugins: [new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 24 * 3600 })],
  }),
)

self.addEventListener('message', (e) => {
  if (e.data?.type === 'SKIP_WAITING') self.skipWaiting()
})

// Payload from the API (push.rs `Message`): { title, body, url, tag }.
self.addEventListener('push', (e) => {
  let msg = {}
  try {
    msg = e.data?.json() ?? {}
  } catch {
    msg = { body: e.data?.text() }
  }
  e.waitUntil(
    (async () => {
      // The open app already shows it (WebSocket toast + badge).
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (wins.some((c) => c.visibilityState === 'visible' && c.focused)) return
      await self.registration.showNotification(msg.title || 'Spa', {
        body: msg.body || '',
        tag: msg.tag || undefined,
        renotify: !!msg.tag,
        icon: '/pwa-192.png',
        badge: '/badge-96.png',
        lang: 'vi',
        data: { url: msg.url },
      })
    })(),
  )
})

// Opens the page the notification is about, reusing an open window.
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const target = appUrl(e.notification.data?.url) || '/admin/notifications'
  e.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const win = wins.find((c) => new URL(c.url).origin === self.location.origin)
      if (win) {
        await win.focus()
        win.postMessage({ type: 'open', url: target })
        return
      }
      await self.clients.openWindow(target)
    })(),
  )
})
