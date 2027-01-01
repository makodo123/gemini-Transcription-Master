import { TranscriptSegment, SpeakerHint } from "../types";
import { validSegments } from "./segmentValidation";
import { ChunkEdges } from "./chunkBoundary";

interface SavedProgress {
  fileName: string;
  fileSize: number;
  transcripts: TranscriptSegment[];
  processedChunks: number;
  /** 已完成的片段編號（並行轉錄時完成順序不一定連續） */
  completedChunks: number[];
  totalChunks: number;
  timestamp: number;
  /** 這份逐字稿開始轉錄時用的講者名單；續傳沿用，名字才不會前後不一 */
  speakers?: SpeakerHint[];
  /** 各段開頭與結尾的原始結果，續傳後和相鄰的段落接合用 */
  edges?: Record<number, ChunkEdges>;
  /** 最後由哪個分頁寫入 */
  owner?: string;
  /** 自動保存的逐字稿是哪一份；續傳時接著更新同一份 */
  transcriptId?: string;
}

export type ProgressSummary = Pick<SavedProgress, 'fileName' | 'fileSize' | 'processedChunks' | 'totalChunks' | 'transcriptId'>;

// 每個檔案各存一份，同時在好幾個分頁轉錄不同檔案時才不會互相覆蓋
export const PROGRESS_KEY_PREFIX = 'transcription_progress:';
const keyOf = (fileName: string, fileSize: number) => `${PROGRESS_KEY_PREFIX}${fileSize}:${fileName}`;
// 舊版全部檔案共用這一個
const LEGACY_KEY = 'transcription_progress';
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

// 每次打開頁面不同，用來分辨進度是不是這個分頁寫的
const pageId = Math.random().toString(36).slice(2);

// localStorage 寫不進去（空間滿了、被瀏覽器封鎖）時留在記憶體，至少這次打開期間停止後還能續傳
const unsaved = new Map<string, SavedProgress>();

const write = (progress: SavedProgress): void => {
  const key = keyOf(progress.fileName, progress.fileSize);
  const next = { ...progress, timestamp: Date.now(), owner: pageId };
  try {
    localStorage.setItem(key, JSON.stringify(next));
    unsaved.delete(key);
  } catch (error) {
    console.error('Failed to save progress:', error);
    unsaved.set(key, next);
  }
};

const remove = (key: string): void => {
  unsaved.delete(key);
  try {
    localStorage.removeItem(key);
  } catch (error) {
    console.error('Failed to clear progress:', error);
  }
};

/** 舊版沒有；格式不對的那幾段不用，接合時會改成照時間取捨 */
export const validEdges = (value: unknown): Record<number, ChunkEdges> =>
  Object.fromEntries(Object.entries((value ?? {}) as Record<number, ChunkEdges>).filter(([, e]) =>
    validSegments(e?.head) && validSegments(e?.tail) && Array.isArray(e?.shown)
    && (e.speakers === undefined || (Array.isArray(e.speakers) && e.speakers.every(s => typeof s === 'string')))));

/** 檢查格式與期限；不能用的回傳 null */
const parse = (value: unknown): SavedProgress | null => {
  const progress = value as SavedProgress | null;
  if (!progress || typeof progress.fileName !== 'string' || typeof progress.fileSize !== 'number'
    || !validSegments(progress.transcripts) || !Number.isInteger(progress.totalChunks) || progress.totalChunks < 1
    || typeof progress.timestamp !== 'number' || Date.now() - progress.timestamp > MAX_AGE_MS) return null;
  const { totalChunks, processedChunks } = progress;
  // 舊版進度只記錄「前 N 段已完成」，轉成片段編號清單
  const completedChunks = Array.from({ length: totalChunks }, (_, i) => i).filter(i =>
    Array.isArray(progress.completedChunks) ? progress.completedChunks.includes(i) : i < processedChunks);
  return {
    ...progress,
    transcriptId: typeof progress.transcriptId === 'string' ? progress.transcriptId : undefined,
    completedChunks,
    processedChunks: completedChunks.length,
    speakers: Array.isArray(progress.speakers)
      ? progress.speakers.filter(h => typeof h?.name === 'string' && typeof h?.role === 'string')
      : [],
    edges: validEdges(progress.edges),
  };
};

/** 讀一份進度；壞掉或過期的順便清掉 */
const read = (key: string): SavedProgress | null => {
  const inMemory = unsaved.get(key);
  if (inMemory) return inMemory;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(key);
    if (saved === null) return null;
    const progress = parse(JSON.parse(saved));
    if (progress) return progress;
  } catch (error) {
    console.error('Failed to load progress:', error);
    if (saved === null) return null; // 讀不到儲存空間，不是資料壞掉
  }
  remove(key);
  return null;
};

/** 舊版存的那一份搬到新的位置，更新網站後仍能續傳 */
const migrateLegacy = (): void => {
  try {
    if (localStorage.getItem(LEGACY_KEY) === null) return;
    const progress = read(LEGACY_KEY);
    if (progress) {
      const key = keyOf(progress.fileName, progress.fileSize);
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(progress));
    }
    localStorage.removeItem(LEGACY_KEY);
  } catch (error) {
    console.error('Failed to migrate progress:', error);
  }
};

/**
 * 保存轉錄進度
 */
export const saveProgress = (
  fileName: string,
  fileSize: number,
  transcripts: TranscriptSegment[],
  completedChunks: number[],
  totalChunks: number,
  speakers: SpeakerHint[] = [],
  edges: Record<number, ChunkEdges> = {},
  transcriptId?: string
): void => {
  write({
    fileName,
    fileSize,
    transcripts,
    processedChunks: completedChunks.length,
    completedChunks,
    totalChunks,
    timestamp: Date.now(),
    speakers,
    edges,
    transcriptId,
  });
};

/**
 * 使用者在停止、暫停或有段落失敗時改了逐字稿：同步到這個檔案的進度，續傳時才不會蓋掉修改。
 * 沒有這個檔案的進度（例如已全部完成）就不做事；別的分頁已經接手轉錄這個檔案時也不寫，
 * 否則這個分頁較舊的內容會蓋掉那邊新完成的段落。
 */
export const updateProgressTranscripts = (fileName: string, fileSize: number, transcripts: TranscriptSegment[]): void => {
  const progress = loadProgress(fileName, fileSize);
  if (progress?.owner === pageId) write({ ...progress, transcripts });
};

/** 從這份進度續傳：之後由這個分頁負責更新 */
export const claimProgress = (fileName: string, fileSize: number): void => {
  const progress = loadProgress(fileName, fileSize);
  if (progress) write(progress);
};

/**
 * 讀回這個檔案的轉錄進度
 */
export const loadProgress = (fileName: string, fileSize: number): SavedProgress | null => {
  migrateLegacy();
  return read(keyOf(fileName, fileSize));
};

/**
 * 所有未完成的進度，最近的在前（用來在頁面上提醒使用者）
 */
export const listProgress = (): ProgressSummary[] => {
  migrateLegacy();
  const keys = new Set(unsaved.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      if (key.startsWith(PROGRESS_KEY_PREFIX)) keys.add(key);
    }
  } catch (error) {
    console.error('Failed to read progress:', error);
  }
  return [...keys].flatMap(key => read(key) ?? []).sort((a, b) => b.timestamp - a.timestamp);
};

/**
 * 清除這個檔案保存的進度
 */
export const clearProgress = (fileName: string, fileSize: number): void => {
  migrateLegacy();
  remove(keyOf(fileName, fileSize));
};
