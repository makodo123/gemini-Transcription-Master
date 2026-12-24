import { useEffect } from 'react';

/** active 時不讓螢幕自動關閉：手機一鎖定，瀏覽器就會暫停網頁，轉錄也跟著停。不支援或被拒絕時照常使用 */
export const useWakeLock = (active: boolean) => {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let released = false;
    let lock: WakeLockSentinel | null = null;
    const acquire = async () => {
      // 切到別的 App 時系統會收回，回來要重新取得
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (released) next.release();
        else lock = next;
      } catch (error) {
        console.warn('Wake lock unavailable:', error);
      }
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', acquire);
      lock?.release();
    };
  }, [active]);
};
