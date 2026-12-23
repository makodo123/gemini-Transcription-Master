/**
 * 估計這一輪還要多少毫秒。好幾段同時進行，第一段完成時其他段也差不多了：
 * 進行中的段落依已經過的時間算進度，不然一開始會高估好幾倍。
 */
export const estimateRemainingMs = (elapsedMs: number, finishedMs: number[], inFlightMs: number[], totalChunks: number): number => {
  const average = finishedMs.reduce((sum, ms) => sum + ms, 0) / finishedMs.length;
  const done = finishedMs.length + inFlightMs.reduce((sum, ms) => sum + Math.min(0.9, ms / average), 0);
  return Math.max(0, totalChunks - done) * (elapsedMs / done);
};

/** 某個模型上次轉錄的速度，用來在選檔後預估所需時間 */
export interface SpeedHistory {
  /** 單段 API 請求平均秒數 */
  secondsPerChunk: number;
  /** 讀取（解碼）每秒音訊所需秒數 */
  decodeSecondsPerAudioSecond: number;
}

const STORAGE_KEY = 'transcription_speed';
// 舊版只記一份速度（當時預設的模型）；換模型後速度差很多，所以現在每個模型各記一份
const LEGACY_MODEL = 'gemini-3-flash-preview';

const isValid = (h: unknown): h is SpeedHistory => {
  const s = h as SpeedHistory | null;
  return !!s && typeof s.secondsPerChunk === 'number' && s.secondsPerChunk > 0
    && typeof s.decodeSecondsPerAudioSecond === 'number' && s.decodeSecondsPerAudioSecond >= 0;
};

const readAll = (): Record<string, SpeedHistory> => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return {};
    if ('secondsPerChunk' in saved) return isValid(saved) ? { [LEGACY_MODEL]: saved } : {};
    return Object.fromEntries(Object.entries(saved).filter(([, value]) => isValid(value))) as Record<string, SpeedHistory>;
  } catch (error) {
    console.error('Failed to load speed history:', error);
    return {};
  }
};

export const saveSpeedHistory = (model: string, history: SpeedHistory): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [model]: history }));
  } catch (error) {
    console.error('Failed to save speed history:', error);
  }
};

/** 這個模型上次的速度；沒用過這個模型就是 null（別的模型的速度不能拿來估） */
export const loadSpeedHistory = (model: string): SpeedHistory | null => readAll()[model] ?? null;
