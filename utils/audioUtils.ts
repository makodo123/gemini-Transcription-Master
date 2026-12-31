import { TranscriptSegment } from "../types";
import { decodeStreaming } from "./streamDecode";
import { MIN_TAIL_SECONDS } from "../constants";

// 語音辨識用 16kHz 單聲道就足夠，上傳量比 44.1/48kHz 立體聲小很多
export const TRANSCRIBE_SAMPLE_RATE = 16000;

interface DecodeOptions {
  signal?: AbortSignal;
  /** 解碼進度 0–1；只有分段解碼時會回報 */
  onProgress?: (fraction: number) => void;
}

/**
 * Decodes an audio file into 16kHz mono 16-bit PCM, the exact format sent to Gemini.
 * 先嘗試分段解碼（峰值記憶體不隨檔案長度暴增），格式或瀏覽器不支援時改用整檔解碼。
 */
export const decodeAudio = async (file: File, options: DecodeOptions = {}): Promise<Int16Array> => {
  let pcm: Int16Array | null = null;
  try {
    pcm = await decodeStreaming(file, { outputRate: TRANSCRIBE_SAMPLE_RATE, ...options });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    console.warn('Streaming decode failed, falling back to decodeAudioData:', error);
  }
  pcm ??= await decodeWholeFile(file);
  // 只有檔頭、沒有聲音內容（例如錄音中斷）：不要送空的音訊給 Gemini
  if (pcm.length === 0) throw new Error('Audio has no samples');
  return pcm;
};

/**
 * 整檔解碼：decodeAudioData 會先以原始取樣率解出整個檔案，長音檔的峰值記憶體很高，只作為備用。
 * 只保留要上傳的格式：一小時約 115MB，若保留 48kHz 立體聲 float 則約 1.4GB。
 */
const decodeWholeFile = async (file: File): Promise<Int16Array> => {
  // 解碼時直接重新取樣成 16kHz（OfflineAudioContext 的取樣率決定 decodeAudioData 的輸出）
  const ctx = new OfflineAudioContext(1, 1, TRANSCRIBE_SAMPLE_RATE);
  const decoded = await ctx.decodeAudioData(await file.arrayBuffer());

  // 下混成單聲道並轉成 16-bit；之後只留這份資料，解碼結果即可釋放
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, c) => decoded.getChannelData(c));
  const pcm = new Int16Array(decoded.length);
  for (let i = 0; i < pcm.length; i++) {
    let sum = 0;
    for (const channel of channels) sum += channel[i];
    const sample = Math.max(-1, Math.min(1, sum / channels.length));
    pcm[i] = sample < 0 ? sample * 32768 : sample * 32767;
  }
  return pcm;
};

/**
 * Returns how many chunks of the given duration the audio splits into.
 */
export const getChunkCount = (pcm: Int16Array, chunkDurationSeconds: number): number =>
  getChunkCountForDuration(pcm.length / TRANSCRIBE_SAMPLE_RATE, chunkDurationSeconds);

/** 依長度（秒）算出會切成幾段，規則與 getChunkCount 相同；結尾太短的併入前一段 */
export const getChunkCountForDuration = (durationSeconds: number, chunkDurationSeconds: number): number =>
  Math.max(1, Math.ceil((durationSeconds - MIN_TAIL_SECONDS) / chunkDurationSeconds));

export interface ChunkWindow {
  /** 實際送出的音訊範圍（秒），含前後重疊 */
  audioStart: number;
  audioEnd: number;
  /** 這段負責的範圍（秒）：開始時間落在這裡的句子才算這段的；最後一段到結尾 */
  ownStart: number;
  ownEnd: number;
}

/**
 * 第 i 段的範圍。每段前後多帶 overlap 秒，剛好在切點講到一半的句子才能被完整聽到；
 * 句子依開始時間歸屬到負責的那一段，避免重複。
 */
export const chunkWindow = (totalSeconds: number, chunkIndex: number, chunkDurationSeconds: number, overlapSeconds = 0): ChunkWindow => {
  const isLast = chunkIndex === getChunkCountForDuration(totalSeconds, chunkDurationSeconds) - 1;
  const ownStart = chunkIndex * chunkDurationSeconds;
  const ownEnd = isLast ? Infinity : (chunkIndex + 1) * chunkDurationSeconds;
  return {
    audioStart: Math.max(0, ownStart - overlapSeconds),
    audioEnd: Math.min(totalSeconds, (isLast ? totalSeconds : ownEnd) + overlapSeconds),
    ownStart,
    ownEnd,
  };
};

/**
 * Wraps one chunk of the decoded PCM in a WAV header.
 * Necessary because we need to send a valid file format to Gemini.
 */
export const pcmChunkToWav = (pcm: Int16Array, chunkIndex: number, chunkDurationSeconds: number, overlapSeconds = 0): Blob => {
  const range = chunkWindow(pcm.length / TRANSCRIBE_SAMPLE_RATE, chunkIndex, chunkDurationSeconds, overlapSeconds);
  const data = pcm.subarray(Math.round(range.audioStart * TRANSCRIBE_SAMPLE_RATE), Math.round(range.audioEnd * TRANSCRIBE_SAMPLE_RATE));
  const dataBytes = data.length * 2;

  const header = new DataView(new ArrayBuffer(44));
  const writeString = (offset: number, value: string) =>
    [...value].forEach((char, i) => header.setUint8(offset + i, char.charCodeAt(0)));
  writeString(0, 'RIFF');
  header.setUint32(4, 36 + dataBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  header.setUint32(16, 16, true); // fmt chunk length
  header.setUint16(20, 1, true); // PCM (uncompressed)
  header.setUint16(22, 1, true); // mono
  header.setUint32(24, TRANSCRIBE_SAMPLE_RATE, true);
  header.setUint32(28, TRANSCRIBE_SAMPLE_RATE * 2, true); // avg. bytes/sec
  header.setUint16(32, 2, true); // block-align
  header.setUint16(34, 16, true); // 16-bit
  writeString(36, 'data');
  header.setUint32(40, dataBytes, true);

  // Int16Array 依平台位元組序儲存；瀏覽器執行的平台皆為 little-endian，與 WAV 相同
  // 解碼結果都是一般的 ArrayBuffer，不是 SharedArrayBuffer（Blob 不收）
  return new Blob([header, data as Int16Array<ArrayBuffer>], { type: 'audio/wav' });
};

/**
 * Helper to convert Blob to Base64 string for Gemini API
 */
export const blobToBase64 = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64String = (reader.result as string).split(',')[1];
      resolve(base64String);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
};

// 有些系統不會給音檔正確的 MIME 類型（例如 .opus、.m4a 常是空白），用副檔名補判斷
export const MEDIA_EXTENSIONS = ['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'oga', 'opus', 'webm', 'weba', 'mp4', 'm4v', 'mov', 'amr', '3gp', 'wma', 'aif', 'aiff', 'caf'];

/** 選檔視窗的 accept：除了 audio/*、video/*，也列出副檔名；有些系統給 .aac 等檔案的類型不是 audio/*，只靠類型會選不到 */
export const FILE_PICKER_ACCEPT = ['audio/*', 'video/*', ...MEDIA_EXTENSIONS.map(e => `.${e}`)].join(',');

/** 是否為音訊或影片檔；其他檔案（文件、圖片等）選了也無法轉錄 */
export const isMediaFile = (file: File): boolean => {
  if (file.type.startsWith('audio/') || file.type.startsWith('video/')) return true;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return MEDIA_EXTENSIONS.includes(extension);
};

/**
 * 只讀取音檔的中繼資料取得長度（秒），不解碼整個檔案；瀏覽器無法讀取時回傳 null。
 */
export const getAudioDuration = (file: File): Promise<number | null> =>
  new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (duration: number | null) => {
      URL.revokeObjectURL(url);
      audio.removeAttribute('src');
      resolve(duration);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
    audio.onerror = () => done(null);
    audio.src = url;
  });

/**
 * Formats seconds into MM:SS or HH:MM:SS
 */
export const formatTime = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  
  const mStr = m.toString().padStart(2, '0');
  const sStr = s.toString().padStart(2, '0');
  
  if (h > 0) {
    return `${h}:${mStr}:${sStr}`;
  }
  return `${mStr}:${sStr}`;
};

/**
 * Parses a time string (e.g. "1:30", "05:12", "1:02:03") back into total seconds.
 * Returns null if the string is not a valid time.
 */
export const parseTimeStringToSeconds = (timeStr: string): number | null => {
  const parts = timeStr.trim().split(':');
  if (parts.length > 3 || parts.some(p => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.map(Number).reduce((total, part) => total * 60 + part, 0);
};

/**
 * Formats seconds into SRT timestamp format: HH:MM:SS,ms
 */
export const formatSrtTime = (seconds: number): string => {
  const totalMs = Math.floor(seconds * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(seconds);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);

  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
};

// 每條字幕的顯示時間：依字數估算（中文約每秒 4 字），介於最短與最長之間，且不超過下一句開始
const SRT_CHARS_PER_SECOND = 4;
const SRT_MIN_SECONDS = 1.5;
const SRT_MAX_SECONDS = 7;
const SRT_OVERLAP_SECONDS = 0.5;
// 一條字幕最多放幾個字：最長的顯示時間裡看得完的量
const SRT_MAX_CHARS = SRT_MAX_SECONDS * SRT_CHARS_PER_SECOND;

/** 閱讀量：英文、數字的兩個字母約等於一個中文字 */
const readingLength = (text: string) => [...text].reduce((sum, char) => sum + (/[\u2e80-\uffef]/.test(char) ? 1 : 0.5), 0);

/** 太長的一句切成幾條字幕：盡量切在標點，其次是空白，都沒有才直接切 */
const splitForSubtitles = (text: string): string[] => {
  const pieces: string[] = [];
  let rest = text;
  while (readingLength(rest) > SRT_MAX_CHARS) {
    let end = 0;
    for (let used = 0; end < rest.length && (used += readingLength(rest[end])) <= SRT_MAX_CHARS;) end++;
    const head = rest.slice(0, end);
    // 切點太前面會切出很短的一條，至少要有三分之一
    const cut = [/[。！？!?；;\n](?=[^。！？!?；;\n]*$)/, /[，、,：:](?=[^，、,：:]*$)/, /\s(?=\S*$)/]
      .map(pattern => head.search(pattern) + 1).find(at => at >= end / 3) ?? end;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return [...pieces, rest].filter(Boolean);
};

/**
 * Generates SRT formatted string from transcript segments
 */
export const generateSrtContent = (segments: TranscriptSegment[]): string => {
  const cues = segments
    // 字幕中的空白行會被播放器當成這條字幕結束，合併成單一換行；空白段落不輸出
    .map(segment => ({ ...segment, text: segment.text.replace(/\s*\n\s*\n\s*/g, '\n').trim() }))
    .filter(segment => segment.text)
    // 時間可能被手動改過，依時間排序（穩定排序，同時間的句子維持原順序）
    .sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);

  const lines = cues.flatMap((segment, index) => {
    const start = segment.startTimeSeconds;
    const nextStart = cues[index + 1]?.startTimeSeconds ?? Infinity;
    const lengthOf = (text: string) => Math.min(SRT_MAX_SECONDS, Math.max(SRT_MIN_SECONDS, readingLength(text) / SRT_CHARS_PER_SECOND));
    const pieces = splitForSubtitles(segment.text);
    const reading = pieces.map(lengthOf);
    const total = reading.reduce((sum, seconds) => sum + seconds, 0);
    // 說得比估計的快：每條等比例縮短，剛好接到下一句。時間太短、分成幾條會一閃而過的就不分
    const scale = Math.min(1, (nextStart - start) / total);
    const split = (total * scale) / pieces.length >= SRT_MIN_SECONDS;
    const speaker = segment.speaker.trim() ? `${segment.speaker}: ` : '';
    let from = start;
    return (split ? pieces : [segment.text]).map((text, i) => {
      // 下一句和這句同一秒開始時，至少顯示 0.5 秒（與下一句重疊）
      const to = split ? from + reading[i] * scale : Math.max(start + SRT_OVERLAP_SECONDS, Math.min(start + lengthOf(text), nextStart));
      const line = { from, to, text: i === 0 ? speaker + text : text };
      from = to;
      return line;
    });
  });

  return lines.map(({ from, to, text }, index) => `${index + 1}
${formatSrtTime(from)} --> ${formatSrtTime(to)}
${text}`).join('\n\n') + '\n';
};
