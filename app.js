/* ======================================================================
 * app.js — การทำงานของเปลือกแอป TMSCheckIn
 *
 * หน้าที่มีเท่านี้:
 *   1) แสดงหน้าเปิดตัว แล้วเปิดระบบจริง (Google Apps Script /exec) ในกรอบ iframe
 *   2) ถ้าออฟไลน์หรือโหลดนานเกิน 15 วินาที แสดงข้อความภาษาไทย + ปุ่ม "ลองใหม่"
 *      และลองเปิดใหม่อัตโนมัติเมื่อกลับมาออนไลน์
 *   3) ช่วยติดตั้งแอป (ปุ่มติดตั้งบน Android/คอมพิวเตอร์, คำแนะนำบน iPhone/iPad)
 *   4) แจ้งเมื่อมีเวอร์ชันใหม่ของเปลือกแอป
 *
 * ข้อห้าม (เพื่อความปลอดภัยของข้อมูลนักเรียน):
 *   - ไม่เรียก API ใด ๆ ไม่อ่าน ไม่เก็บ และไม่ส่งต่อข้อมูลผู้ใช้
 *   - ไม่ใช้ postMessage คุยกับระบบในกรอบ
 *   - สิ่งเดียวที่เก็บในเครื่องคือ "ปิดคำแนะนำติดตั้ง iPhone แล้ว" (ไม่ใช่ข้อมูลส่วนบุคคล)
 * ====================================================================== */
(function () {
  'use strict';

  // ---------------------------------------------------------------------
  // ค่าตั้ง — แก้ได้เฉพาะส่วนนี้
  // EXEC_URL: ลิงก์ Web app ที่ได้จาก Apps Script > Deploy > Manage deployments
  //           ต้องขึ้นต้นด้วย https://script.google.com/ และลงท้ายด้วย /exec เท่านั้น (ห้ามใช้ /dev)
  // ---------------------------------------------------------------------
  const EXEC_URL = 'https://script.google.com/macros/s/AKfycbxeUogDFzT7t-A22pUh80spMFrfDokl22o9FJr9Qs47Cos-admd14fzBxBYGW3g9QTsvQ/exec';
  const LOAD_TIMEOUT_MS = 15000;
  const EXEC_URL_PATTERN = /^https:\/\/script\.google\.com\/(?:a\/macros\/[a-z0-9.-]+\/|macros\/)s\/[A-Za-z0-9_-]{20,}\/exec$/;
  const IOS_DISMISS_KEY = 'tmscheckin.iosGuideDismissed';

  // ข้อความแจ้งเมื่อเปิดระบบไม่สำเร็จ
  const ERRORS = {
    notConfigured: {
      title: 'ยังไม่ได้ตั้งค่าลิงก์ระบบ',
      text: 'ผู้ดูแลระบบต้องใส่ลิงก์ของระบบ (ลงท้ายด้วย /exec) ในไฟล์ app.js ก่อนใช้งาน',
      canRetry: false
    },
    offline: {
      title: 'ไม่มีการเชื่อมต่ออินเทอร์เน็ต',
      text: 'กรุณาเปิดอินเทอร์เน็ตหรือ Wi-Fi ระบบจะเปิดให้อัตโนมัติเมื่อกลับมาออนไลน์ หรือกด "ลองใหม่"',
      canRetry: true
    },
    timeout: {
      title: 'เปิดระบบไม่สำเร็จ',
      text: 'ระบบตอบสนองช้ากว่าปกติ (เกิน ' + Math.round(LOAD_TIMEOUT_MS / 1000) + ' วินาที) กรุณาตรวจสอบอินเทอร์เน็ต แล้วกด "ลองใหม่"',
      canRetry: true
    }
  };

  // ---------------------------------------------------------------------
  // ตัวช่วยทั่วไป
  // ---------------------------------------------------------------------
  const byId = (id) => document.getElementById(id);

  /** ที่เก็บค่าในเครื่องแบบปลอดภัย: ถ้าเบราว์เซอร์ไม่ให้ใช้ (เช่น โหมดส่วนตัว) จะจำไว้ในหน่วยความจำแทน */
  const safeStorage = (() => {
    const memory = new Map();
    return {
      get(key) {
        try { return window.localStorage.getItem(key); } catch (e) { return memory.has(key) ? memory.get(key) : null; }
      },
      set(key, value) {
        try { window.localStorage.setItem(key, value); } catch (e) { memory.set(key, value); }
      }
    };
  })();

  /** เปิดจากไอคอนบนหน้าจอหลักอยู่แล้วหรือไม่ (ถ้าใช่ ไม่ต้องแสดงอะไรเกี่ยวกับการติดตั้ง) */
  function isStandalone() {
    const mq = (q) => typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
    return mq('(display-mode: standalone)') || mq('(display-mode: fullscreen)') || window.navigator.standalone === true;
  }

  // ---------------------------------------------------------------------
  // 1) เปิดระบบจริงในกรอบ
  // ---------------------------------------------------------------------
  const frame = byId('app-frame');
  const splash = byId('splash');
  const loadingBox = byId('splash-loading');
  const errorBox = byId('splash-error');
  const errorTitle = byId('splash-error-title');
  const errorText = byId('splash-error-text');
  const retryButton = byId('btn-retry');

  let state = 'idle';        // idle | loading | ready | error
  let errorKind = '';
  let timeoutId = 0;

  function isConfigured() {
    return EXEC_URL_PATTERN.test(EXEC_URL);
  }

  function setFrameBlocked(blocked) {
    // ระหว่างที่หน้าเปิดตัวบังอยู่ ไม่ให้กด/แท็บเข้าไปในกรอบ
    frame.inert = blocked;
    if (blocked) frame.setAttribute('tabindex', '-1'); else frame.removeAttribute('tabindex');
  }

  function showLoading() {
    splash.classList.remove('splash--done');
    loadingBox.hidden = false;
    errorBox.hidden = true;
    setFrameBlocked(true);
  }

  function showError(kind) {
    window.clearTimeout(timeoutId);
    const info = ERRORS[kind];
    state = 'error';
    errorKind = kind;
    errorTitle.textContent = info.title;
    errorText.textContent = info.text;
    retryButton.hidden = !info.canRetry;
    loadingBox.hidden = true;
    errorBox.hidden = false;
    splash.classList.remove('splash--done');
    setFrameBlocked(true);
  }

  function showApp() {
    window.clearTimeout(timeoutId);
    state = 'ready';
    errorKind = '';
    setFrameBlocked(false);
    splash.classList.add('splash--done');
  }

  function loadApp() {
    if (!isConfigured()) { showError('notConfigured'); return; }
    if (navigator.onLine === false) { showError('offline'); return; }

    state = 'loading';
    showLoading();
    window.clearTimeout(timeoutId);
    timeoutId = window.setTimeout(() => {
      if (state === 'loading') showError(navigator.onLine === false ? 'offline' : 'timeout');
    }, LOAD_TIMEOUT_MS);
    // กำหนด src ใหม่ทุกครั้ง = สั่งโหลดใหม่ (แม้เป็นลิงก์เดิม)
    frame.src = EXEC_URL;
  }

  // เหตุการณ์ load ของ iframe เกิดขึ้นแม้เป็นหน้าแจ้งข้อผิดพลาดของเบราว์เซอร์
  // จึงตรวจสถานะออนไลน์ซ้ำ และรับเฉพาะตอนที่กำลังโหลดอยู่เท่านั้น
  frame.addEventListener('load', () => {
    if (state !== 'loading') return;
    if (navigator.onLine === false) { showError('offline'); return; }
    showApp();
  });

  retryButton.addEventListener('click', loadApp);

  window.addEventListener('online', () => {
    if (state === 'error' && errorKind !== 'notConfigured') loadApp();
  });
  window.addEventListener('offline', () => {
    if (state === 'loading') showError('offline');
  });

  // ---------------------------------------------------------------------
  // 2) ติดตั้งแอป — Android / คอมพิวเตอร์ (Chrome, Edge)
  // ---------------------------------------------------------------------
  const installBar = byId('bar-install');
  const installButton = byId('btn-install');
  const installCloseButton = byId('btn-install-close');
  let deferredInstallPrompt = null;
  let installDismissed = false;   // "ไว้ทีหลัง" จำไว้เฉพาะรอบการเปิดนี้

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();       // ใช้ปุ่มของเราแทนแถบของเบราว์เซอร์
    deferredInstallPrompt = event;
    if (!isStandalone() && !installDismissed) installBar.hidden = false;
  });

  installButton.addEventListener('click', () => {
    const promptEvent = deferredInstallPrompt;
    if (!promptEvent) { installBar.hidden = true; return; }
    deferredInstallPrompt = null;
    installBar.hidden = true;
    promptEvent.prompt();
    // ไม่ว่าผู้ใช้จะกดติดตั้งหรือยกเลิก ก็ซ่อนแถบไว้ (เบราว์เซอร์จะเสนอใหม่เองภายหลัง)
    promptEvent.userChoice.catch(() => null);
  });

  installCloseButton.addEventListener('click', () => {
    installDismissed = true;
    installBar.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installBar.hidden = true;
  });

  // ---------------------------------------------------------------------
  // 3) คำแนะนำติดตั้งบน iPhone / iPad (iOS ไม่มีปุ่มติดตั้งอัตโนมัติ)
  // ---------------------------------------------------------------------
  function setupIosGuide() {
    const ua = navigator.userAgent || '';
    const isIos = /iPhone|iPad|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);   // iPad รุ่นใหม่แจ้งตัวเป็น Mac
    if (!isIos || isStandalone() || safeStorage.get(IOS_DISMISS_KEY) === '1') return;

    const iosBar = byId('bar-ios');
    // เบราว์เซอร์อื่นบน iOS บางรุ่นไม่มีเมนู "เพิ่มไปยังหน้าจอโฮม"
    if (/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) byId('ios-not-safari').hidden = false;
    iosBar.hidden = false;

    byId('btn-ios-close').addEventListener('click', () => {
      safeStorage.set(IOS_DISMISS_KEY, '1');
      iosBar.hidden = true;
    });
  }

  // ---------------------------------------------------------------------
  // 4) Service worker + แจ้งเวอร์ชันใหม่
  //    sw.js ใหม่จะเข้าควบคุมหน้าทันที (skipWaiting + clients.claim)
  //    ถ้าหน้านี้มีตัวควบคุมเดิมอยู่แล้ว แปลว่าเป็น "การอัปเดต" → แสดงแถบให้ผู้ใช้แตะเพื่อโหลดใหม่เอง
  //    (ไม่โหลดใหม่อัตโนมัติ เพราะครูอาจกำลังเช็กชื่อค้างอยู่ในระบบ)
  // ---------------------------------------------------------------------
  function setupServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;

    const updateBar = byId('bar-update');
    let hasController = Boolean(navigator.serviceWorker.controller);
    let registration = null;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hasController) updateBar.hidden = false;
      hasController = true;
    });

    byId('btn-update').addEventListener('click', () => {
      window.location.reload();
    });

    navigator.serviceWorker.register('sw.js').then((reg) => {
      registration = reg;
    }).catch(() => {
      // ลงทะเบียนไม่ได้ (เช่น โหมดส่วนตัวบางเบราว์เซอร์) — แอปยังใช้งานได้ตามปกติ เพียงไม่มีแคชเปลือก
    });

    // ตรวจเวอร์ชันใหม่ทุกครั้งที่กลับมาเปิดแอป
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && registration) {
        registration.update().catch(() => null);
      }
    });
  }

  // ---------------------------------------------------------------------
  // เริ่มทำงาน
  // ---------------------------------------------------------------------
  loadApp();
  setupIosGuide();
  setupServiceWorker();
})();
