import { TranscriptSegment, SpeakerHint } from "../types";
import { validSegments } from "./segmentValidation";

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
}

const STORAGE_KEY = 'transcription_progress';
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

// localStorage 寫不進去（空間滿了、被瀏覽器封鎖）時留在記憶體，至少這次打開期間停止後還能續傳
let unsaved: SavedProgress | null = null;

const write = (progress: SavedProgress): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    unsaved = null;
  } catch (error) {
    console.error('Failed to save progress:', error);
    unsaved = progress;
  }
};

const read = (): SavedProgress | null => {
  if (unsaved) return unsaved;
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved ? JSON.parse(saved) : null;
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
  speakers: SpeakerHint[] = []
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
  });
};

/**
 * 使用者在停止、暫停或有段落失敗時改了逐字稿：同步到這個檔案的進度，續傳時才不會蓋掉修改。
 * 沒有這個檔案的進度（例如已全部完成）就不做事。
 */
export const updateProgressTranscripts = (fileName: string, fileSize: number, transcripts: TranscriptSegment[]): void => {
  const progress = loadProgress(fileName, fileSize);
  if (progress) write({ ...progress, transcripts, timestamp: Date.now() });
};

/**
 * 讀回這個檔案的轉錄進度
 */
export const loadProgress = (
  fileName: string,
  fileSize: number
): SavedProgress | null => {
  try {
    const progress = read();
    if (!progress) {
      // 內容是 null 之類的壞資料也清掉
      if (localStorage.getItem(STORAGE_KEY) !== null) clearProgress();
      return null;
    }

    // 格式壞掉的進度無法續傳，直接清掉
    if (!validSegments(progress.transcripts) || !Number.isInteger(progress.totalChunks)
      || typeof progress.timestamp !== 'number') {
      clearProgress();
      return null;
    }

    // 檢查是不是同一個檔案
    if (progress.fileName !== fileName || progress.fileSize !== fileSize) {
      return null;
    }

    // 檢查是否過期
    if (Date.now() - progress.timestamp > MAX_AGE_MS) {
      clearProgress();
      return null;
    }

    // 舊版進度只記錄「前 N 段已完成」，轉成片段編號清單
    if (!Array.isArray(progress.completedChunks)) {
      progress.completedChunks = Array.from({ length: progress.processedChunks }, (_, i) => i);
    }
    if (!Array.isArray(progress.speakers)) progress.speakers = [];

    return progress;
  } catch (error) {
    console.error('Failed to load progress:', error);
    return null;
  }
};

/**
 * 不指定檔案，看看有沒有未完成的進度（用來在頁面上提醒使用者）
 */
export const peekProgress = (): Pick<SavedProgress, 'fileName' | 'fileSize' | 'processedChunks' | 'totalChunks'> | null => {
  try {
    const progress = read();
    return progress ? loadProgress(progress.fileName, progress.fileSize) : null;
  } catch (error) {
    console.error('Failed to read progress:', error);
    return null;
  }
};

/**
 * 清除保存的進度
 */
export const clearProgress = (): void => {
  unsaved = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.error('Failed to clear progress:', error);
  }
};
