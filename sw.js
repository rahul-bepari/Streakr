/**
 * sw.js — Service Worker for Streakr
 * ─────────────────────────────────────────────────────────────
 * Two jobs:
 *
 * 1) OFFLINE-FIRST CACHING
 *    Keep a copy of the app shell so the dashboard, streak counter and
 *    heatmap still work with no network — on a plane, in a tunnel,
 *    wherever. IndexedDB (db.js) already lives in the page, not here,
 *    so data survives regardless of network.
 *
 *    STRATEGY: network-first, cache as fallback — deliberately, not
 *    cache-first. An earlier version of this file cached the shell
 *    once on install and served it cache-first forever, which meant
 *    every subsequent code change (including bugfixes) was silently
 *    invisible to anyone who'd already loaded the app once: the
 *    service worker kept answering every request for index.html/
 *    script.js/etc. out of its own Cache Storage without ever
 *    re-checking the network, since CACHE_NAME never changed and nothing
 *    ever invalidated it. Network-first fixes that class of bug
 *    structurally — when online, you always get the current files, and
 *    the cache is purely a fallback for when `fetch` actually fails.
 *    Bumping CACHE_NAME below (e.g. to -v3) is still worth doing on any
 *    future shell change, since it forces `activate` to evict old
 *    entries rather than leaving them to rot.
 *
 * 2) "EVEN IF THE TAB IS CLOSED" REMINDERS
 *    A setTimeout in script.js dies the moment the tab closes. The
 *    service worker keeps running (briefly, on demand) in the
 *    background, which is what lets `notificationclick` fire and pull
 *    the user back in, and what lets a real push server (out of scope
 *    here — see comment in `push` handler) wake the app even when it
 *    isn't open at all. We simulate the "closed tab" case with the
 *    Notification Triggers idea is not yet universally supported, so
 *    Streakr's script.js schedules the check-in via `setTimeout` while
 *    open AND registers a periodicsync/backgroundsync request as a
 *    progressive enhancement for browsers that support it — see the
 *    `periodicsync` handler below.
 */

const CACHE_NAME = 'streakr-shell-v3';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './db.js',
  './manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()) // activate this version immediately, don't wait for old tabs to close
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      // Evict every cache that isn't this version — this is what
      // actually clears out anything stale from a previous deploy.
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim()) // take control of already-open tabs, not just future ones
  );
});

// Network-first: always try the real network so a page never gets
// stuck on outdated code while online. Only fall back to the cached
// copy — and, failing that, the cached index.html as a last resort —
// when the network request genuinely fails (i.e. actually offline).
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && new URL(req.url).origin === self.location.origin) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => cached || caches.match('./index.html'))
      )
  );
});

// ── Daily check-in reminder ──────────────────────────────────
// script.js calls registration.showNotification() directly when the
// tab is open and the scheduled time arrives. For the "tab is closed"
// case we listen for a message that schedules the reminder using the
// Periodic Background Sync API where available (Chrome/Android, behind
// a permission grant), and fall back gracefully everywhere else — the
// notification will then fire the next time the service worker wakes
// (e.g. on next visit), still resetting the user's expectations
// honestly rather than promising true closed-tab delivery without a
// push server.
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'streakr-daily-checkin') {
    event.waitUntil(showCheckinReminder());
  }
});

// A real deployment would register a Web Push subscription and let a
// backend (Node/Supabase Edge Function/etc.) call the Push API at the
// user's local reminder time — that's the only mechanism that can
// truly wake a fully-closed browser. That requires server keys (VAPID)
// this static demo doesn't have, so `push` is wired up and documented
// but inert until a backend is attached.
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(
    showCheckinReminder(data.title, data.body)
  );
});

async function showCheckinReminder(title, body) {
  const habitsLeft = await getHabitsLeftHint();
  await self.registration.showNotification(title || '🔥 Keep your streak alive', {
    body: body || habitsLeft,
    icon: iconDataUrl(),
    badge: iconDataUrl(),
    tag: 'streakr-checkin',
    renotify: true,
    vibrate: [80, 40, 80],
  });
}

async function getHabitsLeftHint() {
  // Best-effort: we can't read IndexedDB relationally from here without
  // duplicating db.js, so we keep a tiny plaintext hint in cache via
  // postMessage from the page (see script.js `sw.controller.postMessage`).
  try {
    const cache = await caches.open(CACHE_NAME);
    const res = await cache.match('/__reminder_hint');
    if (res) return await res.text();
  } catch (_) { /* ignore */ }
  return "You haven't checked in today — don't lose the flame.";
}

function iconDataUrl() {
  return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='20' fill='%2314110F'/%3E%3Cpath d='M50 15c-2 12-16 18-16 33 0 14 11 23 16 23s16-9 16-23c0-5-2-8-4-10 0 4-2 7-4 8 2-7-2-13-7-17 1 5-1 8-4 10 1-8-1-16 4-24z' fill='%23FF6B35'/%3E%3C/svg%3E";
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./index.html');
    })
  );
});

// Let the open page update the offline reminder hint text (habit names
// left to complete), stored in the cache so `push`/`periodicsync`
// handlers can read it without a full DB re-implementation here.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SET_REMINDER_HINT') {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) =>
        cache.put('/__reminder_hint', new Response(event.data.text))
      )
    );
  }
});