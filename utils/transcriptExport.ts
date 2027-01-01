import { TranscriptSegment } from '../types';
import { formatTime, MEDIA_EXTENSIONS } from './audioUtils';
import { isInstalled, isIos } from './device';

/** 「講者: 」前綴；講者欄是空的就只輸出內容，不留冒號 */
export const speakerPrefix = (speaker: string) => (speaker.trim() ? `${speaker}: ` : '');

/** 轉成純文字：每段一行，可選擇是否加上 [MM:SS] 時間 */
export const toPlainText = (segments: TranscriptSegment[], includeTimestamps: boolean): string =>
  segments
    .map(t => `${includeTimestamps ? `[${formatTime(t.startTimeSeconds)}] ` : ''}${speakerPrefix(t.speaker)}${t.text}`)
    .join('\n');

/** 下載檔名沿用音檔名稱（去掉副檔名） */
export const baseFileName = (fileName: string | undefined): string => {
  if (!fileName) return 'transcript';
  const lastDot = fileName.lastIndexOf('.');
  // 「.mp3」這種只有副檔名的檔案，去掉後會變成空的檔名
  return lastDot <= 0 ? fileName : fileName.substring(0, lastDot);
};

/** 使用者取的名稱當檔名：去掉改名時留下的音檔副檔名，以及檔名不能用的字 */
export const titleFileName = (title: string): string => {
  const extension = title.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  const name = extension && MEDIA_EXTENSIONS.includes(extension) ? baseFileName(title) : title;
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'transcript';
};

/** 讓瀏覽器下載一個 UTF-8 文字檔；回傳有沒有帶走（使用者取消分享時是 false） */
export const downloadText = async (fileName: string, content: string): Promise<boolean> => {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  // 安裝在 iPhone 上時沒有下載列，下載的檔案不容易找到：改用系統的分享選單，可以存到「檔案」或傳給別人
  if (isIos() && isInstalled()) {
    const files = [new File([blob], fileName, { type: 'text/plain' })];
    if (navigator.canShare?.({ files })) {
      try {
        await navigator.share({ files });
        return true;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return false;
        console.warn('Share failed, downloading instead:', error);
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  // 馬上釋放的話，有些瀏覽器還沒開始下載就讀不到內容
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
};
