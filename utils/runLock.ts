// 同一個檔案同時只讓一個分頁轉錄：兩邊一起跑會重複花額度，也會互相改到同一份進度。
// 用瀏覽器的 Web Locks：分頁關閉或當掉時會自動釋放，不會留下解不開的鎖

const lockName = (fileName: string, fileSize: number) => `transcribe:${fileSize}:${fileName}`;

// 剛按停止又馬上繼續時，同一個分頁上一輪的鎖可能還在釋放，等一下再判定是別的分頁
const WAIT_MS = 1000;

/**
 * 取得這個檔案的轉錄權，回傳釋放用的函式；另一個分頁正在轉錄時回傳 null。
 * 瀏覽器不支援或不允許使用鎖時照常轉錄。
 */
export const acquireRunLock = (fileName: string, fileSize: number): Promise<(() => void) | null> => {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise(resolve => {
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), WAIT_MS);
    navigator.locks
      .request(lockName(fileName, fileSize), { signal: waiting.signal }, () => new Promise<void>(release => {
        clearTimeout(timer);
        resolve(release);
      }))
      .catch(error => {
        clearTimeout(timer);
        resolve(waiting.signal.aborted ? null : () => {});
        if (!waiting.signal.aborted) console.warn('Run lock unavailable:', error);
      });
  });
};

/** 這些檔案裡，哪些正在（任何分頁）轉錄 */
export const findRunning = async <T extends { fileName: string; fileSize: number }>(files: T[]): Promise<T[]> => {
  try {
    const held = new Set((await navigator.locks.query()).held?.map(lock => lock.name));
    return files.filter(f => held.has(lockName(f.fileName, f.fileSize)));
  } catch {
    return [];
  }
};
