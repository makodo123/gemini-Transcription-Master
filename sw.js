// 讓網站可以安裝成 App：沒有網路也打得開，並接收其他 App 分享過來的錄音。
// 只處理這個網站自己的檔案；送給 Gemini 的請求不經過這裡，也不會被快取。

const SHELL = 'gtm-shell';
// 和 utils/sharedFile.ts 的名稱要一致
const SHARED = 'gtm-shared';
const HOME = self.registration.scope;
const SHARED_FILE = `${HOME}shared-file`;

/** 存下首頁和它用到的程式、樣式。先存好檔案才換首頁，中途斷網也不會留下打不開的版本 */
const saveShell = async response => {
  const cache = await caches.open(SHELL);
  const html = await response.clone().text();
  const assets = [...new Set(html.match(/[^"']*\/assets\/[^"']+/g) ?? [])].map(path => new URL(path, HOME).href);
  const saved = (await cache.keys()).map(request => request.url);
  await cache.addAll(assets.filter(url => !saved.includes(url)));
  await cache.put(HOME, response);
  // 舊版的檔案不再需要
  await Promise.all(saved.filter(url => url !== HOME && !assets.includes(url)).map(url => cache.delete(url)));
};

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(fetch(HOME, { cache: 'reload' }).then(saveShell));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

/** 首頁一律先抓最新版，連不上才用存下來的 */
const openPage = async event => {
  try {
    const response = await fetch(event.request);
    if (response.ok) event.waitUntil(saveShell(response.clone()).catch(() => {}));
    return response;
  } catch (error) {
    const saved = await caches.match(HOME, { cacheName: SHELL, ignoreVary: true });
    if (saved) return saved;
    throw error;
  }
};

/** 其他 App 分享過來的錄音：先放著，打開首頁後由網頁取走並刪除 */
const receiveShare = async request => {
  try {
    // 系統的分享沒有來源網頁；從別的網站送來的是偽造的，不收
    // （別的網站可以隱藏來源，所以網頁那邊還會確認是不是在安裝好的 App 裡）
    if (/^https?:/.test(request.referrer) && new URL(request.referrer).origin !== self.location.origin) throw new Error('Cross-site share rejected');
    const file = (await request.formData()).get('file');
    if (!(file instanceof File)) throw new Error('No file shared');
    await (await caches.open(SHARED)).put(SHARED_FILE, new Response(file, {
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    }));
  } catch (error) {
    // 空間不足等：網頁找不到檔案時會說明
    console.error('Failed to receive shared file:', error);
  }
  return Response.redirect(`${HOME}?shared`, 303);
};

self.addEventListener('fetch', event => {
  const { request } = event;
  if (!request.url.startsWith(HOME)) return;
  if (request.method === 'POST' && request.url === `${HOME}share-target`) event.respondWith(receiveShare(request));
  else if (request.method !== 'GET') return;
  else if (request.mode === 'navigate') event.respondWith(openPage(event));
  // 檔名含有內容的雜湊，內容不會變：有存就直接用（不管 Vary 標頭，否則存了也可能對不到）
  else if (request.url.startsWith(`${HOME}assets/`)) event.respondWith(caches.match(request, { cacheName: SHELL, ignoreVary: true }).then(saved => saved ?? fetch(request)));
});
