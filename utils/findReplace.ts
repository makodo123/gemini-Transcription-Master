import { TranscriptSegment } from '../types';

/** 一句的內容從 from 改成 to；復原時只改回還是 to 的句子 */
export interface TextChange { id: string; from: string; to: string }

/** 照字面找，不分大小寫 */
const patternOf = (query: string) => new RegExp(query.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'giu');

/** 找到的每一處各在哪一句（同一句有兩處就出現兩次）；不含轉錄失敗的佔位段落 */
export const findMatches = (segments: TranscriptSegment[], query: string): string[] => {
  if (!query) return [];
  const pattern = patternOf(query);
  return segments.flatMap(s => (s.failedChunk === undefined ? Array<string>((s.text.match(pattern) ?? []).length).fill(s.id!) : []));
};

/** 全部取代時要改哪些句子 */
export const replaceAllChanges = (segments: TranscriptSegment[], query: string, replacement: string): TextChange[] => {
  if (!query) return [];
  const pattern = patternOf(query);
  return segments
    .filter(s => s.failedChunk === undefined)
    // 用函式取代：取代的文字裡有 $ 也照原樣放進去
    .map(s => ({ id: s.id!, from: s.text, to: s.text.replace(pattern, () => replacement) }))
    .filter(change => change.from !== change.to);
};

const applyTexts = (segments: TranscriptSegment[], next: Map<string, [from: string, to: string]>): TranscriptSegment[] =>
  segments.map(s => {
    const change = next.get(s.id!);
    return change && s.text === change[0] ? { ...s, text: change[1] } : s;
  });

export const applyTextChanges = (segments: TranscriptSegment[], changes: TextChange[]) =>
  applyTexts(segments, new Map(changes.map(c => [c.id, [c.from, c.to]])));

/** 復原；之後又改過的句子保留 */
export const revertTextChanges = (segments: TranscriptSegment[], changes: TextChange[]) =>
  applyTexts(segments, new Map(changes.map(c => [c.id, [c.to, c.from]])));
