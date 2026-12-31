import { TranscriptSegment } from '../types';
import { ChunkWindow } from './audioUtils';
import { ChunkEdges, coverage, limitCompared, limitComparedEnd } from './chunkBoundary';
import { alignSpeakers } from './speakerAlign';
import { chunkIndexOf } from './speakerSwap';

/** 單獨重轉一段：把這段的句子換成新的，其他段落（可能已經校對過）一個字都不動 */

// 切點前後這麼多秒內的新句子，才檢查相鄰段落是不是已經有了
const EDGE_SECONDS = 20;
// 相鄰段落的句子，在切點外這麼多秒內的拿來比對；模型標的時間可能差十幾秒
const NEIGHBOUR_SECONDS = 40;
// 新句子的時間落在這段外面一點點：可能只是時間標偏了，相鄰段落沒有這句就留下
const SLACK_SECONDS = 5;
// 比對講者時最多看幾句、幾個字：模型偶爾會重複輸出上千句一樣的話，全部比對會讓畫面卡住
const MAX_COMPARED = 300, MAX_COMPARED_CHARS = 10_000;
// 比這個長的一句不會只是切點上重複的那一句
const MAX_REPEATED_CHARS = 1000;

const textOf = (s: TranscriptSegment) => s.text.replace(/[\s\p{P}\p{S}]/gu, '');

/**
 * 新的一段是重新編號的，和原本的逐字稿比對同樣的話是誰說的，沿用原本的名字（可能已經改成真名）。
 * trusted：轉錄前填的名字，逐字稿裡還有這個名字就照用。
 */
const nameSpeakers = (transcripts: TranscriptSegment[], fresh: TranscriptSegment[], range: ChunkWindow, trusted: string[]): TranscriptSegment[] => {
  const spoken = transcripts.filter(s => s.failedChunk === undefined);
  const names = [...new Set(spoken.map(s => s.speaker))];
  const reference = spoken.filter(s => s.startTimeSeconds >= range.audioStart - SLACK_SECONDS && s.startTimeSeconds <= range.audioEnd + SLACK_SECONDS);
  const before: ChunkEdges = { head: [], tail: limitCompared(reference, MAX_COMPARED, MAX_COMPARED_CHARS), shown: [], speakers: names };
  const after: ChunkEdges = { head: limitCompared(fresh, MAX_COMPARED, MAX_COMPARED_CHARS), tail: [], shown: [], speakers: [...new Set(fresh.map(s => s.speaker))] };
  const map = alignSpeakers({ 0: before, 1: after }).get(1)!;
  return fresh.map(s => {
    const speaker = trusted.includes(s.speaker) && names.includes(s.speaker) ? s.speaker : map.get(s.speaker) ?? s.speaker;
    return speaker === s.speaker ? s : { ...s, speaker };
  });
};

export interface ChunkReplacement { removed: TranscriptSegment[]; added: TranscriptSegment[] }

/** 第 chunk 段要拿掉哪些句子、放進哪些新的；fresh 是新轉出的全部句子（含前後重疊的部分） */
export const planReplacement = (
  transcripts: TranscriptSegment[], fresh: TranscriptSegment[], chunk: number, range: ChunkWindow, totalChunks: number, trusted: string[] = [],
): ChunkReplacement => {
  const inChunk = (s: TranscriptSegment) => (s.failedChunk ?? chunkIndexOf(s.startTimeSeconds, totalChunks)) === chunk;
  const { ownStart, audioEnd } = range;
  const ownEnd = Math.min(range.ownEnd, audioEnd);
  const others = transcripts.filter(s => !inChunk(s) && s.failedChunk === undefined);
  const before = limitComparedEnd(others.filter(s => s.startTimeSeconds < ownStart && s.startTimeSeconds >= ownStart - NEIGHBOUR_SECONDS));
  const after = limitCompared(others.filter(s => s.startTimeSeconds >= ownEnd && s.startTimeSeconds < ownEnd + NEIGHBOUR_SECONDS));
  // 一樣的話重複很多次時，只比對一次
  const known = new Map<string, boolean>();
  const isRepeated = (s: TranscriptSegment, neighbours: TranscriptSegment[]) => {
    const key = `${neighbours === before}:${s.text}`;
    const result = known.get(key) ?? coverage(s, neighbours) >= 0.7;
    known.set(key, result);
    return result;
  };

  const added = nameSpeakers(transcripts, fresh, range, trusted)
    // 時間超過送出的音訊長度：模型標錯了，放在這段結尾
    .map(s => (s.startTimeSeconds > audioEnd ? { ...s, startTimeSeconds: Math.max(ownStart, ownEnd - 1) } : s))
    .filter(s => {
      const at = s.startTimeSeconds;
      const outside = Math.max(ownStart - at, range.ownEnd === Infinity ? 0 : at - ownEnd);
      const inside = at >= ownStart && at < range.ownEnd;
      if (!inside && outside > SLACK_SECONDS) return false;
      // 太短的句子（「好」、「對」）分不出是不是同一句，只看時間
      const { length } = textOf(s);
      if (length < 4 || length > MAX_REPEATED_CHARS) return inside;
      if (at < ownStart + EDGE_SECONDS) return !isRepeated(s, before);
      return at < ownEnd - EDGE_SECONDS || !isRepeated(s, after);
    })
    .map(s => {
      const at = Math.max(ownStart, range.ownEnd === Infinity ? s.startTimeSeconds : Math.min(s.startTimeSeconds, ownEnd - 0.1));
      return at === s.startTimeSeconds ? s : { ...s, startTimeSeconds: at };
    });
  return { removed: transcripts.filter(inChunk), added };
};

const byTime = (a: TranscriptSegment, b: TranscriptSegment) => a.startTimeSeconds - b.startTimeSeconds;

export const replaceSegments = (transcripts: TranscriptSegment[], removed: TranscriptSegment[], added: TranscriptSegment[]): TranscriptSegment[] => {
  const gone = new Set(removed.map(s => s.id));
  return [...transcripts.filter(s => !gone.has(s.id)), ...added].sort(byTime);
};
