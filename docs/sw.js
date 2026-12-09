var CACHE_NAME = 'roller-attendance-v2';
var APP_SHELL = [
  './',
  './index.html',
  './app.js',
  './config.js',
  './manifest.json',
  './icon.svg'
];

self.addEventListener('install', function(event) {
  event.waitUntil(caches.open(CACHE_NAME).then(function(cache) {
    return cache.addAll(APP_SHELL);
  }));
  self.skipWaiting();
});

self.addEventListener('activate', function(event) {
  event.waitUntil(caches.keys().then(function(names) {
    return Promise.all(names.filter(function(name) {
      return name.indexOf('roller-attendance-') === 0 && name !== CACHE_NAME;
    }).map(function(name) {
      return caches.delete(name);
    }));
  }));
  self.clients.claim();
});

self.addEventListener('fetch', function(event) {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).then(function(response) {
      if (!response || !response.ok) return response;
      var copy = response.clone();
      caches.open(CACHE_NAME).then(function(cache) { cache.put(event.request, copy); });
      return response;
    }).catch(function() {
      return caches.match(event.request).then(function(cached) {
        return cached || Promise.reject(new Error('Offline resource is not cached.'));
      });
    }));
});
