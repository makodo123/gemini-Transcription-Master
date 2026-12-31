import { isInstalled } from './device';

// 和 public/sw.js 的名稱要一致
const CACHE = 'gtm-shared';
const PATH = 'shared-file';

/** 這次是不是從其他 App 的「分享」打開的 */
export const openedByShare = (): boolean => new URLSearchParams(window.location.search).has('shared');

/** 取走分享過來的錄音；拿到就從瀏覽器刪除，不會留著。沒有檔案時回傳 null */
export const takeSharedFile = async (): Promise<File | null> => {
  // 網址改回原樣，重新整理時才不會又找一次
  window.history.replaceState(null, '', window.location.pathname);
  try {
    const cache = await caches.open(CACHE);
    const response = await cache.match(PATH);
    if (!response) return null;
    // 系統的分享一定是在安裝好的 App 裡打開；出現在一般分頁，就是別的網站隱藏來源偽造的
    if (!isInstalled()) {
      await cache.delete(PATH);
      return null;
    }
    const name = decodeURIComponent(response.headers.get('x-file-name') ?? '');
    const type = response.headers.get('content-type') ?? '';
    const file = new File([await response.blob()], name || '分享的錄音', { type: type === 'application/octet-stream' ? '' : type });
    await cache.delete(PATH);
    return file;
  } catch (error) {
    console.error('Failed to read shared file:', error);
    return null;
  }
};
