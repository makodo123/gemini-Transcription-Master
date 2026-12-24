export interface TranscriptSegment {
  /** 畫面列表用的穩定識別碼；舊版保存的進度沒有，載入時補上 */
  id?: string;
  speaker: string;
  timestamp: string; // Original timestamp string from AI (e.g. "00:15")
  startTimeSeconds: number; // Calculated absolute seconds
  text: string;
  /** 使用者改過時間：和相鄰段落接合時不能換回原本的 */
  timeEdited?: boolean;
  /** 轉錄失敗的佔位段落所屬的片段編號；重試時依此找出要重送的片段 */
  failedChunk?: number;
  /** 沒填講者名單時：這句是第幾段轉出來的、當時的標籤，用來對齊前後段的講者 */
  chunk?: number;
  raw?: string;
}

/** 摘要裡的一項 */
export interface SummaryItem {
  text: string;
  /** 出自錄音的第幾秒；對不到逐字稿時沒有 */
  time?: number;
  /** 待辦事項：負責的人、期限；沒提到就沒有 */
  owner?: string;
  due?: string;
}

export interface Summary {
  overview: string;
  points: SummaryItem[];
  decisions: SummaryItem[];
  todos: SummaryItem[];
  /** 提出了但還沒有結論的問題 */
  questions: SummaryItem[];
  /** 依哪一版逐字稿產生的；逐字稿改過就對不上 */
  basis: string;
}

export interface ProcessingStats {
  totalChunks: number;
  processedChunks: number;
  currentAction: string;
  /** 標題下方的補充說明（例如預估剩餘時間、停止後怎麼繼續） */
  note?: string;
}

export enum AppStatus {
  IDLE = 'IDLE',
  PREPARING = 'PREPARING', // Decoding/Slicing
  PROCESSING = 'PROCESSING', // Uploading/Transcribing
  COMPLETED = 'COMPLETED',
  ERROR = 'ERROR',
  STOPPED = 'STOPPED'
}

/** 轉錄前填的講者：名字與角色。讓 Gemini 依角色分辨誰在說話，不是照誰先開口編號 */
export interface SpeakerHint {
  name: string;
  /** 角色或特徵，例如「提問的人」；可以空白 */
  role: string;
}
