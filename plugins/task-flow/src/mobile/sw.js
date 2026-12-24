// Task Flow mobile shell Service Worker.
// The cache name is stamped with the plugin version by the server at serve time.
const CACHE_NAME = 'taskflow-shell-__TASK_FLOW_VERSION__'
const SHELL = [
  '/',
  '/app.js',
  '/mobile/markdown.js',
  '/app.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('taskflow-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  // API calls and every non-GET request are strictly network-only: never cached, never served stale.
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || request.method !== 'GET') {
    event.respondWith(fetch(request))
    return
  }

  // Navigations are network-first so a fresh index.html always wins; offline falls back to the shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME)
        return (
          (await cache.match(request, { ignoreSearch: true })) ||
          (await cache.match('/')) ||
          Response.error()
        )
      }),
    )
    return
  }

  // Static GET assets: network-first so a same-version hotfix is picked up immediately; offline
  // falls back to the cached shell asset and refreshes the cache on every successful response.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined)
        }
        return response
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME)
        return (await cache.match(request)) || Response.error()
      }),
  )
})
