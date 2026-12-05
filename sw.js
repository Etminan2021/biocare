'use strict';

// Public static patient-app files only. Never intercept account, payment,
// medical report, or integration traffic, including auth return URL queries.
const CACHE_PREFIX = 'biocare-patient-experience-';
const CACHE = CACHE_PREFIX + 'v20-order-refresh';
const SCOPE = new URL(self.registration.scope);
const PUBLIC = new Map(Object.entries({
  'app.html': ['', 'text/html'],
  'patient-app.html': ['', 'text/html'],
  'styles.css': [' 10 11', 'text/css'],
  'biocare-intro.css': ['1', 'text/css'],
  'catalog.js': ['9', 'javascript'],
  'catalog-medical-details.js': ['5', 'javascript'],
  'catalog-details-ui.js': ['6', 'javascript'],
  'app.js': ['13', 'javascript'],
  'profile.js': ['4', 'javascript'],
  'saleem.js': ['3', 'javascript'],
  'services.js': ['1', 'javascript'],
  'biocare-cloud.js': ['6 7', 'javascript'],
  'biocare-location.js': ['3', 'javascript'],
  'biocare-team-provider.js': ['2', 'javascript'],
  'biocare-cms.js': ['22', 'javascript'],
  'biocare-intro.js': ['1', 'javascript'],
  'biocare-booking.js': ['7 9', 'javascript'],
  'biocare-payment-ui.js': ['2', 'javascript'],
  'manifest.webmanifest': ['', 'json'],
  'logo-full.png': ['', 'image/png'],
  'icon-192.png': ['', 'image/png'],
  'icon-512.png': ['', 'image/png'],
  'apple-touch-icon.png': ['', 'image/png']
}));

function cacheEntry(url) {
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return null;
  const file = url.pathname.slice(SCOPE.pathname.length);
  const entry = PUBLIC.get(file);
  if (!entry) return null;
  const [versions, mime] = entry;
  const version = url.searchParams.get('v');
  if (url.search && (!version || url.search !== '?v=' + version || !versions.split(' ').includes(version))) return null;
  if (!url.search && versions && !versions.startsWith(' ')) return null;
  return { mime, href: url.href };
}

function hasExpectedType(response, mime) {
  const type = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (mime === 'javascript') return ['application/javascript', 'text/javascript', 'application/x-javascript'].includes(type);
  if (mime === 'json') return ['application/json', 'application/manifest+json'].includes(type);
  return mime === type;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const urls = [...PUBLIC].flatMap(([file, [versions, mime]]) =>
      versions.split(' ').map(version => ({ href: new URL(file + (version ? '?v=' + version : ''), SCOPE).href, mime })));
    await Promise.all(urls.map(async ({ href, mime }) => {
      const response = await fetch(new Request(href, { credentials: 'omit', cache: 'reload', redirect: 'error' }));
      if (!response.ok || !hasExpectedType(response, mime) || /(?:private|no-store)/i.test(response.headers.get('cache-control') || '')) {
        throw new Error('Public app asset cannot be installed: ' + new URL(href).pathname);
      }
      await cache.put(href, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('authorization') || req.headers.has('range')) return;
  const entry = cacheEntry(new URL(req.url));
  if (!entry) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(req);
      if (response.status < 500 && (!response.ok || hasExpectedType(response, entry.mime))) return response;
    } catch {}
    try {
      const cached = await (await caches.open(CACHE)).match(entry.href);
      if (cached && hasExpectedType(cached, entry.mime)) return cached;
    } catch {}
    return Response.error();
  })());
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch {}
  const title = String(data.title || 'بيوكير');
  const options = {
    body: String(data.body || 'لديك تحديث جديد، افتح التطبيق للاطلاع عليه.'),
    icon: new URL('icon-192.png', SCOPE).href,
    badge: new URL('icon-192.png', SCOPE).href,
    tag: String(data.tag || 'biocare-update')
  };
  event.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL('app.html', SCOPE).href));
});
