/** 觸控為主的裝置（手機、平板） */
export const isTouchDevice = (): boolean => window.matchMedia?.('(pointer: coarse)').matches ?? false;

/** iPhone 或 iPad；iPad 的 Safari 會自稱是 Mac，靠觸控點數分辨 */
export const isIos = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** 已經安裝成 App 打開（不是在瀏覽器分頁裡） */
export const isInstalled = (): boolean =>
  (window.matchMedia?.('(display-mode: standalone)').matches ?? false) || (navigator as { standalone?: boolean }).standalone === true;
