// Retired: notifications now come through the app's own service worker (sw.js + push-sw.js). A phone that still has
// this older worker keeps showing pushes until the app next opens and removes it (src/hooks/useFCMToken.ts).
importScripts('/push-sw.js');
self.addEventListener('install', () => self.skipWaiting());
