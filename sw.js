/* ======================================================================
 * sw.js — Service worker ของเปลือกแอป TMSCheckIn
 *
 * แคชเฉพาะไฟล์ของเปลือกแอปที่ระบุไว้ด้านล่างเท่านั้น
 * ไม่ยุ่งกับคำขอไปยัง script.google.com / googleusercontent.com หรือโดเมนอื่นใด
 * ไม่ยุ่งกับคำขอที่ไม่ใช่ GET — ข้อมูลของระบบจริงจึงไม่ถูกเก็บในเครื่องผ่านไฟล์นี้
 *
 * เมื่อแก้ไฟล์ใดในเปลือกแอป ให้เพิ่มเลขเวอร์ชันใน CACHE_NAME ทุกครั้ง
 * (เช่น v1 → v2) ผู้ใช้จะเห็นแถบ "มีเวอร์ชันใหม่" แล้วแตะเพื่ออัปเดต
 * ====================================================================== */
'use strict';

const CACHE_NAME = 'tmscheckin-shell-v1';
const CACHE_PREFIX = 'tmscheckin-shell-';

// รายการไฟล์ของเปลือกแอป (ตายตัว)
const SHELL_FILES = [
  './',
  './index.html',
  './app.js',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

const SHELL_URLS = new Set(SHELL_FILES.map((path) => new URL(path, self.registration.scope).href));
const INDEX_URLS = new Set([
  new URL('./', self.registration.scope).href,
  new URL('./index.html', self.registration.scope).href
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // cache: 'reload' = ข้ามแคชของเบราว์เซอร์ เพื่อให้ได้ไฟล์เวอร์ชันล่าสุดจริง
      .then((cache) => cache.addAll(SHELL_FILES.map((path) => new Request(path, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;                       // ไม่ยุ่งกับคำขอที่ไม่ใช่ GET

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;            // ไม่ยุ่งกับโดเมนอื่น (รวม Google ทั้งหมด)

  const cleanUrl = url.origin + url.pathname;                 // ตัด ?query และ #hash ออกก่อนเทียบ

  // หน้าแรก: เอาจากเน็ตก่อน (ได้เวอร์ชันใหม่เสมอ) ถ้าออฟไลน์ค่อยใช้ของในแคช
  if (request.mode === 'navigate' || INDEX_URLS.has(cleanUrl)) {
    if (!INDEX_URLS.has(cleanUrl)) return;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => null);
          }
          return response;
        })
        .catch(() => caches.match('./index.html', { cacheName: CACHE_NAME }))
    );
    return;
  }

  // ไฟล์อื่นของเปลือกแอป: ใช้จากแคชก่อน (เวอร์ชันตาม CACHE_NAME)
  if (SHELL_URLS.has(cleanUrl)) {
    event.respondWith(
      caches.match(cleanUrl, { cacheName: CACHE_NAME })
        .then((cached) => cached || fetch(request))
    );
  }
  // คำขออื่นนอกรายการ: ปล่อยให้เบราว์เซอร์จัดการตามปกติ
});
