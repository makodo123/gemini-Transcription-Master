import { SpeakerHint, Summary, TranscriptSegment } from '../types';
import { validSegments } from './segmentValidation';
import { validSummary } from './summaryText';
import { ChunkEdges } from './chunkBoundary';

/**
 * 自動保存的逐字稿，每次轉錄一份。平常存在 IndexedDB（容量大）；localStorage 只當備份：
 * 關掉頁面的瞬間來不及寫 IndexedDB，或瀏覽器不能用 IndexedDB 時先放那裡，下次打開再搬過去。
 */
export interface SavedTranscript {
  id: string;
  fileName: string;
  fileSize: number;
  transcripts: TranscriptSegment[];
  savedAt: number;
  /** 使用者取的名稱；沒取就顯示檔名 */
  title?: string;
  /** 轉錄時分成幾段；舊版保存的沒有 */
  totalChunks?: number;
  /** 最後由哪個分頁保存 */
  writer?: string;
  /** 已經轉好的是哪幾段；少於 totalChunks 就是還沒轉完。舊版保存的沒有 */
  doneChunks?: number[];
  /** 轉錄用的模型 */
  model?: string;
  /** 轉錄前填的講者；接著轉、單獨重轉時沿用，名字才會一致 */
  hints?: SpeakerHint[];
  /** 還沒轉完時：各段開頭與結尾的原始結果，接著轉時用來對齊講者、接合前後段 */
  edges?: Record<number, ChunkEdges>;
  /** 這份逐字稿的摘要；沒產生過就沒有 */
  summary?: Summary;
}

/** 清單上顯示的資料，不含內容 */
export interface TranscriptInfo {
  id: string;
  fileName: string;
  fileSize: number;
  title?: string;
  savedAt: number;
  count: number;
  hasSummary: boolean;
  model?: string;
  /** 還沒轉完時：轉好幾段、總共幾段 */
  unfinished?: { done: number; total: number };
}

export const infoOf = ({ id, fileName, fileSize, title, savedAt, transcripts, summary, model, doneChunks, totalChunks }: SavedTranscript): TranscriptInfo => ({
  id, fileName, fileSize, title, savedAt, model,
  count: transcripts.filter(t => t.failedChunk === undefined).length,
  hasSummary: !!summary,
  unfinished: isUnfinished({ doneChunks, totalChunks }) ? { done: doneChunks!.length, total: totalChunks! } : undefined,
});

/** 有轉好的段落、但還沒全部轉完 */
export const isUnfinished = ({ doneChunks, totalChunks }: Pick<SavedTranscript, 'doneChunks' | 'totalChunks'>) =>
  !!doneChunks && !!totalChunks && doneChunks.length < totalChunks;

export const newTranscriptId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// ---------- 保存期限 ----------

// 共用電腦上不要一直留著別人的逐字稿，預設 7 天；0 是不自動刪除
export const KEEP_DAYS_CHOICES = [7, 30, 0] as const;
const KEEP_DAYS_KEY = 'transcript_keep_days';

export const loadKeepDays = (): number => {
  try {
    const saved = localStorage.getItem(KEEP_DAYS_KEY);
    return KEEP_DAYS_CHOICES.find(days => String(days) === saved) ?? KEEP_DAYS_CHOICES[0];
  } catch {
    return KEEP_DAYS_CHOICES[0];
  }
};

export const saveKeepDays = (days: number): void => {
  try {
    localStorage.setItem(KEEP_DAYS_KEY, String(days));
  } catch (error) {
    console.error('Failed to save keep days:', error);
  }
};

export const isExpired = (savedAt: number, keepDays: number) =>
  keepDays > 0 && Date.now() - savedAt > keepDays * 24 * 60 * 60 * 1000;

// ---------- 檢查格式 ----------

/** 格式不對的那幾段不用，接合時會改成照時間取捨 */
const validEdges = (value: unknown): Record<number, ChunkEdges> =>
  Object.fromEntries(Object.entries((value ?? {}) as Record<number, ChunkEdges>).filter(([, e]) =>
    validSegments(e?.head) && validSegments(e?.tail) && Array.isArray(e?.shown)
    && (e.speakers === undefined || (Array.isArray(e.speakers) && e.speakers.every(s => typeof s === 'string')))));

// 每段 5 分鐘，超過 400 小時一定是壞掉的資料；照著畫每一段會讓頁面卡死
const MAX_CHUNKS = 5000;

/** 資料可能是舊版、或被其他程式改壞；不能用的回傳 null */
const parse = (value: unknown): SavedTranscript | null => {
  const saved = value as SavedTranscript | null;
  const transcripts = validSegments(saved?.transcripts);
  if (!saved || !transcripts || typeof saved.fileName !== 'string'
    || typeof saved.fileSize !== 'number' || typeof saved.savedAt !== 'number') return null;
  const totalChunks = Number.isInteger(saved.totalChunks) && saved.totalChunks! > 0 && saved.totalChunks! <= MAX_CHUNKS ? saved.totalChunks! : undefined;
  const doneChunks = totalChunks && Array.isArray(saved.doneChunks)
    ? [...new Set(saved.doneChunks)].filter(i => Number.isInteger(i) && i >= 0 && i < totalChunks) : undefined;
  // 沒有內容的不留；但還沒轉完、轉好的那幾段剛好沒人說話時，要記得接著從哪裡轉
  if (transcripts.length === 0 && !(doneChunks?.length && isUnfinished({ doneChunks, totalChunks }))) return null;
  return {
    ...saved,
    // 舊版只存一份，沒有編號；用保存時間當編號，同一份不會搬成兩份
    id: typeof saved.id === 'string' ? saved.id : `saved-${saved.savedAt}`,
    title: typeof saved.title === 'string' ? saved.title : undefined,
    summary: validSummary(saved.summary),
    edges: saved.edges && validEdges(saved.edges),
    totalChunks,
    doneChunks,
    writer: typeof saved.writer === 'string' ? saved.writer : undefined,
    model: typeof saved.model === 'string' ? saved.model : undefined,
    hints: Array.isArray(saved.hints) ? saved.hints.filter(h => typeof h?.name === 'string' && typeof h?.role === 'string') : undefined,
  };
};

// ---------- localStorage 備份 ----------

// 舊版只有這一個；現在每份逐字稿各用一個（後面加「:編號」），好幾個分頁同時關掉也不會互相蓋掉
const BACKUP_KEY = 'transcription_last';
const backupKeyOf = (id: string) => `${BACKUP_KEY}:${id}`;

/** 馬上寫好，給關掉頁面的瞬間用；回傳有沒有成功 */
export const writeBackup = (saved: SavedTranscript): boolean => {
  try {
    localStorage.setItem(backupKeyOf(saved.id), JSON.stringify(saved));
    return true;
  } catch (error) {
    console.error('Failed to back up transcript:', error);
    return false;
  }
};

const removeBackup = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch (error) {
    console.error('Failed to remove backup:', error);
  }
};

/** 所有備份；壞掉或過期的順便刪掉 */
const readBackups = (keepDays: number): { key: string; saved: SavedTranscript }[] => {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      if (key === BACKUP_KEY || key.startsWith(`${BACKUP_KEY}:`)) keys.push(key);
    }
  } catch (error) {
    console.error('Failed to read backups:', error);
  }
  return keys.flatMap(key => {
    let saved: SavedTranscript | null = null;
    try {
      saved = parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
    } catch (error) {
      console.error('Failed to parse backup:', error);
    }
    if (saved && !isExpired(saved.savedAt, keepDays)) return [{ key, saved }];
    removeBackup(key);
    return [];
  });
};

// ---------- IndexedDB ----------

const DB_NAME = 'gemini-transcripts';
const STORE = 'transcripts';
let opening: Promise<IDBDatabase> | null = null;

const openDb = (): Promise<IDBDatabase> => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
  request.onsuccess = () => {
    const db = request.result;
    // 瀏覽器清掉資料、或別的分頁要升級資料庫時，下次重新打開
    db.onclose = () => { opening = null; };
    db.onversionchange = () => { db.close(); opening = null; };
    resolve(db);
  };
  request.onerror = () => reject(request.error);
}).catch(error => {
  opening = null;
  throw error;
});

/** 在一次交易裡做完 action，真的寫好才算完成；action 回傳的請求結果就是回傳值 */
const withStore = async <T = void>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> => {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const request = action(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request?.result as T);
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
  });
};

/** 讀出現有的那一份，改好再寫回去；change 回傳 null 就不寫 */
const update = (id: string, change: (existing: SavedTranscript | undefined) => SavedTranscript | null) =>
  withStore('readwrite', store => {
    const request: IDBRequest<SavedTranscript | undefined> = store.get(id);
    request.onsuccess = () => {
      const next = change(request.result);
      if (next) store.put(next);
    };
  });

// ---------- 對外 ----------

// 每次打開頁面不同，用來分辨是哪個分頁保存的
const pageId = Math.random().toString(36).slice(2);

/** outdated：別的分頁已經接著轉出更多段落，這裡較舊的內容不能蓋掉它 */
export type SaveResult = 'saved' | 'failed' | 'outdated';

/** 保存一份（同編號的會更新，名稱保留） */
export const saveTranscript = async (saved: SavedTranscript): Promise<SaveResult> => {
  const record = { ...saved, writer: pageId };
  let outdated = false;
  try {
    await update(saved.id, existing => {
      outdated = !!existing && existing.writer !== pageId && (existing.doneChunks?.length ?? 0) > (saved.doneChunks?.length ?? 0);
      return outdated ? null : { ...record, title: existing?.title ?? saved.title };
    });
    // 已經寫好，不用再留備份
    removeBackup(backupKeyOf(saved.id));
    return outdated ? 'outdated' : 'saved';
  } catch (error) {
    console.error('Failed to save transcript:', error);
    return writeBackup(record) ? 'saved' : 'failed';
  }
};

// 讀清單時會把備份搬進 IndexedDB；刪除要等它搬完，剛刪掉的才不會又被寫回去
let listing: Promise<unknown> = Promise.resolve();

/** 保存的全部逐字稿，最近的在前；過期的順便刪掉 */
export const listTranscripts = (keepDays = loadKeepDays()): Promise<TranscriptInfo[]> => {
  const result = listing.then(() => readList(keepDays));
  listing = result;
  return result;
};

const readList = async (keepDays: number): Promise<TranscriptInfo[]> => {
  const infos = new Map<string, TranscriptInfo>();
  try {
    for (const { key, saved } of readBackups(keepDays)) {
      await update(saved.id, existing =>
        existing && existing.savedAt >= saved.savedAt ? null : { ...saved, title: existing?.title ?? saved.title });
      removeBackup(key);
    }
    const unusable: IDBValidKey[] = [];
    await withStore('readonly', store => {
      // 一份一份讀，不把全部內容同時留在記憶體
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const saved = parse(cursor.value);
        if (saved && !isExpired(saved.savedAt, keepDays)) infos.set(saved.id, infoOf(saved));
        else unusable.push(cursor.key);
        cursor.continue();
      };
    });
    if (unusable.length > 0) await withStore('readwrite', store => { for (const key of unusable) store.delete(key); });
  } catch (error) {
    console.error('Failed to list transcripts:', error);
  }
  // 不能用 IndexedDB 時還留在備份裡的
  for (const { saved } of readBackups(keepDays)) if (!infos.has(saved.id)) infos.set(saved.id, infoOf(saved));
  return [...infos.values()].sort((a, b) => b.savedAt - a.savedAt);
};

const findBackup = (id: string) => readBackups(0).find(b => b.saved.id === id)?.saved ?? null;

/** 讀出一份的全部內容；已經刪掉時是 null */
export const openTranscript = async (id: string): Promise<SavedTranscript | null> => {
  try {
    return parse(await withStore<unknown>('readonly', store => store.get(id))) ?? findBackup(id);
  } catch (error) {
    console.error('Failed to open transcript:', error);
    return findBackup(id);
  }
};

/** 以前另外存的續傳進度；現在都在逐字稿裡，留著只是多一份沒人管的內容 */
export const removeOldProgress = (): void => {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('transcription_progress')) localStorage.removeItem(key);
  } catch (error) {
    console.error('Failed to remove old progress:', error);
  }
};

/** 取名稱；空白就回到檔名 */
export const renameTranscript = async (id: string, title: string): Promise<void> => {
  const name = title.trim() || undefined;
  const backup = findBackup(id);
  if (backup) writeBackup({ ...backup, title: name });
  try {
    await update(id, existing => (existing ? { ...existing, title: name } : null));
  } catch (error) {
    console.error('Failed to rename transcript:', error);
  }
};

export const deleteTranscripts = async (ids: string[]): Promise<void> => {
  await listing;
  for (const { key, saved } of readBackups(0)) if (ids.includes(saved.id)) removeBackup(key);
  try {
    await withStore('readwrite', store => { for (const id of ids) store.delete(id); });
  } catch (error) {
    console.error('Failed to delete transcripts:', error);
  }
};
